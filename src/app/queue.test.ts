import { describe, expect, it } from "vitest";

import { manualClock } from "./clock";
import type { Command, Envelope } from "./commands";
import { CommandQueue } from "./queue";

// The one command the skeleton union holds. Each envelope is told apart by its `at` and by the
// order its run saw it in, which is everything the queue decides.
const END: Command = { t: "gesture.end" };

/** A queue whose run records the ticket each envelope was enqueued with. */
function recording(start = 0) {
  const clock = manualClock(start);
  const ran: unknown[] = [];
  const queue = new CommandQueue(clock, (_cmd, _dueAt, ticket) => {
    ran.push(ticket);
  });
  return { clock, queue, ran };
}

describe("scheduling", () => {
  it("runs an envelope with no `at` before enqueue returns", () => {
    const { queue, ran } = recording();
    queue.enqueue({ cmd: END }, "now");
    expect(ran).toEqual(["now"]);
  });

  it("fires a stamped envelope at its `at` against the test clock, and not before", () => {
    const { clock, queue, ran } = recording();
    queue.enqueue({ at: 2, cmd: END }, "two");
    expect(ran).toEqual([]);
    expect(queue.depth()).toBe(1);

    clock.set(1.999);
    queue.pump();
    expect(ran).toEqual([]);

    clock.set(2);
    queue.pump();
    expect(ran).toEqual(["two"]);
    expect(queue.depth()).toBe(0);

    queue.pump();
    expect(ran).toHaveLength(1);
  });

  it("hands the run the moment the envelope could first have run, not an `at` already past", () => {
    const clock = manualClock(5);
    const dueAts: number[] = [];
    const queue = new CommandQueue(clock, (_cmd, dueAt) => {
      dueAts.push(dueAt);
    });

    queue.enqueue({ at: 0, cmd: END });
    queue.enqueue({ at: 7, cmd: END });
    clock.set(8);
    queue.pump();
    expect(dueAts).toEqual([5, 7]);
  });
});

describe("guard rails", () => {
  it("refuses a non-finite `at` at the door instead of dropping the envelope silently", () => {
    const { queue } = recording();
    expect(() => {
      queue.enqueue({ at: Number.NaN, cmd: END });
    }).toThrow(/not a finite number/u);
    expect(() => {
      // What the wire can hand over: a string where a number belongs.
      // oxlint-disable-next-line no-unsafe-type-assertion -- untyped JSON is the point
      queue.enqueue(JSON.parse('{"at":"2","cmd":{"t":"gesture.end"}}') as Envelope);
    }).toThrow(/not a finite number/u);
    expect(queue.depth()).toBe(0);
  });

  it("a command that throws costs itself, not the envelopes queued behind it", () => {
    const clock = manualClock(0);
    const ran: unknown[] = [];
    const queue = new CommandQueue(clock, (_cmd, _dueAt, ticket) => {
      if (ticket === "bad") throw new Error("bad command");
      ran.push(ticket);
    });

    queue.enqueue({ at: 1, cmd: END }, "bad");
    queue.enqueue({ at: 1, cmd: END }, "good");

    clock.set(1);
    expect(() => {
      queue.pump();
    }).toThrow(/bad command/u);
    expect(ran).toEqual([]);

    queue.pump();
    expect(ran).toEqual(["good"]);
  });
});

describe("ordering", () => {
  it("an enqueue from inside the run loop waits its turn behind envelopes already due", () => {
    const clock = manualClock(0);
    const ran: unknown[] = [];
    const queue = new CommandQueue(clock, (_cmd, _dueAt, ticket) => {
      ran.push(ticket);
      // The first command's follow-up: immediate, but another envelope is already due.
      if (ticket === 1) queue.enqueue({ cmd: END }, 3);
    });

    queue.enqueue({ at: 1, cmd: END }, 1);
    queue.enqueue({ at: 2, cmd: END }, 2);
    clock.set(5);
    queue.pump();

    expect(ran).toEqual([1, 2, 3]);
  });

  it("delivers due envelopes in `at` order, enqueue order within a tie", () => {
    const { clock, queue, ran } = recording();
    queue.enqueue({ at: 3, cmd: END }, 3);
    queue.enqueue({ at: 1, cmd: END }, 1);
    queue.enqueue({ at: 1, cmd: END }, 2);

    clock.set(5);
    queue.pump();
    expect(ran).toEqual([1, 2, 3]);
  });
});
