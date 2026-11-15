/**
 * @role The portable session container: one JSON manifest and exactly the unchanged bytes of the
 *   blobs it names, encoded and fully validated with no DOM and no audio (0012).
 * @instead Whether the manifest is a session this build can hold → `validateSession` in
 *   src/state/session.ts, which the facade runs on what `parseSessionArchive` hands back.
 */
import { crc32 } from "./crc32";
import { isRecord, objectAt } from "./guards";
import type { BlobId } from "./source";

// ASCII "web-audio-base" and a NUL. No container version follows: before the first production
// release stored data has one shape, and a container that is not it is refused (0009).
const MAGIC = new TextEncoder().encode("web-audio-base\0");
const MANIFEST_ENTRY = "manifest.json";
const HEADER_BYTES = MAGIC.length + 4;
const ENTRY_HEADER_BYTES = 2 + 4 + 4;
const MAX_ENTRIES = 10_000;
const MAX_ENTRY_NAME_BYTES = 0xff_ff;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/** The media type an archive file carries. */
const ARCHIVE_MEDIA_TYPE = "application/vnd.web-audio-base.session";

export type SessionArchive = {
  manifest: unknown;
  blobs: ReadonlyMap<BlobId, Uint8Array<ArrayBuffer>>;
};

// lib cannot import `sessionBlobIds`, state being above it, so the walk is restated here over
// untyped JSON on purpose: it is the container's own check that the bytes it holds are exactly
// the bytes its manifest's sources name.
const referencedBlobs = (manifest: unknown): BlobId[] => {
  const sources = objectAt(objectAt(manifest, "archive manifest").sources, "archive sources");
  const ids = new Set<BlobId>();
  for (const held of Object.values(sources)) {
    if (!isRecord(held) || !isRecord(held.source)) continue;
    const id = held.source.blobId;
    if (typeof id === "string" && id.length > 0) ids.add(id);
  }
  // A fresh array, so sorting it touches nothing a caller holds.
  // oxlint-disable-next-line unicorn/no-array-sort
  return [...ids].sort();
};

const blobEntry = (id: BlobId): string => {
  // UTF-8 is not injective over JavaScript strings (every unpaired surrogate encodes to the same
  // U+FFFD bytes), so the entry name is the id's UTF-16 code units in hex.
  const maxIdLength = Math.floor((MAX_ENTRY_NAME_BYTES - "blobs/".length) / 4);
  if (id.length > maxIdLength) throw new RangeError("archive blob id is too long");
  let hex = "";
  for (let index = 0; index < id.length; index++) {
    // Code units on purpose: codePointAt would join a surrogate pair and lose the framing.
    // oxlint-disable-next-line unicorn/prefer-code-point
    hex += id.charCodeAt(index).toString(16).padStart(4, "0");
  }
  return `blobs/${hex}`;
};

const uint32 = (value: number, at: string): number => {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xff_ff_ff_ff) {
    throw new RangeError(`${at} does not fit in an archive uint32`);
  }
  return value;
};

const requireBytes = (bytes: Uint8Array, offset: number, length: number, at: string): void => {
  if (offset + length > bytes.length) throw new RangeError(`truncated archive at ${at}`);
};

type Entry = { name: string; bytes: Uint8Array<ArrayBuffer> };

/** The entries an archive of this manifest holds: the manifest, then its blobs by id. */
function entriesOf(
  manifest: unknown,
  blobs: ReadonlyMap<BlobId, Uint8Array<ArrayBuffer>>,
): Entry[] {
  const manifestJson = JSON.stringify(manifest);
  // lib.dom promises a string, but the platform answers undefined for undefined and functions.
  // oxlint-disable-next-line typescript/no-unnecessary-condition
  if (manifestJson === undefined) throw new TypeError("archive manifest is not JSON data");
  // Reachability read from the JSON that is written, so a toJSON cannot make it disagree.
  const ids = referencedBlobs(JSON.parse(manifestJson));
  // oxlint-disable-next-line unicorn/no-array-sort -- a fresh array
  const supplied = [...blobs.keys()].sort();
  if (ids.length !== supplied.length || ids.some((id, index) => id !== supplied[index])) {
    throw new TypeError(
      `archive blobs [${supplied.join(", ")}], expected referenced [${ids.join(", ")}]`,
    );
  }
  const entries: Entry[] = [{ name: MANIFEST_ENTRY, bytes: encoder.encode(manifestJson) }];
  for (const id of ids) {
    const bytes = blobs.get(id);
    if (bytes === undefined) throw new Error(`validated archive blob disappeared: ${id}`);
    entries.push({ name: blobEntry(id), bytes });
  }
  if (entries.length > MAX_ENTRIES) {
    throw new RangeError(`too many archive entries: ${entries.length}`);
  }
  return entries;
}

