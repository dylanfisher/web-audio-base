// The repository's own transactions, over the fake IndexedDB: Node has none, and every seam above
// this file is handed a repository double, so these transactions run nowhere else (0011).
import { describe, expect, it } from "vitest";

import { importedFileName } from "@/lib/source";

import { fakeIndexedDb } from "./fakeIndexedDb";
import { openIndexedDbRepository } from "./repository";
import { sessionSnapshot } from "./session";
import { addSource, createSessionStore, patchSource } from "./store";

/** A durable session whose one source plays the bytes stored under `id`. */
const sessionWith = (id: string) => {
  const store = createSessionStore();
  addSource(store, "a", "A");
  patchSource(store, "a", { source: { blobId: id } });
  return sessionSnapshot(store.getState());
};

// One case per transaction the repository owns; the length is how many there are.
// oxlint-disable-next-line max-lines-per-function
describe("the IndexedDB repository", () => {
  it("holds nothing before the first save", async () => {
    const repository = await openIndexedDbRepository(fakeIndexedDb());
    expect(await repository.load()).toBeUndefined();
  });

  it("stores the session, keeps what is retained, and collects the rest", async () => {
    const repository = await openIndexedDbRepository(fakeIndexedDb());
    await repository.ingest(new Blob(["kept"]), "kept");
    await repository.ingest(new Blob(["held"]), "held");
    await repository.ingest(new Blob(["stray"]), "stray");

    // `held` is named by no source: it is the bytes a live checkpoint still names, and the caller
    // says so rather than the session.
    await repository.save(sessionWith("kept"), new Set(["held"]));

    expect(await repository.load()).toEqual(sessionWith("kept"));
    expect((await repository.blob("kept"))?.size).toBe(4);
    expect((await repository.blob("held"))?.size).toBe(4);
    expect(await repository.blob("stray")).toBeNull();
  });

  it("refuses to store a session whose bytes are not there, and keeps the last one", async () => {
    const repository = await openIndexedDbRepository(fakeIndexedDb());
    await repository.ingest(new Blob(["kept"]), "kept");
    await repository.save(sessionWith("kept"));

    await expect(repository.save(sessionWith("missing"))).rejects.toThrow(/missing/u);
    // The session and the collection share one transaction, so the refusal rolls the put back.
    expect(await repository.load()).toEqual(sessionWith("kept"));
    expect((await repository.blob("kept"))?.size).toBe(4);
  });

  it("refuses a second ingest under an id already taken", async () => {
    const repository = await openIndexedDbRepository(fakeIndexedDb());
    await repository.ingest(new Blob(["first"]), "take");
    await expect(repository.ingest(new Blob(["second"]), "take")).rejects.toThrow(
      /already exists/u,
    );
    expect(await (await repository.blob("take"))?.text()).toBe("first");
  });

  it("mints an imported file's own name into the id it stores it under", async () => {
    const repository = await openIndexedDbRepository(fakeIndexedDb());
    const id = await repository.ingest(new File([Uint8Array.of(1, 2, 3)], "birds.wav"));
    expect(importedFileName(id)).toBe("birds.wav");
    expect(await (await repository.blob(id))?.text()).toBe("\u0001\u0002\u0003");
    // Two imports of one file are two blobs, so the name cannot be the whole of the id.
    expect(await repository.ingest(new File([Uint8Array.of(4)], "birds.wav"))).not.toBe(id);
    expect(importedFileName(await repository.ingest(new Blob(["minted"])))).toBeNull();
  });

  it("keeps what an earlier open stored when the database is opened again", async () => {
    const factory = fakeIndexedDb();
    const first = await openIndexedDbRepository(factory);
    await first.ingest(new Blob(["kept"]), "kept");
    await first.save(sessionWith("kept"));
    const second = await openIndexedDbRepository(factory);
    expect(await second.load()).toEqual(sessionWith("kept"));
    expect((await second.blob("kept"))?.size).toBe(4);
  });

  it("reads exactly the bytes a portable projection asks for, or refuses", async () => {
    const repository = await openIndexedDbRepository(fakeIndexedDb());
    await repository.ingest(new Blob(["one"]), "one");
    await repository.ingest(new Blob(["twotwo"]), "two");
    const held = await repository.blobs(new Set(["one", "two"]));
    expect([...held].map(([id, bytes]) => [id, bytes.length])).toEqual([
      ["one", 3],
      ["two", 6],
    ]);
    // An archive short one source is a broken archive, so a missing id refuses the read.
    await expect(repository.blobs(new Set(["one", "gone"]))).rejects.toThrow(/gone is not stored/u);
  });

  it("replaces the session and every blob in one transaction, keeping only what it names", async () => {
    const repository = await openIndexedDbRepository(fakeIndexedDb());
    await repository.ingest(new Blob(["old"]), "old");
    await repository.save(sessionWith("old"));
    await repository.replace(sessionWith("new"), new Map([["new", Uint8Array.of(1, 2)]]));
    expect(await repository.load()).toEqual(sessionWith("new"));
    expect(await repository.blob("old")).toBeNull();
    expect((await repository.blob("new"))?.size).toBe(2);
  });

  it("refuses a replacement whose bytes are not exactly the session's, or that was overtaken", async () => {
    const repository = await openIndexedDbRepository(fakeIndexedDb());
    await repository.ingest(new Blob(["old"]), "old");
    await repository.save(sessionWith("old"));
    await expect(repository.replace(sessionWith("one"), new Map())).rejects.toThrow(
      /do not exactly match/u,
    );
    const stray = new Map([["two", Uint8Array.of(1)]]);
    await expect(repository.replace(sessionWith("one"), stray)).rejects.toThrow(
      /do not exactly match/u,
    );
    const bytes = new Map([["one", Uint8Array.of(1)]]);
    await expect(
      repository.replace(sessionWith("one"), bytes, new Set(), () => false),
    ).rejects.toThrow(/overtaken/u);
    // Nothing moved: the abort put the session and the bytes back.
    expect(await repository.load()).toEqual(sessionWith("old"));
    expect(await repository.blob("one")).toBeNull();
  });
});
