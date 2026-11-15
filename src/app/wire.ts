/**
 * @role The wire guards: the shape checks that turn untyped input into a Command, and the one
 *   declaration of which commands enter history. Pure: they read no store, bus or engine.
 */
import type { Command, DurableEditCommand } from "./commands";

/** Where a command stands with history: `durable` enters it, `none` never does. */
type HistoryClass<T extends Command["t"]> = T extends DurableEditCommand["t"] ? "durable" : "none";

/**
 * Which commands enter history. Adding a command needs an answer here, and the compiler checks
 * each answer against the union itself rather than taking it on trust, which a hand-written chain
 * of `!==` could not do.
 */
const COMMAND_HISTORY = {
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
