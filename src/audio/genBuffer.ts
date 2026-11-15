/**
 * @role A generated source as an AudioBuffer: the seam between the sample maths in
 *   src/lib/waveform.ts and the graph.
 * @instead Imported bytes → decoded by the audio host that owns the context, through
 *   src/audio/decodeCache.ts.
 */
import type { GenSource } from "@/lib/source";
import { GEN_SECS, renderGen } from "@/lib/waveform";

/** A generated source is one channel of maths. */
const CHANNELS = 1;

/**
 * The buffer for a generated source at the context's own sample rate, so the samples an offline
 * render measures are generated for that render's rate rather than resampled into it.
 */
export function renderGenBuffer(ctx: BaseAudioContext, source: GenSource): AudioBuffer {
  const samples = renderGen(source.gen, {
    secs: GEN_SECS,
    sampleRate: ctx.sampleRate,
    ...(source.hz === undefined ? {} : { hz: source.hz }),
  });
  const buffer = ctx.createBuffer(CHANNELS, samples.length, ctx.sampleRate);
  buffer.copyToChannel(samples, 0);
  return buffer;
}
