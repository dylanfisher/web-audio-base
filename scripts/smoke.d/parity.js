/** @role Parity: every 16-bit sample of a rendered WAV against the graph samples it was written from. */
import {
  WAV_BITS,
  WAV_BYTES_PER_SAMPLE,
  WAV_HEADER_BYTES,
  WAV_QUANTIZATION_EPSILON,
} from "../../src/lib/wav.ts";
import { fail, PARITY_RENDER_SECS, report } from "./harness.js";

export const exportParity = async ({ page }) => {
  // The raw output of the exact OfflineAudioContext the render builds, against the WAV the same
  // render returned. Intercepting startRendering keeps this independent of how render.ts encodes,
  // with no second graph and no AudioBuffer exposed through the facade.
  const parity = await page.evaluate(
    async ({ bits, bytesPerSample, epsilon, headerBytes, secs }) => {
      const original = OfflineAudioContext.prototype.startRendering;
      let graph;
      OfflineAudioContext.prototype.startRendering = async function () {
        const rendered = await original.call(this);
        // Copied, because a render hands its samples back before it returns (src/app/render.ts),
        // so a reference would be empty channels by the time the loop below reads them. Taken
        // before any fade, which this spec asks for none of: a fade added to it would have to be
        // applied here too, or the comparison would report the fade as a parity break.
        graph = {
          length: rendered.length,
          numberOfChannels: rendered.numberOfChannels,
          sampleRate: rendered.sampleRate,
          data: Array.from({ length: rendered.numberOfChannels }, (_, channel) =>
            Float32Array.from(rendered.getChannelData(channel)),
          ),
        };
        return rendered;
      };

      let result;
      try {
        result = await window.base.render({
          secs,
          envelopes: [
            { t: "source.add", source: "a", name: "A" },
            { t: "source.load", source: "a", ref: { gen: "sine", hz: 733 } },
            { t: "param.set", source: "a", param: "source.gain", value: 0.37 },
            {
              t: "automation.set",
              source: "a",
              param: "source.gain",
              // Gesture-relative, and as long as the render: a lane repeats on its own length, so
              // a shorter one would cross the two windows below rather than rise through them.
              points: [
                { at: 0, value: 0.02 },
                { at: secs, value: 1 },
              ],
            },
            { t: "effect.add", source: "a", id: "trm", effect: "trim" },
            { t: "param.set", source: "a", instance: "trm", param: "trim.gain", value: 1.4 },
            // And one on the master rack, so the rack under every source is inside the graph this
            // parity is taken of: it is built by the one createMasterBus both hosts call (0004).
            { t: "effect.add", source: null, id: "mst", effect: "trim" },
            { t: "param.set", source: null, instance: "mst", param: "trim.gain", value: 0.8 },
            { t: "source.play", source: "a" },
          ],
          wav: true,
        });
      } finally {
        OfflineAudioContext.prototype.startRendering = original;
      }
      if (graph === undefined || result.wav === undefined) {
        throw new Error("the render did not produce both graph samples and a WAV");
      }

      const binary = atob(result.wav);
      const bytes = Uint8Array.from(binary, (character) => character.codePointAt(0) ?? 0);
      const view = new DataView(bytes.buffer);
      const channels = view.getUint16(22, true);
      const sampleRate = view.getUint32(24, true);
      const dataBytes = view.getUint32(40, true);
      const frames = dataBytes / (channels * bytesPerSample);
      if (
        channels !== graph.numberOfChannels ||
        sampleRate !== graph.sampleRate ||
        frames !== graph.length ||
        bytes.length !== headerBytes + dataBytes
      ) {
        throw new Error("the WAV's shape differs from the AudioBuffer it was rendered from");
      }

      let maxDelta = 0;
      let audible = false;
      const negativeScale = 2 ** (bits - 1);
      const positiveScale = negativeScale - 1;
      for (let frame = 0; frame < frames; frame++) {
        for (let channel = 0; channel < channels; channel++) {
          const at = headerBytes + (frame * channels + channel) * bytesPerSample;
          const pcm = view.getInt16(at, true);
          const written = pcm / (pcm < 0 ? negativeScale : positiveScale);
          const rendered = graph.data[channel][frame];
          const delta = Math.abs(rendered - written);
          if (delta > maxDelta) maxDelta = delta;
          if (Math.abs(rendered) > 0.01) audible = true;
          // Written so a NaN, which compares false to everything, fails rather than passes.
          if (!(delta <= epsilon)) {
            throw new Error(`sample ${channel}:${frame} differs by ${delta}, above ${epsilon}`);
          }
        }
      }
      const rms = (fromSecs, toSecs) => {
        const from = Math.round(fromSecs * sampleRate);
        const to = Math.round(toSecs * sampleRate);
        let sum = 0;
        let count = 0;
        for (const data of graph.data) {
          for (let frame = from; frame < to; frame++) {
            sum += data[frame] * data[frame];
            count++;
          }
        }
        return Math.sqrt(sum / count);
      };
      // Apart from the parity: two windows of the raw graph either side of the lane's rise on a
      // steady sine, which only a lane that reached the rendered samples can part.
      return {
        audible,
        channels,
        frames,
        maxDelta,
        earlyRms: rms(0.06, 0.08),
        lateRms: rms(0.13, 0.15),
      };
    },
    {
      bits: WAV_BITS,
      bytesPerSample: WAV_BYTES_PER_SAMPLE,
      epsilon: WAV_QUANTIZATION_EPSILON,
      headerBytes: WAV_HEADER_BYTES,
      secs: PARITY_RENDER_SECS,
    },
  );

  if (!parity.audible) fail("the parity render is silence", parity);
  if (!(parity.earlyRms > 0) || parity.lateRms <= parity.earlyRms * 1.75) {
    fail("the lane did not raise the rendered gain", parity);
  }
  report(
    `a render's WAV matches its ${parity.frames * parity.channels} graph samples within ` +
      `${WAV_QUANTIZATION_EPSILON} (max ${parity.maxDelta}), a source's rack, its lane and the ` +
      "master rack all inside that graph",
  );
};
