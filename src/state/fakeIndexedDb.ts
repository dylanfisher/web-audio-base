/**
 * @role The fake IndexedDB the repository's transactions run against in a test, the way
 *   src/audio/effects/rackFake.ts stands in for the audio graph: requests answered in order, a
 *   commit once the queue drains, and an abort that puts every store back as it was. Test support,
 *   never production code.
 * @instead The cases asserted on it → src/state/repository.test.ts. Every seam above the
 *   repository is handed a repository double instead (src/app/persistenceDouble.ts).
 */
type Listeners = Map<string, (() => void)[]>;

const listen = (held: Listeners, type: string, listener: () => void): void => {
  held.set(type, [...(held.get(type) ?? []), listener]);
};

const fire = (held: Listeners, type: string): void => {
  for (const listener of held.get(type) ?? []) listener();
};

/** One request: a result, or an error, and the listeners told which. */
function fakeRequest<T>(): {
  request: { result: T | undefined; error: Error | null };
  own: Listeners;
  shape: IDBRequest<T>;
} {
  const own: Listeners = new Map();
  const request = {
    result: undefined as T | undefined,
    error: null as Error | null,
    addEventListener: (type: string, listener: () => void) => {
      listen(own, type, listener);
    },
  };
  // oxlint-disable-next-line no-unsafe-type-assertion -- the repository reads `result`, `error` and `addEventListener`
  return { request, own, shape: request as unknown as IDBRequest<T> };
}

/**
 * One transaction over the shared stores. A request is answered on a microtask and the commit
 * waits for a macrotask, so the continuation of an awaited read can still issue its writes, which
 * is the auto-commit hazard the repository's `blob` reads are ordered around.
 */
// A transaction is its queue, its commit and its abort together; split, each helper would take
// the state the three share.
// oxlint-disable-next-line max-lines-per-function
function fakeTransaction(stores: Map<string, Map<string, unknown>>, names: string[], mode: string) {
  const failure: { error: Error | null } = { error: null };
  const events: Listeners = new Map();
  const before = new Map([...stores].map(([name, held]) => [name, new Map(held)]));
  const queue: (() => void)[] = [];
  let settled = false;
  let running = false;

  const abort = (): void => {
    if (settled) return;
    settled = true;
    for (const [name, held] of before) {
      const live = stores.get(name);
      if (live === undefined) continue;
      live.clear();
      for (const [key, value] of held) live.set(key, value);
    }
    fire(events, "abort");
  };

  const commit = (): void => {
    if (settled) return;
    if (queue.length > 0) {
      step();
      return;
    }
    settled = true;
    fire(events, "complete");
  };

  function step(): void {
    if (running || settled) return;
    running = true;
    queueMicrotask(() => {
      running = false;
      const next = queue.shift();
      if (next === undefined) {
        setTimeout(commit, 0);
        return;
      }
      next();
      step();
    });
  }

  const ask = <T>(run: () => T): IDBRequest<T> => {
    const { request, own, shape } = fakeRequest<T>();
    queue.push(() => {
      try {
        request.result = run();
        fire(own, "success");
      } catch (thrown) {
        // A failed request nobody handled becomes the transaction's failure and aborts it, which
        // is how `add` refusing a taken key reaches the caller with the platform's own reason.
        request.error = thrown instanceof Error ? thrown : new Error("request failed");
        failure.error = request.error;
        fire(own, "error");
        fire(events, "error");
        abort();
      }
    });
    step();
    return shape;
  };

  // A transaction reaches only the stores it named and writes only when it said so: a browser
  // throws NotFoundError and ReadOnlyError here, so a claim that two stores share a transaction
  // is only tested if the fake refuses a narrower one.
  const objectStore = (name: string) => {
    const held = stores.get(name);
    if (held === undefined) throw new Error(`no object store ${name}`);
    if (!names.includes(name)) throw new Error(`transaction does not hold ${name}`);
    const write = <T>(run: () => T): IDBRequest<T> => {
      if (mode !== "readwrite") throw new Error(`${name} is open read-only`);
      return ask(run);
    };
    return {
      get: (key: string) => ask(() => held.get(key)),
      getAllKeys: () => ask(() => [...held.keys()]),
      add: (value: unknown, key: string) =>
        write(() => {
          if (held.has(key)) throw new Error(`key ${key} already exists`);
          held.set(key, value);
        }),
      put: (value: unknown, key: string) => write(() => held.set(key, value)),
      delete: (key: string) => write(() => held.delete(key)),
    };
  };

  return {
    get error() {
      return failure.error;
    },
    abort,
    objectStore,
    addEventListener: (type: string, listener: () => void) => {
      listen(events, type, listener);
    },
  };
}

/**
 * One in-memory database behind a factory: every `open` reaches the same stores, and runs as an
 * upgrade, which is the case the repository's "create only if missing" guards are written for.
 */
export function fakeIndexedDb(): IDBFactory {
  const stores = new Map<string, Map<string, unknown>>();
  const database = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (name: string) => stores.set(name, new Map()),
    transaction: (names: string | string[], mode = "readonly") =>
      fakeTransaction(stores, typeof names === "string" ? [names] : names, mode),
  };
  const open = (): IDBOpenDBRequest => {
    const { request, own, shape } = fakeRequest<typeof database>();
    request.result = database;
    queueMicrotask(() => {
      fire(own, "upgradeneeded");
      fire(own, "success");
    });
    // oxlint-disable-next-line no-unsafe-type-assertion -- `open` answers what the repository uses
    return shape as unknown as IDBOpenDBRequest;
  };
  // oxlint-disable-next-line no-unsafe-type-assertion -- `open` is all the repository asks of a factory
  return { open } as unknown as IDBFactory;
}
