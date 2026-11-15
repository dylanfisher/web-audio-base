/**
 * @role One module worker as the three things a host needs from it: somewhere to post, somewhere
 *   the replies arrive, and somewhere the worker's own failure arrives, in a shape a test can stand
 *   in for without a browser (0016).
 * @instead Which worker, and what it is asked → its host, which constructs its own `Worker` inline
 *   and hands it here: a bundler rewrites `new Worker(new URL("…", import.meta.url), …)` where it
 *   is written and follows nothing handed in as a variable, so a helper that took the URL would emit
 *   no worker chunk. The workers themselves → src/workers/.
 */

/** A worker, as the three things a host needs from it. `Out` is asked; `In` comes back. */
export type WorkerPort<Out, In> = {
  // Properties, not methods: a host hands these on as its own members, and a method read off an
  // object is one a linter cannot see the `this` of.
  /** Ask, moving `transfer` to the worker: the caller no longer holds what it moved. */
  post: (message: Out, transfer?: Transferable[]) => void;
  listen: (onResult: (result: In) => void) => void;
  /**
   * The worker itself failed (a module that would not load, or a message neither side could read),
   * so no reply will come for anything in flight.
   */
  listenFailure: (onFailure: (detail: string) => void) => void;
};

/** The three listeners around a worker the caller has already built, inline, where it stands. */
export function workerPort<Out, In>(worker: Worker): WorkerPort<Out, In> {
  return {
    post: (message, transfer = []) => {
      worker.postMessage(message, transfer);
    },
    listen: (onResult) => {
      worker.addEventListener("message", (event: MessageEvent<In>) => {
        onResult(event.data);
      });
    },
    listenFailure: (onFailure) => {
      // A worker that never ran its first line fires a plain `Event` with no message on it, and
      // reading one off it unguarded says "undefined", which names neither the worker nor the fault.
      worker.addEventListener("error", (event: Event) => {
        const said = event instanceof ErrorEvent ? event.message : "";
        onFailure(said === "" ? "it failed to start" : said);
      });
      worker.addEventListener("messageerror", () => {
        onFailure("a reply could not be deserialized");
      });
    },
  };
}
