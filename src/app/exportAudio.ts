/**
 * @role Audio leaving the app: the session as it stands turned into the commands that rebuild it,
 *   handed to the one render, and encoded as a .wav File (0015).
 * @instead The render itself → src/app/render.ts, which owns the context, the pump and the
 *   fingerprint; nothing here builds a graph. The order those commands go in → src/app/restore.ts.
 *   The fields an offered name is made of → src/lib/exportName.ts.
 */
import { effectSettleSecs } from "@/audio/params";
import {
  EXPORT_NAME_BASE,
  EXPORT_NAME_SEPARATOR,
  exportNameField,
  exportSourceName,
} from "@/lib/exportName";
import type { Fingerprint } from "@/lib/fingerprint";
import { renderRate, type RenderProgress } from "@/lib/progress";
import { clamp } from "@/lib/range";
import { rackSettleSecs } from "@/lib/settle";
import { genOf, importedFileName, isBlobSource, type SourceRef } from "@/lib/source";
import type { Session, SessionEffect } from "@/state/session";
import { sourceIn, type SessionState } from "@/state/store";

import type { Command } from "./commands";
// The export door composes the words a name is made of, the session's shapes, the render and the
// restoration order: one import each.
// oxlint-disable-next-line import/max-dependencies
import type { Instrument } from "./facade";
import { renderOffline } from "./render";
import { restorationCommands } from "./restore";

/** What an exported file is, and what one with nothing to say about where it came from is called. */
export const EXPORT_AUDIO_FILE = {
  extension: ".wav",
  mediaType: "audio/wav",
  base: EXPORT_NAME_BASE,
} as const;

/**
 * The longest export attempted, warm-up and take together. An OfflineAudioContext allocates its
 * whole output up front (stereo float at 48 kHz is 23 MB a minute), so a typo of an extra zero is
 * not a slow export but a tab the browser kills where no `catch` can report it.
 */
export const EXPORT_MAX_SECS = 60 * 60;

/** What an export is asked for, and the whole of it. An export spec is not session state. */
export type ExportSpec = {
  /** As typed; the file is named from it (`exportFileName`). */
  name: string;
  /** How long the take is, in seconds. */
  secs: number;
  /**
   * How far behind the live performance the take begins. Nought is where the ear is, a positive
   * number that many seconds ago, and a negative one that far past the ear, which is the only way
   * to ask for a stretch the performance has not reached yet. Longer ago than the performance has
   * run is its beginning.
   */
  backSecs: number;
  /** Whether the take begins at the top of the performance: `backSecs` then reads as the whole run. */
  fromStart: boolean;
  fadeInSecs: number;
  fadeOutSecs: number;
};

/**
 * One take as the render under it: a performance played from its own beginning, of which only the
 * last `secs` are kept. Everything time-varying counts from its own start and is drawn from a
 * seed, so warming the same commands for the same seconds stands every run where it stood.
 */
export type ExportTake = {
  /** Where in the performance the take begins: the elapsed run less the lookback. */
  beginsSecs: number;
  /** Seconds rendered ahead of the take and dropped from its head. Nought is a cold take. */
  warmSecs: number;
  /** The take itself: the length asked for, whatever the warm-up in front of it cost. */
  secs: number;
  /** Whether the cap cut the warm-up back, so the take begins earlier than it was asked to. */
  clamped: boolean;
};

export type AudioExport = {
  file: File;
  /** What the exported samples measure as: the surface an export is proved through. */
  fingerprint: Fingerprint;
  /** Exactly what the render was handed, so a proof can render the same commands again. */
  envelopes: Command[];
  /** The window that was rendered, for the same reason. */
  take: ExportTake;
  /**
   * How fast this machine rendered it, in rendered seconds a wall second, or null where the render
   * moved no clock. Measured on every export and never a constant: it is a fact about the machine.
   */
  rate: number | null;
};

/**
 * The longest memory in one rack: each instance that is wired in, at its values. A lane on one is
 * everything, because where a take falls in the lane's cycle depends on how long it has run.
 */
const rackMemories = (effects: readonly SessionEffect[]): number[] =>
  effects
    .filter((entry) => !entry.bypassed)
    .map((entry) =>
      Object.keys(entry.automation).length > 0
        ? Number.POSITIVE_INFINITY
        : effectSettleSecs(entry.effect, entry.params),
    );

