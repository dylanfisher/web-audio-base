import { expect, test } from "vitest";

import { GEN_SECS, renderGen } from "@/lib/waveform";

import { renderGenBuffer } from "./genBuffer";
import { hostContext } from "./sourceDouble";

test("a generated source is one channel at the context's own rate, the samples lib makes", () => {
  const { context } = hostContext(8000);
  const buffer = renderGenBuffer(context, { gen: "sine", hz: 100 });
  expect(buffer.numberOfChannels).toBe(1);
  expect(buffer.sampleRate).toBe(8000);
  expect(buffer.length).toBe(GEN_SECS * 8000);
  expect(buffer.getChannelData(0)).toEqual(
    renderGen("sine", { secs: GEN_SECS, sampleRate: 8000, hz: 100 }),
  );
});
