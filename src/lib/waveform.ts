/**
 * @role The generated test sources as pure maths: the samples behind a `{"gen":…}` load, made
 *   identically live and offline so an agent needs no audio fixtures in the repo. Anything that
 *   needs an AudioContext does not belong here.
 */
import { positive } from "./guards";
import { mulberry32 } from "./random";

/** The generators. Commands, tests and any picker all read this one list. */
export const GEN_KINDS = ["sine", "click-train", "sweep", "noise", "silence"] as const;
export type GenKind = (typeof GEN_KINDS)[number];

/**
 * What `hz` means per generator, and its value when a load omits it: the pitch of a sine, clicks
 * per second for a click train, the low end a sweep starts from. Noise and silence have no
 * frequency, and a load that sets one for them is ignored rather than refused. Zero is how a
 * generator says it has none.
 */
export const DEFAULT_HZ: Record<GenKind, number> = {
  sine: 440,
  "click-train": 4,
  sweep: 40,
  noise: 0,
  silence: 0,
};

/** Every generator peaks here, so swapping sources never changes the gain staging under test. */
export const AMPLITUDE = 0.5;
/** A sweep runs exponentially from its `hz` up to here. */
export const SWEEP_END_HZ = 8000;
/** The click's decay. Long enough to hear, short enough that its onset is still the timing edge. */
export const CLICK_SECS = 0.002;

/**
 * The `hz` a load may carry: any frequency, fractions included, or zero for the generators that
 * have none.
 */
export const isGenHz = (hz: number): boolean => Number.isFinite(hz) && hz >= 0;

/**
 * How long every generated source is. A load carries what it sounds like and nothing about its
 * length, so this is the one length every caller renders at.
 */
export const GEN_SECS = 4;

/** The frequency a generator renders: zero and an omitted value both mean its default. */
export const effectiveGenHz = (kind: GenKind, hz?: number): number =>
  hz === undefined || hz === 0 ? DEFAULT_HZ[kind] : hz;

export type GenSpec = { secs: number; sampleRate: number; hz?: number };

/**
 * Samples in a plain, never-shared buffer: the narrower of the two Float32Array shapes, and the
 * one Web Audio's `copyToChannel` and `WaveShaperNode.curve` accept.
 */
export type Samples = Float32Array<ArrayBuffer>;

const NOISE_SEED = 0x9e_37_79_b9;

function sine(out: Samples, hz: number, sampleRate: number): void {
  const step = (2 * Math.PI * hz) / sampleRate;
  for (let i = 0; i < out.length; i++) out[i] = AMPLITUDE * Math.sin(step * i);
}

/**
 * One click every `1/hz` seconds, each a short linear decay. The onset lands on an exact sample,
 * which is what makes a click train the source that shows a timing error: an offset of a
 * millisecond moves a visible edge, where a sine only changes phase. The grid is
 * `n · round(rate/hz)`, exact only when `rate/hz` is whole; otherwise the train runs at the
 * rounded period (about one frame a second of timing error at 48kHz/7Hz), deterministically.
 */
function clickTrain(out: Samples, hz: number, sampleRate: number): void {
  const period = Math.max(1, Math.round(sampleRate / hz));
  const decay = Math.max(1, Math.round(sampleRate * CLICK_SECS));
  for (let start = 0; start < out.length; start += period) {
    for (let j = 0; j < decay && start + j < out.length; j++) {
      out[start + j] = AMPLITUDE * (1 - j / decay);
    }
  }
}

/**
 * Exponential sweep from `hz` to SWEEP_END_HZ. Phase is integrated rather than computed per
 * sample, because `sin(2π f(t) t)` sweeps at twice the rate it claims to. The frequency advances
 * by a constant ratio per sample rather than by `ratio ** (i / length)`: the same curve for one
 * multiply instead of a pow per sample.
 */
function sweep(out: Samples, hz: number, sampleRate: number): void {
  const step = (SWEEP_END_HZ / hz) ** (1 / out.length);
  const radiansPerCycle = (2 * Math.PI) / sampleRate;
  let frequency = hz;
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    out[i] = AMPLITUDE * Math.sin(phase);
    phase += frequency * radiansPerCycle;
    frequency *= step;
  }
}

function noise(out: Samples): void {
  const random = mulberry32(NOISE_SEED);
  for (let i = 0; i < out.length; i++) out[i] = AMPLITUDE * (random() * 2 - 1);
}

/**
 * The samples for one generated source. `hz` comes from a command and is validated here, the one
 * place every generated buffer is made.
 */
export function renderGen(kind: GenKind, spec: GenSpec): Samples {
  positive(spec.secs, "gen secs");
  const hz = spec.hz ?? DEFAULT_HZ[kind];
  if (!isGenHz(hz)) throw new RangeError(`gen hz is not a frequency: ${hz}`);

  // Before `frames`: a NaN rate makes `frames` NaN, `NaN < 1` is false, and `new Float32Array(NaN)`
  // is the silent zero-length buffer the guard below exists to prevent.
  positive(spec.sampleRate, "gen sampleRate");
  const frames = Math.round(spec.secs * spec.sampleRate);
  // `secs > 0` is not enough: below half a sample period the rounded frame count is zero, and a
  // zero-length buffer fails later, as a DOMException in createBuffer.
  if (frames < 1) {
    throw new RangeError(`gen secs is shorter than one sample: ${String(spec.secs)}`);
  }
  const out = new Float32Array(frames);
  // A generator with no frequency ignores one; a tonal generator given zero would divide by it.
  const pitch = effectiveGenHz(kind, hz);
  switch (kind) {
    case "silence":
      return out;
    case "sine":
      sine(out, pitch, spec.sampleRate);
      return out;
    case "click-train":
      clickTrain(out, pitch, spec.sampleRate);
      return out;
    case "sweep":
      sweep(out, pitch, spec.sampleRate);
      return out;
    case "noise":
      noise(out);
      return out;
    default:
      // `kind` arrived as JSON, so this is reachable however exhaustive the union looks.
      throw new TypeError(`unknown generator: ${String(kind)}`);
  }
}