/** A deterministic archive of a JSON manifest and exactly the bytes it names. */
export function createSessionArchive(
  manifest: unknown,
  blobs: ReadonlyMap<BlobId, Uint8Array<ArrayBuffer>>,
): Uint8Array<ArrayBuffer> {
  const entries = entriesOf(manifest, blobs);
  const names = entries.map((entry) => {
    const name = encoder.encode(entry.name);
    if (name.length > MAX_ENTRY_NAME_BYTES) {
      throw new RangeError(`archive entry name is too long: ${entry.name}`);
    }
    return name;
  });
  const size = entries.reduce(
    (total, entry, index) =>
      total +
      ENTRY_HEADER_BYTES +
      (names[index]?.length ?? 0) +
      uint32(entry.bytes.length, entry.name),
    HEADER_BYTES,
  );
  const output = new Uint8Array(uint32(size, "archive size"));
  const view = new DataView(output.buffer);
  output.set(MAGIC);
  view.setUint32(MAGIC.length, entries.length, true);
  let offset = HEADER_BYTES;
  for (const [index, entry] of entries.entries()) {
    const name = names[index];
    if (name === undefined) throw new Error(`archive entry ${index} has no encoded name`);
    view.setUint16(offset, name.length, true);
    view.setUint32(offset + 2, entry.bytes.length, true);
    view.setUint32(offset + 6, crc32(entry.bytes), true);
    offset += ENTRY_HEADER_BYTES;
    output.set(name, offset);
    offset += name.length;
    output.set(entry.bytes, offset);
    offset += entry.bytes.length;
  }
  return output;
}

/**
 * The archive as the file it leaves as: a session and exactly the bytes it names, one argument
 * because it is one thing (`SessionSnapshot`, which this tier may not import). The name is the
 * caller's, because only the tier above knows what the take is called.
 */
export function sessionArchiveFile(
  snapshot: { session: unknown; blobs: ReadonlyMap<BlobId, Uint8Array<ArrayBuffer>> },
  name: string,
): File {
  return new File([createSessionArchive(snapshot.session, snapshot.blobs)], name, {
    type: ARCHIVE_MEDIA_TYPE,
  });
}

/** Every entry, each read and checksummed in one forward pass over the bytes. */
function readEntries(bytes: Uint8Array): Map<string, Uint8Array<ArrayBuffer>> {
  requireBytes(bytes, 0, HEADER_BYTES, "header");
  if (MAGIC.some((byte, index) => bytes[index] !== byte)) {
    throw new TypeError("not a web-audio-base archive");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(MAGIC.length, true);
  if (count < 1 || count > MAX_ENTRIES)
    throw new RangeError(`invalid archive entry count: ${count}`);
  const entries = new Map<string, Uint8Array<ArrayBuffer>>();
  let offset = HEADER_BYTES;
  for (let index = 0; index < count; index++) {
    requireBytes(bytes, offset, ENTRY_HEADER_BYTES, `entry ${index} header`);
    const nameLength = view.getUint16(offset, true);
    const payloadLength = view.getUint32(offset + 2, true);
    const checksum = view.getUint32(offset + 6, true);
    offset += ENTRY_HEADER_BYTES;
    requireBytes(bytes, offset, nameLength + payloadLength, `entry ${index}`);
    const name = decoder.decode(bytes.slice(offset, offset + nameLength));
    offset += nameLength;
    const payload = bytes.slice(offset, offset + payloadLength);
    offset += payloadLength;
    if (name.length === 0) throw new TypeError(`archive entry ${index} has an empty name`);
    if (entries.has(name)) throw new TypeError(`duplicate archive entry: ${name}`);
    if (crc32(payload) !== checksum) throw new TypeError(`corrupt archive entry: ${name}`);
    entries.set(name, payload);
  }
  if (offset !== bytes.length) throw new TypeError(`extra archive bytes after ${count} entries`);
  return entries;
}

/** Parse and fully validate a container before handing back any of it. */
export function parseSessionArchive(bytes: Uint8Array): SessionArchive {
  const entries = readEntries(bytes);
  const manifestBytes = entries.get(MANIFEST_ENTRY);
  if (manifestBytes === undefined) throw new TypeError(`missing archive entry: ${MANIFEST_ENTRY}`);
  let manifest: unknown;
  try {
    manifest = JSON.parse(decoder.decode(manifestBytes));
  } catch (error) {
    throw new TypeError(`invalid archive manifest: ${String(error)}`, { cause: error });
  }
  const ids = referencedBlobs(manifest);
  const expected = new Set([MANIFEST_ENTRY, ...ids.map((id) => blobEntry(id))]);
  for (const name of expected) {
    if (!entries.has(name)) throw new TypeError(`missing archive entry: ${name}`);
  }
  for (const name of entries.keys()) {
    if (!expected.has(name)) throw new TypeError(`extra or unsupported archive entry: ${name}`);
  }
  const blobs = new Map<BlobId, Uint8Array<ArrayBuffer>>();
  for (const id of ids) {
    const payload = entries.get(blobEntry(id));
    if (payload === undefined) throw new Error(`validated archive entry disappeared: ${id}`);
    blobs.set(id, payload);
  }
  return { manifest, blobs };
}
