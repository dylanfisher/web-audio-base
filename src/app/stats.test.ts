import { afterEach, expect, test } from "vitest";

import { BYTES_PER_MB, heapMb } from "./stats";

afterEach(() => {
  Reflect.deleteProperty(performance, "memory");
});

test("the heap is null where the browser does not say, never a measured zero", () => {
  expect(heapMb()).toBeNull();
});

test("the heap is read in megabytes where the browser says", () => {
  Object.defineProperty(performance, "memory", {
    configurable: true,
    value: { usedJSHeapSize: 3 * BYTES_PER_MB },
  });
  expect(heapMb()).toBe(3);
});
