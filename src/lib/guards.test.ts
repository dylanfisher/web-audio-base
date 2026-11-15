import { describe, expect, it } from "vitest";

import {
  assertDurableText,
  DURABLE_TEXT_MAX,
  exactKeys,
  finite,
  flag,
  isRecord,
  objectAt,
  oneOf,
  positive,
  whole,
  within,
} from "./guards";

describe("isRecord", () => {
  it("accepts a plain object and refuses the two things that pretend to be one", () => {
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord([1, 2])).toBe(false);
  });
});

describe("objectAt", () => {
  it("refuses a non-object and names where it failed", () => {
    expect(() => {
      objectAt(null, "session.source");
    }).toThrow(/session\.source is not an object/u);
  });
});

describe("exactKeys", () => {
  it("accepts the declared keys in any order and refuses an extra or a missing one", () => {
    expect(() => {
      exactKeys({ b: 1, a: 2 }, ["a", "b"], "an entry");
    }).not.toThrow();
    expect(() => {
      exactKeys({ a: 1, b: 2, c: 3 }, ["a", "b"], "an entry");
    }).toThrow(/an entry has keys \[a, b, c\], expected \[a, b\]/u);
    expect(() => {
      exactKeys({ a: 1 }, ["a", "b"], "an entry");
    }).toThrow(/an entry has keys \[a\], expected \[a, b\]/u);
  });

  it("refuses a field the record only inherits, which a count alone would let through", () => {
    const inherited: Record<string, unknown> = { a: 1 };
    Object.setPrototypeOf(inherited, { b: 1 });
    expect(() => {
      exactKeys(inherited, ["a", "b"], "an entry");
    }).toThrow(/an entry has keys \[a\], expected \[a, b\]/u);
  });
});

describe("finite", () => {
  it("refuses the values JSON carries where a number belongs", () => {
    for (const value of [null, "3", Number.NaN, Infinity]) {
      expect(() => {
        finite(value, "source.gain");
      }).toThrow(/source\.gain is not a finite number/u);
    }
    expect(finite(0, "source.gain")).toBe(0);
  });
});

describe("positive", () => {
  it("refuses zero, which the maths would divide by rather than fail on", () => {
    expect(() => {
      positive(0, "rate");
    }).toThrow(/rate is not a positive number/u);
    expect(() => {
      positive(-1, "rate");
    }).toThrow(/rate is not a positive number/u);
    expect(positive(44_100, "rate")).toBe(44_100);
  });
});

describe("within", () => {
  it("accepts both bounds and refuses a number past either, naming the range", () => {
    expect(within(0, 0, 2, "trim.gain")).toBe(0);
    expect(within(2, 0, 2, "trim.gain")).toBe(2);
    expect(() => within(2.5, 0, 2, "trim.gain")).toThrow(/trim\.gain is outside 0…2: 2\.5/u);
    expect(() => within(-1, 0, 2, "trim.gain")).toThrow(/outside/u);
    expect(() => within(Number.NaN, 0, 2, "trim.gain")).toThrow(/not a finite number/u);
  });
});

describe("whole", () => {
  it("refuses a fraction inside the range as well as a count outside it", () => {
    expect(whole(3, 0, 10, "count")).toBe(3);
    expect(() => whole(3.5, 0, 10, "count")).toThrow(/count is not whole: 3\.5/u);
    expect(() => whole(11, 0, 10, "count")).toThrow(/outside/u);
  });
});

describe("flag", () => {
  it("accepts a boolean and refuses the values that are only truthy or falsy", () => {
    expect(flag(true, "bypassed")).toBe(true);
    expect(flag(false, "bypassed")).toBe(false);
    for (const value of [0, 1, "true", null, undefined]) {
      expect(() => flag(value, "bypassed")).toThrow(/bypassed is not a boolean/u);
    }
  });
});

describe("oneOf", () => {
  it("answers the word it was handed and refuses a stranger, naming where", () => {
    const words = ["linear", "log"] as const;
    expect(oneOf("log", words, "curve")).toBe("log");
    expect(() => oneOf("cubic", words, "curve")).toThrow(
      /curve is cubic, expected one of linear, log/u,
    );
    expect(() => oneOf(1, words, "curve")).toThrow(/curve is 1/u);
  });
});

describe("assertDurableText", () => {
  it("refuses an empty string and a non-string", () => {
    expect(() => {
      assertDurableText("", "source.id");
    }).toThrow(/source\.id is not a non-empty string/u);
    expect(() => {
      assertDurableText(7, "source.id");
    }).toThrow(/source\.id is not a non-empty string/u);
  });

  it("accepts text at the bound and refuses one character past it", () => {
    expect(() => {
      assertDurableText("y".repeat(DURABLE_TEXT_MAX), "source.name");
    }).not.toThrow();
    expect(() => {
      assertDurableText("y".repeat(DURABLE_TEXT_MAX + 1), "source.name");
    }).toThrow(`source.name is longer than ${DURABLE_TEXT_MAX} characters`);
  });
});
