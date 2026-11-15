/**
 * @role The wire guards: the shape checks that turn untyped input into a Command, and the one
 *   declaration of which commands enter history. Pure: they read no store, bus or engine.
 * @instead What a command does once it is trusted → src/app/execute.ts.
 */
import { assertDurableText, flag, isRecord } from "@/lib/guards";
import { assertSourceRef } from "@/lib/source";
import { assertSourceId } from "@/state/store";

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
  "source.play": "none",
  "source.play.toggle": "none",
  "source.pause": "none",
  "source.stop": "none",
  "source.seek": "none",
  "session.rewind": "none",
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
 * The landing index of a reorder. A place in a list is a whole number of slots; how far off the
 * end it may be is the reducer's to clamp, the way a parameter is clamped into its range.
 */
function assertListIndex(value: unknown, what: string): void {
  if (typeof value !== "number" || !Number.isInteger(value))
    throw new TypeError(`${what} index is not an integer: ${String(value)}`);
}

/**
 * The one wire validation of a durable command, declared once so every path one arrives by is
 * held to the same shape. A shape check only: whether the session holds the source it names is
 * the reducer's question.
 */
export function assertDurableEdit(command: unknown): asserts command is DurableEditCommand {
  if (!isRecord(command) || historyClassOf(command.t) !== "durable") {
    throw new TypeError(
      `not a durable command: ${String(isRecord(command) ? command.t : command)}`,
    );
  }
  const raw = command;
  assertSourceId(raw.source, `${String(raw.t)} source`);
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
    // Last case, so no `return`: oxlint's no-useless-return rejects one here.
    case "source.reorder":
      assertListIndex(raw.index, "source");
  }
}
