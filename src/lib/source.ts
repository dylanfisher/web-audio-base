/**
 * @role What a source plays, as data: the payload of `source.load` and the same shape the session
 *   records. It lives in lib because both the command (src/app) and the store (src/state) need
 *   it, and neither may import the other.
 */
import { assertDurableText, DURABLE_TEXT_MAX, isRecord } from "./guards";
import { GEN_KINDS, isGenHz, type GenKind } from "./waveform";

/** The opaque identity of unchanged imported bytes in the blob store. */
export type BlobId = string;

/** The one rule for what may name stored bytes, wherever a blob id arrives from. */
export function assertBlobId(value: unknown, at: string): asserts value is BlobId {
  assertDurableText(value, at);
}

/**
 * What an imported blob's id is made of: a mark saying it was imported, a unique part that makes
 * it an identity, then the name of the file the bytes came in as. Everything before the name is
 * fixed-width, so the name gets the rest of `DURABLE_TEXT_MAX`.
 */
const IMPORT_MARK = "import:";
const IMPORT_UID_CHARS = 12;
const IMPORT_NAME_MAX = DURABLE_TEXT_MAX - IMPORT_MARK.length - IMPORT_UID_CHARS - 1;

/**
 * The id imported bytes are stored under: unique, opaque to everything that reads one, and
 * carrying the name of the file they arrived as. The file name is what a person recognizes the
 * audio by, so it rides on the durable string that already travels with the bytes rather than
 * becoming a field of its own. A long name is truncated, never refused.
 *
 * The uniqueness is the caller's `uid` rather than a draw taken here, because lib holds no state
 * and draws nothing random: two imports of one file are two blobs, and the ingest decides that.
 */
export function importedBlobId(fileName: string, uid: string): BlobId {
  return `${IMPORT_MARK}${uid.replaceAll("-", "").slice(0, IMPORT_UID_CHARS)}:${fileName.slice(0, IMPORT_NAME_MAX)}`;
}

/** The file name an id was minted from, or null for every id `importedBlobId` did not mint. */
export function importedFileName(id: BlobId): string | null {
  if (!id.startsWith(IMPORT_MARK)) return null;
  const separator = id.indexOf(":", IMPORT_MARK.length);
  if (separator === -1) return null;
  const name = id.slice(separator + 1);
  return name.length === 0 ? null : name;
}

/**
 * Real audio already in the blob store, or a generated source, which needs no ingest and keeps an
 * agent's repro a self-contained one-liner. A generator carries what it sounds like and nothing
 * about its length: every generated source is `GEN_SECS` long (src/lib/waveform.ts).
 */
export type SourceRef = { blobId: BlobId } | { gen: GenKind; hz?: number };

/** The generated half, for the code paths that have already ruled a blob out. */
export type GenSource = Extract<SourceRef, { gen: unknown }>;

/** Narrows to the blob half of a `SourceRef`. */
export function isBlobSource(source: object): source is Extract<SourceRef, { blobId: BlobId }> {
  return "blobId" in source;
}

/** Narrows to the generated half of a `SourceRef`: the complement of `isBlobSource`. */
export function isGenSource(source: object): source is GenSource {
  return "gen" in source;
}

/** The generated source a source is holding, or null for nothing loaded and for a blob. */
export const genOf = (source: SourceRef | null): GenSource | null =>
  source !== null && isGenSource(source) ? source : null;

/** Validate the exact JSON source union at the command and persistence boundaries. */
export function assertSourceRef(value: unknown, at = "source"): asserts value is SourceRef {
  if (!isRecord(value)) throw new TypeError(`${at} is not a source`);
  const source = value;
  if (isBlobSource(source)) {
    if (Object.keys(source).length !== 1)
      throw new TypeError(`${at} mixes blob and generator fields`);
    assertBlobId(source.blobId, `${at}.blobId`);
    return;
  }
  const expected = source.hz === undefined ? 1 : 2;
  if (Object.keys(source).length !== expected || !isGenSource(source)) {
    throw new TypeError(`${at} is not a generator source`);
  }
  if (!GEN_KINDS.some((kind) => kind === source.gen)) {
    throw new TypeError(`${at}.gen is unknown: ${source.gen}`);
  }
  if (source.hz !== undefined && (typeof source.hz !== "number" || !isGenHz(source.hz))) {
    throw new RangeError(`${at}.hz is not a frequency`);
  }
}
