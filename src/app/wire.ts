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

import type { Command, DurableEditCommand } from "./commands";

/** Where a command stands with history: `durable` enters it, `none` never does. */
type HistoryClass<T extends Command["t"]> = T extends DurableEditCommand["t"] ? "durable" : "none";

/**
 * Which commands enter history. Adding a command needs an answer here, and the compiler checks
 * each answer against the union itself rather than taking it on trust, which a hand-written chain
 * of `!==` could not do.
 */
const COMMAND_HISTORY = {
  "source.add": "durable",
  "source.remove": "durable",
  "source.reorder": "durable",
  "source.activate": "durable",
  "source.load": "durable",
  "source.mute": "durable",
  "source.rename": "durable",
  "param.set": "durable",
  "automation.set": "durable",
  "automation.span": "durable",
  "automation.bounds": "durable",
  "effect.add": "durable",
  "effect.bypass": "durable",
  "effect.remove": "durable",
  "effect.reorder": "durable",
  "source.play": "none",
  "source.play.toggle": "none",
  "source.pause": "none",
  "source.stop": "none",
  "source.seek": "none",
  "session.rewind": "none",
  "session.silence": "none",
  "gesture.end": "none",
} as const satisfies { [T in Command["t"]]: HistoryClass<T> };

/** The class of an untyped wire `t`, or `none` for a string that names no command at all. */
function historyClassOf(value: unknown): "durable" | "none" {
  if (typeof value !== "string" || !Object.hasOwn(COMMAND_HISTORY, value)) return "none";
  // hasOwn narrowed the untyped wire string to this exhaustive registry's keys.
  // oxlint-disable-next-line no-unsafe-type-assertion
  return COMMAND_HISTORY[value as keyof typeof COMMAND_HISTORY];
}

/** Whether this command enters history: the one question a typed command still has to ask. */
export const isDurableEdit = (command: Command): command is DurableEditCommand =>
  historyClassOf(command.t) === "durable";

/**
 * Which durable commands take a rack address rather than a source's id, read off the union
 * itself: a command whose `source` admits null is one the master may be named on.
 */
type RackAddressed = {
  [T in DurableEditCommand["t"]]: null extends Extract<DurableEditCommand, { t: T }>["source"]
    ? T
    : never;
}[DurableEditCommand["t"]];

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
 * The one wire validation of a durable command, declared once so every path one arrives by is
 * held to the same shape. A shape check only: whether the session holds the source it names is
 * the reducer's question.
 */
// One flat branch per durable command: the length tracks how many commands there are, and every
// branch is a shape check with no state.
// oxlint-disable-next-line max-lines-per-function
export function assertDurableEdit(command: unknown): asserts command is DurableEditCommand {
  if (!isRecord(command) || historyClassOf(command.t) !== "durable") {
    throw new TypeError(
      `not a durable command: ${String(isRecord(command) ? command.t : command)}`,
    );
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
