// The container on its own: every refusal beside the round trip it guards (0012).
import { describe, expect, it } from "vitest";

import { createSessionArchive, parseSessionArchive, sessionArchiveFile } from "./sessionArchive";

/** The magic, then the entry count: the header every offset below is counted from. */
const HEADER = new TextEncoder().encode("web-audio-base\0").length + 4;
const COUNT_AT = HEADER - 4;

const fixture = () => ({
  manifest: {
    sourceList: [{ id: "a" }, { id: "b" }],
    sources: {
      a: { source: { blobId: "audio/a" } },
      b: { source: { blobId: "audio-b" } },
      c: { source: { gen: "sine" } },
    },
  },
  blobs: new Map([
    ["audio/a", Uint8Array.of(0, 1, 2, 255)],
    ["audio-b", Uint8Array.of(9, 8, 7)],
  ]),
});

/** Where each entry's name sits, in order. */
const entryNames = (archive: Uint8Array): { offset: number; length: number }[] => {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const count = view.getUint32(COUNT_AT, true);
  const names: { offset: number; length: number }[] = [];
  let offset = HEADER;
  for (let index = 0; index < count; index++) {
    const length = view.getUint16(offset, true);
    const payload = view.getUint32(offset + 2, true);
    names.push({ offset: offset + 10, length });
    offset += 10 + length + payload;
  }
  return names;
};

// One flat matrix of refusals beside the happy path; the helpers above own the byte offsets.
// oxlint-disable-next-line max-lines-per-function
describe("the portable session archive", () => {
  it("round-trips the manifest, the blob ids and the exact bytes, deterministically", () => {
    const { manifest, blobs } = fixture();
    const first = createSessionArchive(manifest, blobs);
    // A fresh array, so reversing it touches nothing the fixture holds.
    // oxlint-disable-next-line unicorn/no-array-reverse
    const second = createSessionArchive(manifest, new Map([...blobs].reverse()));
    const parsed = parseSessionArchive(first);

    expect(second).toEqual(first);
    expect(parsed.manifest).toEqual(manifest);
    expect([...parsed.blobs.keys()]).toEqual(["audio-b", "audio/a"]);
    expect(parsed.blobs).toEqual(blobs);
  });

  it("names a file after the caller and types it as this build's container", () => {
    const { manifest, blobs } = fixture();
    const file = sessionArchiveFile({ session: manifest, blobs }, "take.wab");
    expect(file.name).toBe("take.wab");
    expect(file.type).toBe("application/vnd.web-audio-base.session");
  });

  it("checksums entries with standard CRC-32", () => {
    // Create and parse share one implementation, so a round trip passes any self-consistent
    // polynomial. "123456789" is CRC-32's check vector, and 0xcbf43926 its published answer.
    const check = new TextEncoder().encode("123456789");
    const archive = createSessionArchive(
      { sources: { a: { source: { blobId: "check" } } } },
      new Map([["check", check]]),
    );
    const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
    const blobEntry = HEADER + 10 + view.getUint16(HEADER, true) + view.getUint32(HEADER + 2, true);
    expect(view.getUint32(blobEntry + 6, true)).toBe(0xcbf43926);
  });

  it("keeps every blob id distinct, unpaired surrogates included", () => {
    const manifest = {
      sources: { a: { source: { blobId: "\uD800" } }, b: { source: { blobId: "\uD801" } } },
    };
    const blobs = new Map([
      ["\uD800", Uint8Array.of(1)],
      ["\uD801", Uint8Array.of(2)],
    ]);
    expect(parseSessionArchive(createSessionArchive(manifest, blobs)).blobs).toEqual(blobs);
  });

  it("refuses missing and extra blobs when it is made", () => {
    const { manifest, blobs } = fixture();
    const one = new Map([...blobs].slice(0, 1));
    expect(() => createSessionArchive(manifest, one)).toThrow(/expected referenced/u);
    const extra = new Map([...blobs, ["orphan", Uint8Array.of(1)] as const]);
    expect(() => createSessionArchive(manifest, extra)).toThrow(/expected referenced/u);
  });

  it("never makes a container past its own structural bounds", () => {
    expect(() => createSessionArchive(undefined, new Map())).toThrow(/not JSON data/u);
    const tooLong = "x".repeat(0x4000);
    expect(() =>
      createSessionArchive(
        { sources: { a: { source: { blobId: tooLong } } } },
        new Map([[tooLong, Uint8Array.of(1)]]),
      ),
    ).toThrow(/blob id is too long/u);
    const ids = Array.from({ length: 10_000 }, (_, index) => `blob-${index}`);
    const sources = Object.fromEntries(ids.map((id) => [id, { source: { blobId: id } }]));
    const blobs = new Map(ids.map((id) => [id, Uint8Array.of(1)]));
    expect(() => createSessionArchive({ sources }, blobs)).toThrow(/too many archive entries/u);
  });

  it("refuses a corrupt, truncated, trailing or foreign container", () => {
    const { manifest, blobs } = fixture();
    const archive = createSessionArchive(manifest, blobs);
    const corrupt = archive.slice();
    corrupt[corrupt.length - 1] = (corrupt.at(-1) ?? 0) ^ 1;
    expect(() => parseSessionArchive(corrupt)).toThrow(/corrupt/u);
    expect(() => parseSessionArchive(archive.slice(0, -1))).toThrow(/truncated/u);
    expect(() => parseSessionArchive(Uint8Array.from([...archive, 0]))).toThrow(
      /extra archive bytes/u,
    );
    const foreign = archive.slice();
    foreign[0] = 0x4d;
    expect(() => parseSessionArchive(foreign)).toThrow(/not a web-audio-base archive/u);
    const impossibleCount = archive.slice();
    new DataView(impossibleCount.buffer).setUint32(COUNT_AT, 10_001, true);
    expect(() => parseSessionArchive(impossibleCount)).toThrow(/invalid archive entry count/u);
  });

  it("refuses a duplicate, missing or unknown entry", () => {
    const { manifest, blobs } = fixture();
    const archive = createSessionArchive(manifest, blobs);
    const duplicate = archive.slice();
    const [, firstBlob, secondBlob] = entryNames(duplicate);
    if (firstBlob === undefined || secondBlob === undefined) throw new Error("no blobs");
    duplicate.copyWithin(secondBlob.offset, firstBlob.offset, firstBlob.offset + firstBlob.length);
    expect(() => parseSessionArchive(duplicate)).toThrow(/duplicate archive entry/u);

    const missing = archive.slice();
    missing[firstBlob.offset] = 0x78;
    expect(() => parseSessionArchive(missing)).toThrow(/missing archive entry/u);

    const extraName = new TextEncoder().encode("extra");
    const extra = new Uint8Array(archive.length + 10 + extraName.length);
    extra.set(archive);
    const view = new DataView(extra.buffer);
    view.setUint32(COUNT_AT, 4, true);
    view.setUint16(archive.length, extraName.length, true);
    view.setUint32(archive.length + 2, 0, true);
    view.setUint32(archive.length + 6, 0, true);
    extra.set(extraName, archive.length + 10);
    expect(() => parseSessionArchive(extra)).toThrow(/extra or unsupported archive entry/u);
  });
});
