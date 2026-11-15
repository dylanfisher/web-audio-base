/** The WAV encode off the main thread, through a port the test answers for the worker. */
import { describe, expect, it } from "vitest";

import { encodeWav } from "@/lib/wav";
import type { WavReply, WavRequest } from "@/workers/wav";

import { encodeThrough } from "./wavEncode";
import type { WorkerPort } from "./workerPort";

/** A port whose worker the test plays: what it was posted, and a way to reply or fail. */
function fakePort() {
  const posted: { message: WavRequest; transfer: Transferable[] }[] = [];
  const heard: { reply: ((reply: WavReply) => void)[]; failure: ((detail: string) => void)[] } = {
    reply: [],
    failure: [],
  };
  const port: WorkerPort<WavRequest, WavReply> = {
    post: (message, transfer = []) => {
      posted.push({ message, transfer });
    },
    listen: (next) => {
      heard.reply.push(next);
    },
    listenFailure: (next) => {
      heard.failure.push(next);
    },
  };
  const reply = (answer: WavReply): void => {
    for (const listener of heard.reply) listener(answer);
  };
  const failWith = (detail: string): void => {
    for (const listener of heard.failure) listener(detail);
  };
  return { port, posted, reply, failWith };
}

describe("encodeThrough", () => {
  it("hands the worker the samples, moving each buffer once, and answers what it encoded", async () => {
    const { port, posted, reply } = fakePort();
    const shared = new Float32Array(8);
    const channels = [shared.subarray(0, 4), shared.subarray(4), new Float32Array([0.5, -0.5])];
    const encoded = encodeThrough(port, channels, 48_000);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.message).toEqual({ channels, sampleRate: 48_000 });
    // Two views of one buffer move it once: a buffer named twice in a transfer list is refused.
    expect(posted[0]?.transfer).toEqual([shared.buffer, channels[2]?.buffer]);
    const wav = encodeWav([new Float32Array(2)], 48_000);
    reply({ t: "encoded", wav });
    await expect(encoded).resolves.toBe(wav);
  });

  it("refuses with the worker's own word, whether it answered a failure or failed outright", async () => {
    const first = fakePort();
    const refused = encodeThrough(first.port, [new Float32Array(1)], 48_000);
    first.reply({ t: "failed", detail: "the channels differ in length" });
    await expect(refused).rejects.toThrow(/WAV worker.*the channels differ in length/u);

    const second = fakePort();
    const broken = encodeThrough(second.port, [new Float32Array(1)], 48_000);
    second.failWith("it failed to start");
    await expect(broken).rejects.toThrow(/WAV worker.*it failed to start/u);
  });
});
