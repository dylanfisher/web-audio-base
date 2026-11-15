/**
 * @role The validated effect registry and O(1) lookups for plugins and parameter ownership.
 * @instead An effect's graph or declarations → its own file in this directory.
 */
import type { Effect, ParamDeclaration } from "./contract";
import { trimEffect } from "./trim";

/** Every effect a rack may hold. A new effect is one file in this directory and one entry here (0002). */
export const EFFECTS = [trimEffect] as const;

export type EffectId = (typeof EFFECTS)[number]["id"];
type ParamsOf<T> = T extends Effect<string, infer Params> ? Params[number]["id"] : never;
export type EffectParamId = ParamsOf<(typeof EFFECTS)[number]>;
/** The effect parameters whose declaration opted into automation, as a type. */
type AutomationParamsOf<T> =
  T extends Effect<string, infer Params>
    ? Extract<Params[number], { automation: "linear" }>["id"]
    : never;
export type EffectAutomationParamId = AutomationParamsOf<(typeof EFFECTS)[number]>;

/**
 * The rules that hold across entries, or that a plugin written by hand could break past its
 * types, each throwing with the id it read. Run once at load over `EFFECTS`, so a bad entry fails
 * the first test that imports the registry rather than the first render that reaches it.
 */
export function validateEffects(effects: readonly Effect[]): void {
  const effectIds = new Set<string>();
  const paramIds = new Set<string>();
  for (const effect of effects) {
    if (effectIds.has(effect.id)) throw new Error(`duplicate effect id: ${effect.id}`);
    effectIds.add(effect.id);
    // Every entry says how long it remembers, and the type alone does not hold this: a plugin
    // whose `settle` answers something that is not a number would quietly shorten an export's
    // warm-up to nothing. Asked at the entry's own defaults.
    const defaults = Object.fromEntries(effect.params.map((each) => [each.id, each.default]));
    const settle = effect.settle(defaults);
    if (typeof settle !== "number" || Number.isNaN(settle) || settle < 0) {
      throw new Error(`effect declares no usable settle: ${effect.id}`);
    }
    for (const param of effect.params) {
      if (paramIds.has(param.id)) throw new Error(`duplicate effect param id: ${param.id}`);
      // A lane asks for a value per point, which is the rate a `rebuild` exists to refuse, and no
      // gesture ends between two points. Declaring both is declaring a contradiction.
      if (param.rebuild === true && param.automation !== undefined) {
        throw new Error(`a rebuild param cannot take a lane: ${param.id}`);
      }
      paramIds.add(param.id);
    }
  }
}

validateEffects(EFFECTS);

const effectsById = new Map<EffectId, (typeof EFFECTS)[number]>(
  EFFECTS.map((effect) => [effect.id, effect]),
);
const owners = new Map<EffectParamId, EffectId>();
for (const effect of EFFECTS) {
  for (const param of effect.params) owners.set(param.id, effect.id);
}

export const EFFECT_IDS = EFFECTS.map((effect) => effect.id);
const effectIds = new Set<string>(EFFECT_IDS);

export function isEffectId(value: unknown): value is EffectId {
  return typeof value === "string" && effectIds.has(value);
}

// The declaration ids came directly from the literal plugin tuple; this keeps the flattened
// runtime list and its derived union paired without restating either.
// oxlint-disable-next-line no-unsafe-type-assertion
export const EFFECT_PARAMS = EFFECTS.flatMap(
  (effect) => effect.params as readonly ParamDeclaration[],
) as readonly ParamDeclaration<EffectParamId>[];

export function effectById(id: EffectId): (typeof EFFECTS)[number] {
  const effect = effectsById.get(id);
  if (effect === undefined) throw new Error(`unknown effect: ${id}`);
  return effect;
}

export function effectForParam(param: EffectParamId): EffectId {
  const effect = owners.get(param);
  if (effect === undefined) throw new Error(`no effect owns param: ${param}`);
  return effect;
}
