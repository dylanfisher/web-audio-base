/**
 * @role A render's WAV encoded off the main thread: the one place the WAV worker is built, asked
 *   once and let go (0016).
 * @instead The encoding → src/lib/wav.ts, which the worker runs. The worker's message shell →
 *   src/workers/wav.ts. The listeners around it → src/app/workerPort.ts.
 */
import type { WavReply, WavRequest } from "@/workers/wav";

import { workerPort, type WorkerPort } from "./workerPort";

/**
 * Ask `port` for one WAV and answer it. Every channel's buffer moves to the worker, each once
 * however many views share it, so the caller's views are empty afterwards: measure them first.
 */
export function encodeThrough(
  port: WorkerPort<WavRequest, WavReply>,
  channels: readonly Float32Array<ArrayBuffer>[],
  sampleRate: number,
): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    port.listen((reply) => {
      if (reply.t === "encoded") resolve(reply.wav);
      else reject(new Error(`the WAV worker refused the samples: ${reply.detail}`));
    });
    port.listenFailure((detail) => {
      reject(new Error(`the WAV worker failed: ${detail}`));
    });
    port.post({ channels, sampleRate }, [...new Set(channels.map((channel) => channel.buffer))]);
  });
}

/**
 * One WAV, encoded by a worker of its own that is let go once it answers, so nothing outlives the
 * render it served. The samples move to it rather than being copied: an hour of stereo is over a
 * gigabyte, which a copy would double.
 */
export async function encodeWavOffThread(
  channels: readonly Float32Array<ArrayBuffer>[],
  sampleRate: number,
): Promise<Uint8Array<ArrayBuffer>> {
  // Inline, and it may not be lifted: a bundler rewrites this expression where it stands.
  const worker = new Worker(new URL("../workers/wav.ts", import.meta.url), {
    type: "module",
    name: "web-audio-base-wav",
  });
  try {
    return await encodeThrough(workerPort(worker), channels, sampleRate);
  } finally {
    worker.terminate();
  }
}
