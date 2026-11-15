/**
 * @role The envelope queue: the one queue that drains commands against the clock, live and
 *   offline alike. Scheduling lives here and nowhere inside a command.
 * @instead What a command does when it runs → the `run` its owner hands in.
 */
import { finite } from "@/lib/guards";

import type { Clock } from "./clock";
import type { Command, Envelope } from "./commands";

type Pending = { at: number; dueAt: number; order: number; cmd: Command; ticket: unknown };

export class CommandQueue {
  #clock: Clock;
  /**
   * `dueAt` is when the envelope could first have run: its `at`, or the moment it was enqueued if
   * that had already passed. An `at` that was history at enqueue is a place in the order, not a
   * deadline anyone missed. `ticket` is whatever the enqueue passed, handed back untouched so the
   * caller can tell its own envelope's run from an older one draining inside it.
   */
  #run: (cmd: Command, dueAt: number, ticket: unknown) => void;
  #pending: Pending[] = [];
  #order = 0;
  #draining = false;

  constructor(clock: Clock, run: (cmd: Command, dueAt: number, ticket: unknown) => void) {
    this.#clock = clock;
    this.#run = run;
  }

  /**
   * An envelope with no `at` means now. Sent from outside a command it runs before enqueue
   * returns; sent from inside one it joins the drain in progress and runs once everything already
   * due has.
   */
  enqueue(envelope: Envelope, ticket?: unknown): void {
    // `at` arrived as JSON: a NaN or a string compares false against the clock both ways and
    // would sit in the queue forever, a silent drop. Refuse it at the door.
    if (envelope.at !== undefined) finite(envelope.at, "envelope.at");
    const now = this.#clock.now();
    this.#pending.push({
      at: envelope.at ?? now,
      dueAt: Math.max(envelope.at ?? now, now),
      order: this.#order++,
      cmd: envelope.cmd,
      ticket,
    });
    this.pump();
  }

  /** Envelopes still waiting for their moment. */
  depth(): number {
    return this.#pending.length;
  }

  /** Deliver everything due by the clock's now, in `at` order and enqueue order within a tie. */
  pump(): void {
    // A command that enqueues during the run loop re-enters here and waits its turn behind
    // envelopes already due; the outer loop picks it up in order.
    if (this.#draining) return;
    this.#draining = true;
    try {
      for (;;) {
        const now = this.#clock.now();
        let next: Pending | undefined;
        for (const p of this.#pending) {
          if (p.at > now) continue;
          if (next === undefined || p.at < next.at || (p.at === next.at && p.order < next.order)) {
            next = p;
          }
        }
        if (next === undefined) return;
        // Removed before it runs, one at a time: a command that throws costs itself, never the
        // envelopes queued behind it, which run on the next pump.
        this.#pending.splice(this.#pending.indexOf(next), 1);
        this.#run(next.cmd, next.dueAt, next.ticket);
      }
    } finally {
      this.#draining = false;
    }
  }
}
