/**
 * @role The parameter registry: every source and effect parameter, declared once; defaults,
 *   automation and serialization all derive from it. A declaration lookup is `PARAMS[param]`; a
 *   value lookup is (instance, param), because a rack holds instances of entries (0003).
 * @instead An effect's own parameters → its plugin file in src/audio/effects/.
 */
import type { Effect, EffectInstanceId, ParamDeclaration, ParamSpec } from "./effects/contract";
import {
  EFFECT_PARAMS,
  effectById,
  effectForParam,
  type EffectAutomationParamId,
  type EffectId,
  type EffectParamId,
} from "./effects/registry";

/**
 * A source's own parameters, the half a source rather than an instance holds. A source carries no
 * pitch or rate: what it plays is a blob or a generated tone, read as it is.
 */
const SOURCE_PARAMS = [
  {
    id: "source.gain",
    label: "Gain",
    min: 0,
    max: 1.5,
    default: 1,
    precision: 2,
    automation: "linear",
  },
] as const satisfies readonly ParamDeclaration[];

export type SourceParamId = (typeof SOURCE_PARAMS)[number]["id"];
export type ParamId = SourceParamId | EffectParamId;

const declarations = [
  ...SOURCE_PARAMS,
  ...EFFECT_PARAMS,
] as const satisfies readonly ParamDeclaration<ParamId>[];
const duplicate = declarations.find(
  (candidate, index) => declarations.findIndex(({ id }) => id === candidate.id) !== index,
);
if (duplicate !== undefined) throw new Error(`duplicate param id: ${duplicate.id}`);

/** The one declaration lookup. Anything that asks what a parameter *is* asks here. */
// Object.fromEntries cannot retain the declaration tuple's literal key union.
// oxlint-disable-next-line no-unsafe-type-assertion
export const PARAMS = Object.fromEntries(
  declarations.map(({ id, ...spec }) => [id, spec]),
) as Record<ParamId, ParamSpec>;

/**
 * The same registry as a list, for everything that has to visit every parameter. Derived, so
 * adding a parameter stays one declaration.
 */
// The keys come straight from PARAMS, so the narrowing is total.
// oxlint-disable-next-line no-unsafe-type-assertion
export const PARAM_IDS = Object.keys(PARAMS) as ParamId[];

export const SOURCE_PARAM_IDS = SOURCE_PARAMS.map(({ id }) => id);

/**
 * Composed from both halves rather than from `declarations`: the effect list flattens to a
 * `ParamDeclaration<EffectParamId>[]`, which keeps the ids and drops each entry's own literals,
 * so the effect half of the union comes from the plugin tuple itself.
 */
export type SourceAutomationParamId = Extract<
  (typeof SOURCE_PARAMS)[number],
  { automation: "linear" }
>["id"];
export type AutomationParamId = SourceAutomationParamId | EffectAutomationParamId;

export const AUTOMATION_PARAM_IDS = PARAM_IDS.filter(
  (id): id is AutomationParamId => PARAMS[id].automation === "linear",
);
// A lane is named by its label alone, so two lanes with one label are two lanes nobody can tell
// apart. The rule spans the source's declarations and every plugin's, so it is asked once, here,
// where both halves are visible.
const laneLabels = AUTOMATION_PARAM_IDS.map((id) => PARAMS[id].label);
const sharedLabel = laneLabels.find((label, index) => laneLabels.indexOf(label) !== index);
if (sharedLabel !== undefined) {
  throw new Error(`two automatable params share a label: ${sharedLabel}`);
}
const automationParamIds = new Set<string>(AUTOMATION_PARAM_IDS);
export function isAutomationParam(param: unknown): param is AutomationParamId {
  return typeof param === "string" && automationParamIds.has(param);
}

const sourceParamIds = new Set<ParamId>(SOURCE_PARAM_IDS);
export function isSourceParam(param: ParamId): param is SourceParamId {
  return sourceParamIds.has(param);
}

/** The effect that declares this parameter, or null when the source itself owns it. */
export function paramOwner(param: ParamId): EffectId | null {
  return isSourceParam(param) ? null : effectForParam(param);
}

/**
 * The values one effect instance holds: exactly the parameters its own plugin declared, which is
 * a subset of the union no type can name for a rack of different entries. The stored-shape
 * validator proves it exact, and `paramIn` is the one place a missing key becomes a throw.
 */
export type EffectParamValues = Partial<Record<EffectParamId, number>>;

/** One entry of an instance's values, or a loud throw. The checked half of a value lookup. */
export function paramIn(values: EffectParamValues, param: EffectParamId): number {
  const found = values[param];
  if (found === undefined) throw new TypeError(`instance holds no param: ${param}`);
  return found;
}

/** The parameters one effect declares: the ids one of its instances holds a value for. */
export function effectParamIds(effect: EffectId): EffectParamId[] {
  return effectById(effect).params.map(({ id }) => id);
}

/** The automatable parameters one effect declares: the lanes one of its instances may hold. */
export function effectAutomationParamIds(effect: EffectId): EffectAutomationParamId[] {
  return AUTOMATION_PARAM_IDS.filter(
    (id): id is EffectAutomationParamId => paramOwner(id) === effect,
  );
}

/** Every parameter one effect declares, at its default: what a fresh instance starts from. */
export function effectParamDefaults(effect: EffectId): EffectParamValues {
  return Object.fromEntries(effectById(effect).params.map((param) => [param.id, param.default]));
}

/**
 * How many seconds one instance, at its values, goes on sounding like what it was fed: its plugin's
 * own `settle` (0002), asked through the base `Effect`, whose values are any of the registry's,
 * because a record for one plugin satisfies no other.
 */
export function effectSettleSecs(effect: EffectId, values: EffectParamValues): number {
  const plugin: Effect = effectById(effect);
  return plugin.settle(
    Object.fromEntries(effectParamIds(effect).map((id) => [id, paramIn(values, id)])),
  );
}

/** Every source parameter at its default: what a fresh source starts from, derived not restated. */
// The keys are SOURCE_PARAM_IDS, so the record is total.
// oxlint-disable-next-line no-unsafe-type-assertion
export const SOURCE_PARAM_DEFAULTS = Object.fromEntries(
  SOURCE_PARAM_IDS.map((id) => [id, PARAMS[id].default]),
) as Record<SourceParamId, number>;

/**
 * A rack, as far as a parameter question is concerned: which instances are held, and what each
 * one is an instance of. Structural on purpose: `src/audio` may not import the durable shape
 * that satisfies it.
 */
export type RackEntries = readonly { id: EffectInstanceId; effect: EffectId }[];

/**
 * Whether a source holding `rack` can reach this value at all: the source owns the parameter and
 * no instance was named, or the named instance is held and its plugin declares the parameter. The
 * one statement of the rule, asked before a value is written or a lane scheduled.
 */
export function paramReachable(
  rack: RackEntries,
  instance: EffectInstanceId | null,
  param: ParamId,
): boolean {
  const owner = paramOwner(param);
  if (instance === null) return owner === null;
  return rack.some((entry) => entry.id === instance && entry.effect === owner);
}

/**
 * One key for one value lookup, so a map of lanes or targets is keyed by the pair rather than by
 * the parameter alone: two trims on one rack are two keys. JSON rather than a separator
 * character, because an instance id is an opaque caller-supplied string and no character in it is
 * reserved.
 */
export function paramKey(instance: EffectInstanceId | null, param: ParamId): string {
  return JSON.stringify([instance, param]);
}
