/**
 * @role The output side of the graph: the master bus every source lands in: master rack, sum,
 *   limiter, soft clip. Present from the first sound, so nothing downstream
 *   is written against an unbounded output (0004).
 * @instead A source's own nodes → src/audio/chain.ts. Nothing here knows what a source is.
 */
import { peakMagnitude, rmsMagnitude } from "@/lib/peaks";
import { METER_WINDOW } from "./chain";
import { createEffectRack } from "./effects/rack";
import { createMasterEffects, type MasterEffects } from "./masterEffects";

/**
 * The live context. Interactive latency, because the person playing it hears the gap between a
 * command and its sound. A context built before the page has seen a gesture starts suspended and
 * its clock stands still until it resumes; the engine resumes it on the first play, the command
 * that is also the gesture. The engine calls this and never constructs an `AudioContext` itself.
 */
export function createLiveContext(): AudioContext {
  return new AudioContext({ latencyHint: "interactive" });
}

/** Where the limiter starts working, in dB. Below it the bus is transparent. */
const LIMITER_THRESHOLD_DB = -3;
/** The soft clip's asymptote: the bus cannot output more than this, however many sources play. */
export const SOFT_CLIP_CEILING = 0.98;
const SOFT_CLIP_STEPS = 2048;

/**
 * tanh, sampled. Past the limiter this is the last thing between a sum of sources and the device,
 * so it saturates rather than wrapping: too much gain becomes a squashed transient you can hear,
 * never the digital tearing of a hard clip.
 */
function softClipCurve(): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(SOFT_CLIP_STEPS);
  for (let i = 0; i < SOFT_CLIP_STEPS; i++) {
    const x = (i / (SOFT_CLIP_STEPS - 1)) * 2 - 1;
    curve[i] = SOFT_CLIP_CEILING * Math.tanh(x / SOFT_CLIP_CEILING);
  }
  return curve;
}

/**
 * The whole output's instantaneous peak, one number per channel, and the power of the louder of
 * the two (`rmsMagnitude`), which a reading that should not flicker on every transient rests on.
 * Usually in [0, 1] but free to read hotter, because it is measured before the ceiling.
 */
export type MasterPeek = {
  left: number;
  right: number;
  level: number;
};

/** A read of an output with nothing in it. A reader mints one and the bus fills it in place. */
export const emptyMasterPeek = (): MasterPeek => ({ left: 0, right: 0, level: 0 });

/** Empty a read in place, for a reader with no bus to fill it: an instrument with no audio. */
export function clearMasterPeek(out: MasterPeek): void {
  out.left = 0;
  out.right = 0;
  out.level = 0;
}

/** The master bus: the node everything connects into, the rack it runs through, and the meter. */
export type MasterBus = {
  input: GainNode;
  /**
   * The rack that is no source's, between the sum of the sources and the limiter. Built here
   * because this is where the sum is, and this is the one call both hosts make, so an offline
   * render runs through the same rack rather than a second one beside it.
   */
  effects: MasterEffects;
  /** The per-frame read, filled into `out`. Allocation-free after construction. */
  peek(out: MasterPeek): void;
};

/**
 * The master bus. Takes a `BaseAudioContext`, so the live context and an offline render go
 * through the same protection: a limiter that existed only live would make the offline
 * fingerprint a measurement of a different signal.
 *
 * The meter is a dead-end tap on the sum the rack hands back, before the limiter and the clip, for
 * the reason a console's meter sits before its master fader: past `SOFT_CLIP_CEILING` nothing can
 * read above 0.98, so a post-clip meter could never say the output was too hot, which is the one
 * thing a clip indicator exists to say. The split is discrete, so a mono sum reads on the left and
 * silence on the right rather than both channels reading one number.
 */
export function createMasterBus(ctx: BaseAudioContext): MasterBus {
  const input = ctx.createGain();
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = LIMITER_THRESHOLD_DB;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.1;
  const clip = ctx.createWaveShaper();
  clip.curve = softClipCurve();
  clip.oversample = "4x";

  const summed = ctx.createGain();
  const effects = createMasterEffects(ctx, createEffectRack(ctx, summed));
  input.connect(effects.input);
  summed.connect(limiter).connect(clip).connect(ctx.destination);

  const splitter = ctx.createChannelSplitter(2);
  summed.connect(splitter);
  const tap = (channel: number) => {
    const analyser = ctx.createAnalyser();
    analyser.fftSize = METER_WINDOW;
    splitter.connect(analyser, channel);
    const scratch = new Float32Array(analyser.fftSize);
    // One read per tap, filled in place: two numbers off one fetched window, and no allocation
    // after construction.
    const read = { peak: 0, rms: 0 };
    return (): typeof read => {
      analyser.getFloatTimeDomainData(scratch);
      read.peak = peakMagnitude(scratch);
      read.rms = rmsMagnitude(scratch);
      return read;
    };
  };
  const readLeft = tap(0);
  const readRight = tap(1);

  return {
    input,
    effects,
    peek: (out) => {
      const left = readLeft();
      const right = readRight();
      out.left = left.peak;
      out.right = right.peak;
      out.level = Math.max(left.rms, right.rms);
    },
  };
}
