// @role A source's ear on the audio thread: it reports when a plan actually started and when its
//   buffer ran out. The one source of those two facts; the main thread never infers them from a
//   timer as well (0006).
//
// Plain JavaScript, not TypeScript, on purpose: a worklet is its own module graph with no bundler
// preamble, loaded by URL rather than imported (see ../worklet.ts). A .ts file would be copied to
// the output untransformed and reach the browser as a syntax error.
//
// It produces no audio. Its output is silence and its connection exists only so the audio thread
// keeps pulling it: the timing it reports is `currentTime`, read on the thread that owns it, which
// is the whole reason this is a worklet and not a setInterval.

/**
 * A plan is `{ id, startTime, offset, endsAt }`, posted when a source starts and `null` when it
 * halts (`SourcePlan`, ../sourceReporter.ts). `offset` is where in the buffer it starts, and
 * `endsAt` the instant on this clock the buffer runs out.
 *
 * `id` names the plan: this thread's clock runs ahead of the main thread's, so a report can be in
 * flight when the plan it describes is halted over there. Every message echoes the id, and the
 * main thread drops echoes of a plan it no longer holds (../source.ts).
 */
class SourceReporter extends AudioWorkletProcessor {
  constructor() {
    super();
    this.plan = null;
    this.started = false;
    this.disposed = false;
    this.port.addEventListener("message", (event) => {
      if (event.data?.t === "dispose") {
        // The voice is gone. A processor that keeps returning true keeps its node alive for the
        // life of the context, whoever still references it, so this one stops.
        this.disposed = true;
        this.plan = null;
        return;
      }
      if (event.data?.t === "sync") {
        // Messages on each side of one port are ordered. Receiving this echo means every plan
        // before it reached the processor, and every report before it reached the main thread:
        // the barrier an offline render drains the reports with.
        this.port.postMessage({ t: "synced", token: event.data.token });
        return;
      }
      this.plan = event.data;
      this.started = false;
    });
    // addEventListener on a port does not imply start(); assigning onmessage would have.
    this.port.start();
  }

  process() {
    if (this.disposed) return false;
    const plan = this.plan;
    if (plan === null) return true;
    // `currentTime` is the start of this block, so a fact is noticed within one render quantum of
    // it, but the time reported is the plan's own, never the block's: the event carries when it
    // happened, not when it was noticed.
    if (!this.started && currentTime >= plan.startTime) {
      this.started = true;
      this.port.postMessage({ t: "started", id: plan.id, at: plan.startTime, offset: plan.offset });
    }
    if (this.started && currentTime >= plan.endsAt) {
      this.port.postMessage({ t: "ended", id: plan.id, at: plan.endsAt });
      this.plan = null;
    }
    return true;
  }
}

// The main thread's copy of this name is SOURCE_REPORTER in ../worklet.ts. A worklet can import
// nothing, so the string is written twice; change one and change the other, or
// `new AudioWorkletNode` throws at construction.
registerProcessor("source-reporter", SourceReporter);