/**
 * How long this session has to run before it stops sounding like where it has been: the longest
 * memory in any rack it holds, the sources' and the master's, and everything if anything in it
 * holds a lane. This is what makes a warm-up a settle rather than a replay (0015).
 */
export function sessionSettleSecs(session: Session): number {
  const memories: number[] = rackMemories(session.master.effects);
  for (const { id } of session.sourceList) {
    const source = sourceIn(session.sources, id);
    if (Object.keys(source.automation).length > 0) return Number.POSITIVE_INFINITY;
    memories.push(...rackMemories(source.effects));
  }
  return rackSettleSecs(memories);
}

/**
 * Where a take begins, given how long the live performance has been running. The warm-up is the
 * elapsed run less the offset, and `EXPORT_MAX_SECS` bounds the warm-up and the take together,
 * because a warm-up costs the allocation a take of its length does.
 *
 * The settle shortens a take begun at the ear or past it, and no other. A render is a replay from
 * the performance's own beginning, so the only way to reach a window a lookback names is to render
 * up to it. A take at the ear runs forward from where the performance has got to, and past the
 * session's longest memory the instrument it starts from is the one it would have started from.
 */
export function exportTake(
  elapsedSecs: number,
  { backSecs, secs, fromStart }: Pick<ExportSpec, "backSecs" | "secs" | "fromStart">,
  settleSecs = Number.POSITIVE_INFINITY,
): ExportTake {
  // The whole run is the lookback that reaches its beginning, so the flag is one number, not a
  // second path.
  const back = fromStart ? elapsedSecs : backSecs;
  const asked = elapsedSecs - back;
  const room = EXPORT_MAX_SECS - secs;
  const beginsSecs = clamp(asked, 0, room);
  const warmSecs = back <= 0 ? Math.min(beginsSecs, settleSecs) : beginsSecs;
  return { beginsSecs, warmSecs, secs, clamped: asked > room };
}

/** What a cut can land on and what no name may end on: the separator, and the hyphen in a field. */
const TRAILING_SEPARATOR = new RegExp(`[-${EXPORT_NAME_SEPARATOR}]+$`, "gu");

