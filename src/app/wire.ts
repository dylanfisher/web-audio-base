/**
 * @role The wire guards: the shape checks that turn untyped input into a Command, and the one
 *   declaration of which commands enter history. Pure: they read no store, bus or engine.
 * @instead What a command does once it is trusted → src/app/execute.ts.
 */
import { assertEffectInstanceId } from "@/audio/effects/contract";
import { isEffectId } from "@/audio/effects/registry";
import { isAutomationParam, PARAMS, type AutomationParamId } from "@/audio/params";
import { normalizeAutomationLane } from "@/lib/automation";
import { assertDurableText, finite, flag, isRecord } from "@/lib/guards";
import { assertSourceRef } from "@/lib/source";
import { assertRackId, assertSourceId } from "@/state/store";

import type { Command, DurableEditCommand, GroupedEditCommand } from "./commands";

/**
 * Where a command stands with history. `group` is a durable edit a `history.group` may also hold;
 * `alone` is durable but only on its own, because it is a group under another name or re-roots
 * history; `none` never enters it.
 */
type HistoryClass<T extends Command["t"]> = T extends GroupedEditCommand["t"]
  ? "group"
  : T extends DurableEditCommand["t"]
    ? "alone"
    : "none";

/**
 * Which commands enter history. Adding a command needs an answer here, and the compiler checks
 * each answer against the union itself rather than taking it on trust, which a hand-written chain
 * of `!==` could not do.
 */
const COMMAND_HISTORY = {
  "source.add": "group",
  "source.remove": "group",
  "source.reorder": "group",
  "source.activate": "group",
  "source.load": "group",
  "source.mute": "group",
  "source.rename": "group",
  "param.set": "group",
  "automation.set": "group",
  "automation.span": "group",
  "automation.bounds": "group",
  "effect.add": "group",
  "effect.bypass": "group",
  "effect.remove": "group",
  "effect.reorder": "group",
  "session.import": "alone",
  "source.duplicate": "alone",
  "effect.duplicate": "alone",
  "effect.move": "alone",
  "source.play": "none",
  "source.play.toggle": "none",
  "source.pause": "none",
  "source.stop": "none",
  "source.seek": "none",
  "session.rewind": "none",
  "session.silence": "none",
  "gesture.end": "none",
  "history.group": "none",
  "history.undo": "none",
  "history.redo": "none",
  "session.save": "none",
} as const satisfies { [T in Command["t"]]: HistoryClass<T> };

/** The class of an untyped wire `t`, or `none` for a string that names no command at all. */
function historyClassOf(value: unknown): "group" | "alone" | "none" {
  if (typeof value !== "string" || !Object.hasOwn(COMMAND_HISTORY, value)) return "none";
  // hasOwn narrowed the untyped wire string to this exhaustive registry's keys.
  // oxlint-disable-next-line no-unsafe-type-assertion
  return COMMAND_HISTORY[value as keyof typeof COMMAND_HISTORY];
}

/** Whether this command enters history: the one question a typed command still has to ask. */
export const isDurableEdit = (command: Command): command is DurableEditCommand =>
  historyClassOf(command.t) !== "none";

/**
 * The commands that are a group under another name: each expands into ordinary commands and ends
 * through `history.group`, so the facade runs every one of them behind the same gate.
 */
export const expandsIntoGroup = (command: Command): boolean =>
  command.t === "history.group" ||
  command.t === "source.duplicate" ||
  command.t === "effect.duplicate" ||
  command.t === "effect.move";

/** Whether a group may hold this command, which is also whether its shape is checked here. */
export const isGroupableEdit = (command: Command): command is GroupedEditCommand =>
  historyClassOf(command.t) === "group";

/**
 * Which durable commands take a rack address rather than a source's id, read off the union
 * itself: a command whose `source` admits null is one the master may be named on.
 */
type Addressed = Extract<DurableEditCommand, { source: unknown }>;
type RackAddressed = {
  [T in Addressed["t"]]: null extends Extract<Addressed, { t: T }>["source"] ? T : never;
}[Addressed["t"]];

/**
 * And the list itself, checked against that type both ways: `satisfies` refuses a name that is
 * not rack-addressed, and the total record refuses one that is and was left out.
 */
const RACK_ADDRESSED = {
  "param.set": true,
  "automation.set": true,
  "automation.span": true,
  "automation.bounds": true,
  "effect.add": true,
  "effect.bypass": true,
  "effect.remove": true,
  "effect.reorder": true,
  "effect.duplicate": true,
} as const satisfies Record<RackAddressed, true>;

/** Whether a command may name the master: the one question the door asks of a null address. */
export const isRackAddressed = (t: Command["t"]): boolean => Object.hasOwn(RACK_ADDRESSED, t);

/**
 * The landing index of a reorder. A place in a list is a whole number of slots; how far off the
 * end it may be is the reducer's to clamp, the way a parameter is clamped into its range.
 */
function assertListIndex(value: unknown, what: string): void {
  if (typeof value !== "number" || !Number.isInteger(value))
    throw new TypeError(`${what} index is not an integer: ${String(value)}`);
}

