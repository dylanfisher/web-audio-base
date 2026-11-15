/**
 * @role The doubles the facade's persistence is driven through in a test: a repository that
 *   records what it was asked to store and keep, an engine whose blob load reads through the
 *   reader it is handed, and the microtask drain the two need to settle. Test support only.
 * @instead The real repository → src/state/repository.ts, over src/state/fakeIndexedDb.ts in its
 *   own test. A graph double with no storage in it → src/app/engineDouble.ts, which this wraps.
 */
import type { BlobId } from "@/lib/source";
import type { SessionRepository } from "@/state/repository";
import type { Session } from "@/state/session";

import type { Engine } from "./audioEngine";
import { silentEngine } from "./engineDouble";

export type RepositoryDouble = SessionRepository & {
  saves: Session[];
  /** What each save was told to keep beside the session: everything else is collectable. */
  kept: Set<BlobId>[];
  bytes: Map<BlobId, Blob>;
};

/** A repository holding `stored` as its session, and whatever bytes a case puts in `bytes`. */
export function repositoryDouble(stored?: unknown): RepositoryDouble {
  const bytes = new Map<BlobId, Blob>();
  const saves: Session[] = [];
  const kept: Set<BlobId>[] = [];
  return {
    saves,
    kept,
    bytes,
    load: () => Promise.resolve(stored),
    save: (session, retained = new Set()) => {
      saves.push(session);
      kept.push(new Set(retained));
      return Promise.resolve();
    },
    ingest: (blob, id = `blob-${bytes.size + 1}`) => {
      bytes.set(id, blob);
      return Promise.resolve(id);
    },
    blob: (id) => Promise.resolve(bytes.get(id) ?? null),
    blobs: async (ids) =>
      new Map(
        await Promise.all(
          [...ids].map(async (id) => {
            const blob = bytes.get(id);
            if (blob === undefined) throw new Error(`missing blob: ${id}`);
            return [id, new Uint8Array(await blob.arrayBuffer())] as const;
          }),
        ),
      ),
    replace: (session, imported) => {
      saves.push(session);
      bytes.clear();
      for (const [id, held] of imported) bytes.set(id, new Blob([held]));
      return Promise.resolve();
    },
  };
}

/**
 * The silent graph with a blob load that reads its bytes through the reader it is handed, as the
 * real host does on a cache miss, and measures three seconds of anything it reads.
 */
export const blobEngine = (over: Partial<Engine> = {}): Engine =>
  silentEngine({
    loadBlob: async (_source, _blob, read, current) => {
      await read();
      return current() ? 3 : null;
    },
    ...over,
  });

/** Drain the facade's finite promise chains (read, decode, write, report) without moving time. */
export const turns = async (): Promise<void> => {
  for (let remaining = 30; remaining > 0; remaining--) {
    // oxlint-disable-next-line no-await-in-loop
    await Promise.resolve();
  }
};
