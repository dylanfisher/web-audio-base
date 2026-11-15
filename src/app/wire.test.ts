import { expect, test } from "vitest";

import { isDurableEdit } from "./wire";

test("a command that changes nothing durable never enters history", () => {
  expect(isDurableEdit({ t: "gesture.end" })).toBe(false);
});