/** A lane command's parameter, which must take a lane, and the instance it may name. */
function assertLaneAddress(
  raw: Record<string, unknown>,
  t: string,
): asserts raw is Record<string, unknown> & { param: AutomationParamId } {
  if (!isAutomationParam(raw.param)) {
    throw new TypeError(`param does not support automation: ${String(raw.param)}`);
  }
  if (raw.instance !== undefined) assertEffectInstanceId(raw.instance, `${t} instance`);
}

/**
 * The one wire validation of a groupable command, for both paths one arrives by: inside a
 * `history.group`, where the whole group is proved before any of it runs, and alone through
 * `execute()`. Declared once, because declared twice it is a command refused in a group and
 * taken alone. A shape check only: whether the session holds the source it names is the
 * reducer's question.
 */
// One flat branch per groupable command: the length tracks how many commands there are, and every
// branch is a shape check with no state.
// oxlint-disable-next-line max-lines-per-function
export function assertGroupedEdit(command: unknown): asserts command is GroupedEditCommand {
  if (!isRecord(command) || typeof command.t !== "string") {
    throw new TypeError("history.group command is not an object with a type");
  }
  if (historyClassOf(command.t) !== "group") {
    throw new TypeError(`history.group contains a non-groupable command: ${command.t}`);
  }
  const raw = command;
  // A rack-addressed command may name the master, which is no source and so no source id.
  if (typeof raw.t === "string" && Object.hasOwn(RACK_ADDRESSED, raw.t)) {
    assertRackId(raw.source, `${raw.t} source`);
  } else {
    assertSourceId(raw.source, `${String(raw.t)} source`);
  }
  switch (raw.t) {
    case "source.add":
    case "source.rename":
      assertDurableText(raw.name, `${raw.t} name`);
      return;
    case "source.load":
      assertSourceRef(raw.ref, "source.load ref");
      return;
    case "source.mute":
      flag(raw.muted, "source.mute muted");
      return;
    case "param.set":
      if (typeof raw.param !== "string" || !Object.hasOwn(PARAMS, raw.param)) {
        throw new TypeError(`unknown param: ${String(raw.param)}`);
      }
      if (raw.instance !== undefined) assertEffectInstanceId(raw.instance, "param.set instance");
      // clamp() downstream is Math.min and Math.max, which pass NaN straight through to the store
      // and the log, where it serializes to null.
      finite(raw.value, "param value");
      return;
    case "automation.set":
      assertLaneAddress(raw, raw.t);
      normalizeAutomationLane(raw.points, PARAMS[raw.param]);
      return;
    case "automation.span":
      assertLaneAddress(raw, raw.t);
      // Clamped downstream the way a value is, but zero and below are not a short lane: a span
      // of nothing is no length to stretch to.
      if (finite(raw.span, "automation span") <= 0) {
        throw new RangeError(`automation span is not positive: ${String(raw.span)}`);
      }
      return;
    case "automation.bounds":
      assertLaneAddress(raw, raw.t);
      // Null is the whole of "unbounded". Anything else is two finite ends; their order and reach
      // are the reducer's to settle, the way a value is clamped there.
      if (raw.bounds !== null) {
        if (!isRecord(raw.bounds))
          throw new TypeError("automation bounds is not an object or null");
        finite(raw.bounds.min, "automation bounds min");
        finite(raw.bounds.max, "automation bounds max");
      }
      return;
    case "effect.add":
      if (!isEffectId(raw.effect)) throw new TypeError(`unknown effect: ${String(raw.effect)}`);
      assertEffectInstanceId(raw.id, "effect.add id");
      return;
    case "effect.remove":
      assertEffectInstanceId(raw.instance, "effect.remove instance");
      return;
    case "effect.bypass":
      assertEffectInstanceId(raw.instance, "effect.bypass instance");
      flag(raw.bypassed, "effect.bypass bypassed");
      return;
    case "effect.reorder":
      assertEffectInstanceId(raw.instance, "effect.reorder instance");
      assertListIndex(raw.index, "effect");
      return;
    // Last case, so no `return`: oxlint's no-useless-return rejects one here.
    case "source.reorder":
      assertListIndex(raw.index, "source");
  }
}

/** A `history.group` payload, proved to be the list of groupable commands it claims to be. */
export function assertGroupedEdits(commands: unknown): asserts commands is GroupedEditCommand[] {
  if (!Array.isArray(commands)) throw new TypeError("history.group commands must be an array");
  for (const command of commands) assertGroupedEdit(command);
}

/**
 * The wire validation of a durable command that stands alone. A shape check only, like
 * `assertGroupedEdit`; an import's handle is the facade's to check, since only it holds the
 * staged archives.
 */
export function assertAloneEdit(command: DurableEditCommand): void {
  const raw: unknown = command;
  if (!isRecord(raw)) throw new TypeError("command is not an object");
  switch (raw.t) {
    case "source.duplicate":
      assertSourceId(raw.to, "source.duplicate to");
      assertListIndex(raw.index, "source.duplicate");
      assertDurableText(raw.name, "source.duplicate name");
      return;
    case "effect.duplicate":
      assertEffectInstanceId(raw.instance, "effect.duplicate instance");
      assertEffectInstanceId(raw.id, "effect.duplicate id");
      return;
    case "effect.move":
      assertRackId(raw.from, "effect.move from");
      assertRackId(raw.to, "effect.move to");
      assertEffectInstanceId(raw.instance, "effect.move instance");
      assertListIndex(raw.index, "effect.move");
  }
}
