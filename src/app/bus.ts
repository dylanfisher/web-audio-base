/**
 * @role The event bus: stamps every event with seq, at and wall in the one place seq is assigned,
 *   forwards it to every subscriber, and keeps a fixed ring that drops its oldest visibly (0007).
 * @instead The events themselves → src/app/events.ts.
 */
import type { Clock } from "./clock";
import type { Event, EventBody } from "./events";

/** How many events the ring holds. A seq gap at its head is a drop made visible. */
export const RING_CAPACITY = 4096;

export class EventBus {
  #clock: Clock;
  #seq = 0;
  // seq doubles as the write index, so the slot a seq lands in never moves.
  #ring = Array.from<Event | undefined>({ length: RING_CAPACITY });
  #listeners = new Set<(event: Event) => void>();
  #reportingBroken = false;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /**
   * Stamp and publish. `at` defaults to the clock, which is right for anything the main thread
   * causes. A fact from the audio thread carries its own: the worklet knows when a source
   * started, and the port hop before this call is latency in the reporting, not in the event.
   */
  emit(body: EventBody, at: number = this.#clock.now()): Event {
    // Body first, stamps last: a body that grew a field named seq, at or wall must lose to the
    // stamp, or a forged seq would write the wrong ring slot.
    const event: Event = { ...body, seq: this.#seq++, at, wall: performance.now() };
    this.#ring[event.seq % RING_CAPACITY] = event;
    const broken: unknown[] = [];
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch (error) {
        broken.push(error);
      }
    }
    // A broken subscriber must not cost the others their event, nor unwind a send that already
    // happened, so it is reported as a fact on the log. The guard stops a listener that also
    // throws on that error from recursing; that second failure is the one thing the bus drops.
    if (broken.length > 0 && !this.#reportingBroken) {
      this.#reportingBroken = true;
      try {
        this.emit({ t: "error", detail: `subscriber threw: ${broken.map(String).join("; ")}` });
      } finally {
        this.#reportingBroken = false;
      }
    }
    return event;
  }

  /** Every event, as it is emitted, in order. A slow consumer queues; it never causes a drop. */
  on(listener: (event: Event) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** How many events have ever been stamped: the next one's seq. */
  emitted(): number {
    return this.#seq;
  }

  /**
   * How many events the ring no longer holds: what `ring()[0].seq` says, without building the
   * array, so a counter can read it every frame.
   */
  dropped(): number {
    return Math.max(0, this.#seq - RING_CAPACITY);
  }

  /** The ring's survivors, oldest first. `ring()[0].seq > 0` means events fell off. */
  ring(): Event[] {
    const events: Event[] = [];
    for (let seq = Math.max(0, this.#seq - RING_CAPACITY); seq < this.#seq; seq++) {
      const event = this.#ring[seq % RING_CAPACITY];
      if (event === undefined) throw new Error(`ring slot for seq ${seq} is empty: a bus bug`);
      events.push(event);
    }
    return events;
  }
}
