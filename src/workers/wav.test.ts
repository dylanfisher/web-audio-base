/** The WAV worker driven in Node, with the worker global it registers on stood up by the test. */
import { beforeAll, describe, expect, it } from "vitest";

import { encodeWav } from "@/lib/wav";

import type { WavReply, WavRequest } from "./wav";

/** What the worker posted back, each with what it transferred. */
const posted: { reply: WavReply; transfer: Transferable[] }[] = [];
let deliver: (data: WavRequest) => void = () => {};

beforeAll(async () => {
  Object.assign(globalThis, {
    self: {
      addEventListener: (_type: string, listener: (event: { data: WavRequest }) => void) => {
        deliver = (data) => {
          listener({ data });
        };
      },
      postMessage: (reply: WavReply, transfer: Transferable[] = []) => {
        posted.push({ reply, transfer });
      },
    },
  });
  await import("./wav");
});

describe("the WAV worker", () => {
  it("answers the same bytes the encoder makes on the main thread, moving them back", () => {
    posted.length = 0;
    const channels = [new Float32Array([0, 0.5, -1]), new Float32Array([1, -0.5, 0])];
    deliver({ channels, sampleRate: 44_100 });
    const [answer] = posted;
    expect(answer?.reply.t).toBe("encoded");
    if (answer?.reply.t !== "encoded") return;
    expect(answer.reply.wav).toEqual(encodeWav(channels, 44_100));
    expect(answer.transfer).toEqual([answer.reply.wav.buffer]);
  });

  it("answers a failure, never silence, for samples the encoder refuses", () => {
    posted.length = 0;
    deliver({ channels: [new Float32Array(2), new Float32Array(3)], sampleRate: 48_000 });
    expect(posted).toMatchObject([{ reply: { t: "failed" } }]);
  });
});
