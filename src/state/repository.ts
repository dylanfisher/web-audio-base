/**
 * @role The IndexedDB repository: the one current session and the bytes its sources were
 *   imported as, each in its own store, with the bytes nothing can reach collected on every save
 *   (0011).
 * @instead The shape a stored session must have to be read back → src/state/session.ts. When and
 *   why a save happens → src/app/facade.ts.
 */
import { importedBlobId, type BlobId } from "@/lib/source";

import { sessionBlobIds, type Session } from "./session";

const DATABASE = "web-audio-base";
// The schema's version, which IndexedDB requires: the stores below and nothing else. Never a
// session shape version (0009).
const DATABASE_VERSION = 1;
const SESSIONS = "sessions";
const BLOBS = "blobs";
const CURRENT_SESSION = "current";

export type SessionRepository = {
  /** The stored session as untrusted data, or undefined when nothing has been saved. */
  load(): Promise<unknown>;
  /**
   * Store the session and collect every blob it does not name and `retained` does not keep (what
   * history can still undo to). Refused, storing nothing, when a blob it names is not stored.
   */
  save(session: Session, retained?: ReadonlySet<BlobId>): Promise<void>;
  /**
   * Store bytes exactly as given and answer the id they are under. A file gets a fresh id with its
   * own name minted in, the only thing a person recognizes their audio by. An id already taken
   * is refused rather than overwritten.
   */
  ingest(bytes: Blob, id?: BlobId): Promise<BlobId>;
  /** The bytes under one id, or null for none. */
  blob(id: BlobId): Promise<Blob | null>;
};

const mintedBlobId = (bytes: Blob): BlobId =>
  bytes instanceof File ? importedBlobId(bytes.name, crypto.randomUUID()) : crypto.randomUUID();

const request = <T>(value: IDBRequest<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    value.addEventListener(
      "success",
      () => {
        resolve(value.result);
      },
      { once: true },
    );
    value.addEventListener(
      "error",
      () => {
        reject(value.error ?? new Error("IndexedDB request failed"));
      },
      { once: true },
    );
  });

/** A transaction's end: its commit, or the reason it did not, the failed request's first. */
const complete = (transaction: IDBTransaction): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    transaction.addEventListener(
      "complete",
      () => {
        resolve();
      },
      { once: true },
    );
    for (const type of ["abort", "error"]) {
      transaction.addEventListener(
        type,
        () => {
          reject(transaction.error ?? new Error(`IndexedDB transaction ${type}`));
        },
        { once: true },
      );
    }
  });

/**
 * Every key one store holds, read inside the transaction whose end is `done`. A failed read takes
 * that transaction down, so its end is awaited here too rather than left to reject unheard.
 */
async function keysIn(store: IDBObjectStore, done: Promise<void>): Promise<IDBValidKey[]> {
  try {
    return await request(store.getAllKeys());
  } catch (error) {
    await Promise.allSettled([done]);
    throw error;
  }
}

function open(factory: IDBFactory): Promise<IDBDatabase> {
  const pending = factory.open(DATABASE, DATABASE_VERSION);
  pending.addEventListener("upgradeneeded", () => {
    const database = pending.result;
    // Only if missing: creating a store that is there would be a second, empty one.
    if (!database.objectStoreNames.contains(SESSIONS)) database.createObjectStore(SESSIONS);
    if (!database.objectStoreNames.contains(BLOBS)) database.createObjectStore(BLOBS);
  });
  return request(pending);
}

/** The repository over one open connection; each member is one transaction. */
// One closure over one connection, each member one transaction: split, a transaction's setup
// would sit apart from the requests it owns.
// oxlint-disable-next-line max-lines-per-function
export async function openIndexedDbRepository(
  factory: IDBFactory = indexedDB,
): Promise<SessionRepository> {
  const db = await open(factory);
  return {
    load: async () => {
      const transaction = db.transaction(SESSIONS, "readonly");
      const done = complete(transaction);
      const value = await request<unknown>(transaction.objectStore(SESSIONS).get(CURRENT_SESSION));
      await done;
      return value;
    },
    save: async (session, retained = new Set()) => {
      const transaction = db.transaction([SESSIONS, BLOBS], "readwrite");
      const done = complete(transaction);
      transaction.objectStore(SESSIONS).put(session, CURRENT_SESSION);
      const blobs = transaction.objectStore(BLOBS);
      const keys = await keysIn(blobs, done);
      const keep = sessionBlobIds(session);
      for (const id of retained) keep.add(id);
      const present = new Set(keys.filter((key): key is string => typeof key === "string"));
      const missing = [...sessionBlobIds(session)].filter((id) => !present.has(id));
      if (missing.length > 0) {
        // One transaction holds the put and the collection, so aborting rolls the put back too.
        transaction.abort();
        const reason = `session names blobs that are not stored: ${missing.join(", ")}`;
        await done.then(
          () => {
            throw new Error(`${reason}, and the aborted save committed anyway`);
          },
          (aborted: unknown) => {
            throw new Error(reason, { cause: aborted });
          },
        );
        return;
      }
      for (const key of keys) {
        if (typeof key !== "string" || !keep.has(key)) blobs.delete(key);
      }
      await done;
    },
    ingest: async (bytes, id = mintedBlobId(bytes)) => {
      const transaction = db.transaction(BLOBS, "readwrite");
      const done = complete(transaction);
      // `add`, not `put`: a second write under one id would replace bytes a source or a live
      // checkpoint still names.
      transaction.objectStore(BLOBS).add(bytes, id);
      await done;
      return id;
    },
    blob: async (id) => {
      const transaction = db.transaction(BLOBS, "readonly");
      const done = complete(transaction);
      const stored = await request<unknown>(transaction.objectStore(BLOBS).get(id));
      await done;
      if (stored === undefined) return null;
      if (!(stored instanceof Blob)) throw new TypeError(`blob ${id} is not a Blob`);
      return stored;
    },
  };
}
