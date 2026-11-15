import { expect, test } from "vitest";

import { isDurableEdit } from "./wire";

test("a command enters history exactly when it changes the session", () => {
  expect(isDurableEdit({ t: "gesture.end" })).toBe(false);
  expect(isDurableEdit({ t: "source.add", source: "a", name: "A" })).toBe(true);
});
