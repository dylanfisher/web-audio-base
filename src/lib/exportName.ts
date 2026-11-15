/**
 * @role What a take is called: the fields an offered export name is made of, the one rule about
 *   what a field may hold, and when it was made.
 * @instead Cutting a name to what a filesystem takes, and the extension it wears →
 *   src/app/exportAudio.ts, which owns the byte cap and the names Windows reserves.
 */
import { AUDIO_FILE_EXTENSIONS } from "./audioFile";

/** Two digits, so January the ninth sorts before October rather than between it and November. */
const padded = (value: number): string => String(value).padStart(2, "0");

/**
 * When a take was made, as the two fields of its name that keep two takes of one source apart: the
 * local day and the local minute, in digits every filesystem writes back unchanged. Local, because
 * "when it was made" is the clock the person making it was reading.
 */
export const exportDateStamp = (when: Date): { day: string; minute: string } => ({
  day: `${when.getFullYear()}-${padded(when.getMonth() + 1)}-${padded(when.getDate())}`,
  minute: `${padded(when.getHours())}${padded(when.getMinutes())}`,
});

/** What separates two fields of a take's name, and the one mark a field may not hold. */
export const EXPORT_NAME_SEPARATOR = "_";

/** The app's own name, as the field every take's name carries whatever else it says. */
export const EXPORT_NAME_BASE = "web-audio-base-export";

/**
 * The apostrophes a field drops rather than breaks on: `Don't Stop` is `Dont-Stop`, not
 * `Don-t-Stop`, because a mark inside a word is not a word boundary. Every shape one arrives in:
 * the typewriter one, both curly ones, the grave and acute a keyboard without them stands in with,
 * and the two modifier letters, which `\p{L}` would otherwise carry into the filename.
 */
const NAME_DROPPED = /['‘’`´ʼʻ]+/gu;

/**
 * Everything else a field may not hold, as a run: one run is one hyphen, so `AC/DC: live` is
 * `AC-DC-live`. Letters, digits and hyphens are all that survives, which leaves `_` free to
 * separate two fields.
 */
const NAME_UNWRITABLE = /[^\p{L}\p{N}-]+/gu;

/** One field of a take's name, as the one word a field is: the whole rule about what reaches a filename. */
export const exportNameField = (text: string): string =>
  text
    // Composed first: macOS hands back a picked file's name decomposed, where an accent is a
    // combining mark, and a mark is not a letter.
    .normalize("NFC")
    .replaceAll(NAME_DROPPED, "")
    .replaceAll(NAME_UNWRITABLE, "-")
    .replaceAll(/-{2,}/gu, "-")
    .replaceAll(/^-|-$/gu, "");

/**
 * The name an export is offered: the local day, the app's own name with the local minute on it,
 * and what the source is made of (the file it was imported as, or its generator), each one word
 * and joined by `_`. A field that says nothing is left out rather than joined empty. The source's
 * own extension comes off, since `birds.wav.wav` is nobody's idea of a take.
 *
 * The date leads because the reader of this string cuts it to a filesystem's length from the end,
 * and a stamp at the tail would be the first thing a long file name pushes off.
 */
export const exportSourceName = (made: string | null, when: Date): string => {
  const extension =
    made === null
      ? undefined
      : AUDIO_FILE_EXTENSIONS.find((suffix) => made.toLowerCase().endsWith(suffix));
  const stem =
    made === null ? "" : extension === undefined ? made : made.slice(0, -extension.length);
  const { day, minute } = exportDateStamp(when);
  return [day, `${EXPORT_NAME_BASE}-${minute}`, stem]
    .map((field) => exportNameField(field))
    .filter((field) => field.length > 0)
    .join(EXPORT_NAME_SEPARATOR);
};
