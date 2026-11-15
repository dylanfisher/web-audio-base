/**
 * @role What a source accepts as an audio file, declared once: the picker's filter, the guard
 *   before an ingest and any drop target read this list rather than restating it. The name is the
 *   whole test, because sniffing a format means reading bytes the decoder is about to read again.
 */

/**
 * Every extension a source accepts, lowercase and dotted. The list is what `decodeAudioData`
 * handles on the browsers this runs on, so an accepted file is stored unchanged and never
 * converted. `.aif` is the same format as `.aiff` under its other common name.
 */
export const AUDIO_FILE_EXTENSIONS = [
  ".wav",
  ".aiff",
  ".aif",
  ".mp3",
  ".m4a",
  ".flac",
  ".ogg",
] as const;

/** The `accept` attribute of every control that takes one of these files. */
export const AUDIO_FILE_ACCEPT = AUDIO_FILE_EXTENSIONS.join(",");

/**
 * Whether this name is one a source will take. Name only: a drop carries a `type` the operating
 * system may have left empty, and the decode reports a bad file anyway.
 */
export function isAcceptedAudioFile(name: string): boolean {
  const lower = name.toLowerCase();
  return AUDIO_FILE_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

/** The message an import refuses a file with, worded once for every caller. */
export const unacceptedAudioFile = (name: string): string =>
  `${name} is not an accepted audio file — ${AUDIO_FILE_ACCEPT}`;
