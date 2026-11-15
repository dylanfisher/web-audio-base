/**
 * @role The WAV worker: the message shell around the one encoder, so an export's encode runs off
 *   the thread a hand is on. It holds no state past the request it answers (0016).
 * @instead The encoding itself → src/lib/wav.ts, which Node tests without a worker. Building this
 *   worker and asking it → src/app/wavEncode.ts.
 */
import { encodeWav } from "@/lib/wav";

/** Encode these samples. Their buffers are moved here, so the caller no longer holds them. */
export type WavRequest = { channels: readonly Float32Array[]; sampleRate: number };

export type WavReply =
  | { t: "encoded"; wav: Uint8Array<ArrayBuffer> }
  | { t: "failed"; detail: string };

// The worker global. The project's lib carries DOM and WebWorker together, so `self` resolves to the
// window's shape; this module-local declaration is the narrower truth here.
declare const self: DedicatedWorkerGlobalScope;

self.addEventListener("message", (event: MessageEvent<WavRequest>) => {
  // Never silent: a refusal is a reply, so the host hears it rather than waiting forever.
  let reply: WavReply;
  try {
    reply = { t: "encoded", wav: encodeWav(event.data.channels, event.data.sampleRate) };
  } catch (error) {
    self.postMessage({ t: "failed", detail: String(error) } satisfies WavReply);
    return;
  }
  self.postMessage(reply, [reply.wav.buffer]);
});
