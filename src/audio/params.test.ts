import { describe, expect, it } from "vitest";

import { EFFECTS } from "./effects/registry";
import {
  AUTOMATION_PARAM_IDS,
  effectAutomationParamIds,
  effectParamDefaults,
  effectParamIds,
  isAutomationParam,
  isSourceParam,
  PARAM_IDS,
  paramIn,
  paramKey,
  paramOwner,
  paramReachable,
  PARAMS,
  SOURCE_PARAM_DEFAULTS,
  SOURCE_PARAM_IDS,
} from "./params";

describe("parameter registry", () => {
  it("composes source and effect declarations into the sole lookup", () => {
    const effectIds = EFFECTS.flatMap((effect) => effect.params.map((param) => param.id));
    expect(SOURCE_PARAM_IDS).toEqual(["source.gain"]);
    expect(PARAM_IDS).toEqual([...SOURCE_PARAM_IDS, ...effectIds]);
    expect(PARAMS["source.gain"]).toMatchObject({
      min: 0,
      max: 1.5,
      default: 1,
      automation: "linear",
    });
    expect(PARAMS["trim.gain"]).toMatchObject({ min: 0, max: 2, default: 1 });
  });

  it("derives a source's defaults and an instance's from that same lookup", () => {
    expect(SOURCE_PARAM_DEFAULTS).toEqual({ "source.gain": 1 });
    // An instance starts from its own plugin's declarations and holds nothing else.
    expect(effectParamDefaults("trim")).toEqual({ "trim.gain": 1 });
    expect(effectParamIds("trim")).toEqual(["trim.gain"]);
  });

  it("derives every automation target from the registry, source and effect alike", () => {
    expect(AUTOMATION_PARAM_IDS).toEqual(["source.gain", "trim.gain"]);
    expect(effectAutomationParamIds("trim")).toEqual(["trim.gain"]);
    expect(isAutomationParam("trim.gain")).toBe(true);
    expect(isAutomationParam("trim.nothing")).toBe(false);
    expect(isAutomationParam(3)).toBe(false);
  });

  it("names every lane distinctly, so no two are one word", () => {
    // The registry throws at load on a shared label, so this import alone is the check; the
    // count says the rule is still being asked.
    const labels = AUTOMATION_PARAM_IDS.map((id) => PARAMS[id].label);
    expect(new Set(labels).size).toBe(AUTOMATION_PARAM_IDS.length);
  });
});

describe("parameter lookups", () => {
  it("reads one value out of an instance's own, and throws for one it does not hold", () => {
    expect(paramIn({ "trim.gain": 0.5 }, "trim.gain")).toBe(0.5);
    expect(() => paramIn({}, "trim.gain")).toThrow(/instance holds no param: trim.gain/u);
  });

  it("reaches a value only through the instance that holds it", () => {
    const rack = [
      { id: "one", effect: "trim" },
      { id: "two", effect: "trim" },
    ] as const;
    expect(isSourceParam("source.gain")).toBe(true);
    expect(isSourceParam("trim.gain")).toBe(false);
    expect(paramOwner("source.gain")).toBeNull();
    expect(paramOwner("trim.gain")).toBe("trim");
    expect(paramReachable([], null, "source.gain")).toBe(true);
    // A source parameter belongs to no instance, and an effect's belongs to no source.
    expect(paramReachable(rack, "one", "source.gain")).toBe(false);
    expect(paramReachable(rack, null, "trim.gain")).toBe(false);
    expect(paramReachable(rack, "two", "trim.gain")).toBe(true);
    expect(paramReachable(rack, "missing", "trim.gain")).toBe(false);
  });

  it("keys a value by the pair, so two trims on one rack are two keys", () => {
    expect(paramKey("trim-1", "trim.gain")).not.toBe(paramKey("trim-2", "trim.gain"));
    expect(paramKey("trim-1", "trim.gain")).toBe(paramKey("trim-1", "trim.gain"));
    expect(paramKey(null, "source.gain")).not.toBe(paramKey("trim-1", "source.gain"));
  });

  it("reserves no character in an instance id, because the id is opaque", () => {
    // JSON rather than a separator: no character of a caller-supplied id can be spent on the
    // join, or a source's own value and an instance whose id spells the empty half of it would
    // address one key.
    expect(paramKey(null, "trim.gain")).not.toBe(paramKey("", "trim.gain"));
    expect(paramKey("a", "trim.gain")).not.toBe(paramKey('a","trim.gain"],["x', "trim.gain"));
  });
});
