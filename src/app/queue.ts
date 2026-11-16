/**
 * @role The envelope queue: the one queue that drains commands against the clock, live and
 *   offline alike. Scheduling lives here and nowhere inside a command.
 * @instead What a command does when it runs → the `run` its owner hands in.
 */
import { finite } from "@/lib/guards";

import type { Clock } from "./clock";
import type { Command, Envelope } from "./commands";

type Pending = { at: number; dueAt: number; order: number; cmd: Command; ticket: unknown };

/** Starts calling `tick` on its own cadence, and answers the call that stops it. */
export type Ticker = (tick: () => void) => () => void;

/**
 * How often the live queue is pumped while an envelope waits, in milliseconds. Well inside the
 * transport's lookahead: this decides when a command is delivered, never when a sound starts.
 */
export const PUMP_MS = 10;

/** A ticker on the wall clock's interval: the live host's. */
export const intervalTicker =
  (ms: number): Ticker =>
  (tick) => {
    const id = setInterval(tick, ms);
    return () => {
      clearInterval(id);
    };
  };

export class CommandQueue {
  #clock: Clock;
  /**
   * What pumps this queue while anything waits, or null when its host pumps by hand, as a render
   * does from each suspend. It runs only while an envelope is pending, so an idle instrument does
   * no work at all.
   */
  #ticker: Ticker | null;
  #stopTicking: (() => void) | null = null;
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

  constructor(
    clock: Clock,
    run: (cmd: Command, dueAt: number, ticket: unknown) => void,
    ticker: Ticker | null = null,
  ) {
    this.#clock = clock;
    this.#run = run;
    this.#ticker = ticker;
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
      this.#tickWhilePending();
    }
  }

  /**
   * Start the ticker when something is left waiting and stop it once nothing is. Asked at the end
   * of the outermost drain, which every enqueue ends in, so an envelope enqueued from inside a
   * command is counted too. A pending envelope is pumped on every tick from the moment it is
   * queued, so it is delivered no later than an always-running ticker would deliver it.
   */
  #tickWhilePending(): void {
    if (this.#ticker === null) return;
    const waiting = this.#pending.length > 0;
    if (waiting && this.#stopTicking === null) {
      this.#stopTicking = this.#ticker(() => {
        this.pump();
      });
    } else if (!waiting && this.#stopTicking !== null) {
      this.#stopTicking();
      this.#stopTicking = null;
    }
  }
}