/** The device names Windows will not give a file, with or without an extension, in any case. */
const RESERVED = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  ...Array.from({ length: 9 }, (_, index) => `com${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `lpt${index + 1}`),
]);

/**
 * The longest a name may be, in the bytes a filesystem counts: a path component is 255 bytes on
 * ext4 and APFS, and one CJK character is three of them. Well under, so the extension fits.
 */
const NAME_MAX = 96;

const encoder = new TextEncoder();

/** As much of a name as fits, cut between characters rather than through a surrogate pair. */
function fitted(name: string): string {
  let kept = "";
  for (const character of name) {
    if (encoder.encode(kept + character).length > NAME_MAX) break;
    kept += character;
  }
  return kept;
}

/**
 * A typed name as the file an export is. A name a filesystem will not take is cleaned rather than
 * refused: the typed name is a description, not a path. It is read as the fields an offered name
 * is made of, each through the one rule about what a field holds, the empty ones left out. A name
 * that cleans away to nothing, or to one no desktop will make, falls back to the default.
 */
export function exportFileName(name: string): string {
  const { extension } = EXPORT_AUDIO_FILE;
  const typed = name.trim();
  // The extension comes off before the fields are cut, because a dot is not a mark a field keeps.
  const named = typed.toLowerCase().endsWith(extension) ? typed.slice(0, -extension.length) : typed;
  const cleaned = named
    .split(EXPORT_NAME_SEPARATOR)
    .map((field) => exportNameField(field))
    .filter((field) => field.length > 0)
    .join(EXPORT_NAME_SEPARATOR);
  // After the cut, which is what can leave a separator at the end of a name that had none.
  const stem = fitted(cleaned).replaceAll(TRAILING_SEPARATOR, "");
  const kept =
    stem.length === 0 || RESERVED.has(stem.toLowerCase()) ? EXPORT_AUDIO_FILE.base : stem;
  return `${kept}${extension}`;
}

/** What a source is made of, as one word: its generator's kind or its imported file's name. */
function sourceMadeOf(source: SourceRef | null): string | null {
  const gen = genOf(source);
  if (gen !== null) return gen.gen;
  return source !== null && isBlobSource(source) ? importedFileName(source.blobId) : null;
}

/**
 * The name an export of the session as it stands is offered: when it was made and what the active
 * source is made of. The clock is the caller's, because a name derived twice a minute apart is two
 * names, and a test that cannot say which minute it is in cannot assert either.
 */
export function defaultExportName(state: SessionState, when: Date): string {
  if (state.activeSource === null) return exportSourceName(null, when);
  return exportSourceName(sourceMadeOf(sourceIn(state.sources, state.activeSource).source), when);
}

/**
 * The commands a render replays to become this performance: the session's own restoration order,
 * then a `source.play` for every source that holds something to play. Playing is the export's own
 * intent, not a reading of the transport: someone who stopped everything to export has not asked
 * for a file of silence (0015). A source holding nothing has nothing to start.
 */
export function exportEnvelopes(session: Session): Command[] {
  return [
    ...restorationCommands(session),
    ...session.sourceList
      .filter(({ id }) => sourceIn(session.sources, id).source !== null)
      .map(({ id }): Command => ({ t: "source.play", source: id })),
  ];
}

/**
 * What an export refuses before it renders anything. Every one is a field with no sensible absence:
 * a spec that does not say where the take begins would silently take a different part of the
 * performance. Checked because the callers that are not typechecked (the browser scenarios, a
 * driver) are the ones that could omit a field, and refused here rather than minutes later.
 */
function refuse(spec: ExportSpec): void {
  if (typeof spec.fromStart !== "boolean") {
    throw new TypeError(`an export says where it begins: ${String(spec.fromStart)}`);
  }
  if (!Number.isFinite(spec.secs) || spec.secs <= 0 || spec.secs > EXPORT_MAX_SECS) {
    throw new RangeError(`an export is between 0 and ${EXPORT_MAX_SECS} seconds: ${spec.secs}`);
  }
  if (!Number.isFinite(spec.backSecs) || Math.abs(spec.backSecs) > EXPORT_MAX_SECS) {
    throw new RangeError(
      `an export begins within ${EXPORT_MAX_SECS} seconds of here: ${String(spec.backSecs)}`,
    );
  }
}

/**
 * One export: the session as it stands rendered offline, warmed to its settle point, faded at the
 * ends if asked, and encoded as a file. The bytes its sources name come from the instrument's own
 * snapshot, because the render builds a host with no storage of its own.
 */
export async function exportAudio(
  instrument: Pick<Instrument, "probe" | "snapshot">,
  spec: ExportSpec,
  onProgress?: (progress: RenderProgress) => void,
): Promise<AudioExport> {
  refuse(spec);
  let rate: number | null = null;
  const { session, blobs } = await instrument.snapshot();
  // The live performance's elapsed run, read now, so the take begins where the ear was when the
  // export was asked for. After the snapshot, because the settle bound is a function of it.
  const take = exportTake(instrument.probe().at, spec, sessionSettleSecs(session));
  const envelopes = exportEnvelopes(session);
  const result = await renderOffline({
    secs: take.warmSecs + take.secs,
    fromSecs: take.warmSecs,
    envelopes,
    // Only when there are any: a session of generated sources needs no storage at all.
    ...(blobs.size === 0 ? {} : { blobs }),
    fadeInSecs: spec.fadeInSecs,
    fadeOutSecs: spec.fadeOutSecs,
    wav: true,
    // Kept as it arrives, so a render that threw halfway has still measured this machine.
    onProgress: (progress) => {
      rate = renderRate(progress) ?? rate;
      onProgress?.(progress);
    },
  });
  // A command the render refused is an error on a stream nobody else reads, and the file would
  // leave anyway with a source silently missing from it.
  const failed = result.events.find((event) => event.t === "error");
  if (failed !== undefined) {
    throw new Error(`the export's render refused a command: ${failed.detail}`);
  }
  // Asked for one line above: a missing file is the render having changed under this caller.
  if (result.wav === undefined) throw new Error("the export rendered no wav");
  return {
    file: new File([result.wav], exportFileName(spec.name), { type: EXPORT_AUDIO_FILE.mediaType }),
    fingerprint: result.fingerprint,
    envelopes,
    take,
    rate,
  };
}
