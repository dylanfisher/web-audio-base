import { describe, expect, it } from "vitest";

import { cn } from "./cn";

describe("cn", () => {
  it("lets a later Tailwind utility win over an earlier one", () => {
    expect(cn("p-2", "p-4")).toBe("p-4");
  });
});
