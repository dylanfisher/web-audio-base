import { describe, expect, it } from "vitest";

import { SETTLE_FLOOR_SECS } from "@/lib/settle";
import { defineEffect, type Effect } from "./contract";
import {
  EFFECT_IDS,
  EFFECT_PARAMS,
  effectById,
  effectForParam,
  EFFECTS,
  isEffectId,
  validateEffects,
} from "./registry";
import { trimEffect } from "./trim";

const unbuilt = (id: string, param: string): Effect => ({
  id,
  label: id,
  settle: () => SETTLE_FLOOR_SECS,
  params: [
    { id: param, label: param, min: 0, max: 1, default: 0, precision: 2, automation: "linear" },
  ],
  build: () => {
    throw new Error("not built by registry validation");
  },
});

describe("effect registry", () => {
  it("holds the trim, and its own list passes its own rules", () => {
    expect(EFFECTS).toEqual([trimEffect]);
    expect(() => {
      validateEffects(EFFECTS);
    }).not.toThrow();
  });

  it("rejects duplicate effect ids", () => {
    expect(() => {
      validateEffects([unbuilt("same", "one"), unbuilt("same", "two")]);
    }).toThrow(/duplicate effect id: same/u);
  });

  it("rejects duplicate parameter ids across effects", () => {
    expect(() => {
      validateEffects([unbuilt("one", "shared"), unbuilt("two", "shared")]);
    }).toThrow(/duplicate effect param id: shared/u);
  });

  it("rejects an entry whose settle is not a usable number of seconds", () => {
    for (const settle of [Number.NaN, -1]) {
      expect(() => {
        validateEffects([{ ...unbuilt("one", "one.x"), settle: () => settle }]);
      }).toThrow(/no usable settle: one/u);
    }
    expect(() => {
      validateEffects([{ ...unbuilt("one", "one.x"), settle: () => Number.POSITIVE_INFINITY }]);
    }).not.toThrow();
  });

  it("rejects a parameter that declares both a rebuild and a lane", () => {
    const one = unbuilt("one", "one.both");
    const param = { ...one.params[0]!, rebuild: true, automation: "linear" } as const;
    expect(() => {
      validateEffects([{ ...one, params: [param] }]);
    }).toThrow(/cannot take a lane/u);
  });
});

describe("defineEffect", () => {
  it("refuses a parameter whose choices disagree with its own steps", () => {
    const one = unbuilt("one", "one.pick");
    const { automation: _laned, ...amount } = one.params[0]!;
    const picked = { ...amount, max: 2, step: 1, choices: ["A", "B", "C"] } as const;
    expect(() => defineEffect({ ...one, params: [picked] })).not.toThrow();
    expect(() => defineEffect({ ...one, params: [{ ...picked, choices: ["A", "B"] }] })).toThrow(
      /name every one of its steps/u,
    );
    expect(() =>
      defineEffect({ ...one, params: [{ ...picked, choices: ["A", "B", "C", "D"] }] }),
    ).toThrow(/name every one of its steps/u);
    expect(() => defineEffect({ ...one, params: [{ ...picked, step: 0.75 }] })).toThrow(
      /whole number of steps/u,
    );
    const { step: _dropped, ...unstepped } = picked;
    expect(() => defineEffect({ ...one, params: [unstepped] })).toThrow(/must be stepped/u);
    expect(() => defineEffect({ ...one, params: [{ ...picked, automation: "linear" }] })).toThrow(
      /cannot take a lane/u,
    );
  });
});

describe("registry lookups", () => {
  it("indexes entries and parameter ownership off the one list", () => {
    expect(EFFECT_IDS).toEqual(["trim"]);
    expect(EFFECT_PARAMS.map(({ id }) => id)).toEqual(["trim.gain"]);
    expect(effectById("trim")).toBe(trimEffect);
    expect(effectForParam("trim.gain")).toBe("trim");
    expect(isEffectId("trim")).toBe(true);
    expect(isEffectId("delay")).toBe(false);
    expect(isEffectId(7)).toBe(false);
  });
});
