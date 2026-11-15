/**
 * @role One source's voice: a buffer, the chain it plays through, and a schedule-ahead transport.
 *   It reports what the graph did through callbacks; it never names an event and has never heard
 *   of a source id, which is what keeps `audio` from importing a tier above it.
 * @instead Deciding which source this is, or turning a report into an event → the engine in
 *   src/app. The contract → src/audio/sourceVoice.ts.
 */
import { clamp } from "@/lib/range";
import { buildSourceChain } from "./chain";
import { createLanes } from "./lanes";
import type { SourcePeek } from "./sourcePeek";
import type { SourceReport, StopReason } from "./sourceReport";
import { createSourceReporter, type SourcePlan } from "./sourceReporter";
import type { SourceVoice } from "./sourceVoice";
import { AUTOMATION_REARM_SECS, LOOKAHEAD_SECS } from "./transport";

/**
 * `reporter` is a node built on the source-reporter processor, the single source of the "it
 * started" and "it ended" facts, and connected by the caller so the audio thread pulls it.
 * `BaseAudioContext` like the rest of the tier, so an offline render drives this same transport.
 */
// One closure over one buffer, one chain and one transport: splitting it would hand the plan,
// the playing source and the reported state between helpers with one caller each, which is how
// the invariant that they move together gets broken.
// oxlint-disable-next-line max-lines-per-function
export function createSourceVoice(
  ctx: BaseAudioContext,
  destination: AudioNode,
  reporter: AudioWorkletNode,
  report: SourceReport,
): SourceVoice {
  const chain = buildSourceChain(ctx, destination);
  let buffer: AudioBuffer | null = null;
  let playing: AudioBufferSourceNode | null = null;
  /** The plan the reporter counts against, mirrored so the playhead reads the same arithmetic. */
  let plan: SourcePlan | null = null;
  /**
   * Where a pause or a stopped seek left the playhead, in buffer seconds, or null. A stop forgets
   * it, a pause writes it, a play consumes it, and the peek reads it while nothing is planned.
   */
  let pausedAt: number | null = null;
  /** Every plan id ever posted comes off this, so a stale report never matches a new plan. */
  let issued = 0;
  /**
   * Whether a `started` has been reported since the last `stopped`. A restart keeps it: the
   * source never went quiet, so the stop it owes is still owed and is reported once, whenever the
   * transport does go quiet, even inside the restart's own lookahead (0006).
   */
  let sounding = false;
  /** The lanes this source holds and the clock they ride, frozen at every halt (0005). */
  const lanes = createLanes(ctx, chain, () => plan?.startTime ?? null);
  /** The tick that keeps the lanes armed ahead of the clock, running only while they sound. */
  let rearm: ReturnType<typeof setInterval> | null = null;

  const port = createSourceReporter(reporter, (message) => {
    // The worklet's clock runs ahead of this thread's, so a report for a plan already halted here
    // can be in flight; it is dropped rather than read against the plan that replaced it.
    if (plan === null || message.id !== plan.id) return;
    if (message.t === "ended") {
      halt("ended", false, message.at);
      return;
    }
    sounding = true;
    report.started(message.at, message.offset);
  });

  /** The playhead at `at`, or null with nothing planned. Inside the lookahead, the start. */
  function readsAt(at: number): number | null {
    if (plan === null || buffer === null) return null;
    return clamp(plan.offset + Math.max(0, at - plan.startTime), 0, buffer.duration);
  }

  /** The tick runs exactly while a transport is up and a lane is held. */
  function retick(): void {
    const wanted = playing !== null && lanes.size() > 0;
    if (wanted === (rearm !== null)) return;
    if (rearm !== null) clearInterval(rearm);
    rearm = wanted
      ? setInterval(() => {
          lanes.arm();
        }, AUTOMATION_REARM_SECS * 1000)
      : null;
  }

  /**
   * Tear the transport down. `restart` is a halt a start is about to replace: the source never
   * goes quiet, so no stop is reported for it (0006). `endedAt` is the reporter's own stamp, for
   * an `ended`.
   */
  function halt(reason: StopReason, restart = false, endedAt: number | null = null): void {
    // Only a pause leaves something held, and the caller put it there.
    if (reason !== "paused") pausedAt = null;
    const current = playing;
    if (current === null) return;
    // Before the plan goes: the lane clock is read off it.
    lanes.hold();
    lanes.reset();
    playing = null;
    plan = null;
    // A source that ended on its own has already stopped.
    if (reason !== "ended") current.stop();
    current.disconnect();
    port.post(null);
    if (!restart && sounding) {
      sounding = false;
      report.stopped(reason, pausedAt, endedAt);
    }
    retick();
  }

  function start(resumeAt: number | null): void {
    // The tier above checks that something is loaded and says so on the log; reaching here
    // without a buffer is a bug in that check, so it is loud.
    if (buffer === null) throw new Error("source.play with nothing loaded");
    halt("command", true);
    // Everything starts at an explicit time ahead, never "now" (src/audio/transport.ts).
    const at = ctx.currentTime + LOOKAHEAD_SECS;
    const offset = clamp(resumeAt ?? 0, 0, buffer.duration);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(chain.input);
    source.start(at, offset);
    playing = source;
    plan = { id: ++issued, startTime: at, offset, endsAt: at + buffer.duration - offset };
    port.post(plan);
    // The lanes count on from where the last halt froze them, at the first audible sample.
    lanes.release(at);
    lanes.arm();
    retick();
  }

  const playhead = (): number | null => readsAt(ctx.currentTime);

  return {
    load: (next) => {
      halt("command");
      buffer = next;
    },
    loaded: () => buffer,
    play: () => {
      start(pausedAt);
    },
    stop: () => {
      halt("command");
    },
    pause: () => {
      if (playing === null) return null;
      // Inside the lookahead this is where the play would have started, so a pause there holds
      // that rather than losing it.
      pausedAt = playhead();
      halt("paused");
      return pausedAt;
    },
    seek: (position) => {
      if (buffer === null) throw new Error("source.seek with nothing loaded");
      const at = clamp(position, 0, buffer.duration);
      // Playing, it is one restart from the new offset. Stopped, it is what a pause leaves
      // behind, so the two gestures put the source in the same shape.
      if (playing === null) pausedAt = at;
      else start(at);
      return at;
    },
    planned: () => playing !== null,
    setMuted: (muted) => {
      chain.setMuted(muted);
    },
    setParam: (instance, param, value) => {
      chain.setParam(instance, param, value, ctx.currentTime);
    },
    endGesture: () => {
      chain.endGesture();
    },
    setAutomation: (instance, param, lane, base) => {
      lanes.set(instance, param, lane, base);
      retick();
    },
    addEffect: (instance, effect, values) => chain.addEffect(instance, effect, values),
    setEffectBypass: (instance, bypassed) => {
      chain.setEffectBypass(instance, bypassed);
    },
    removeEffect: (instance) => {
      chain.removeEffect(instance);
      // A lane belongs to its instance, and the instance is gone.
      lanes.forget(instance);
      retick();
    },
    reorderEffects: (order) => {
      chain.reorderEffects(order);
    },
    armAutomation: () => {
      lanes.arm();
    },
    peek: (out: SourcePeek) => {
      out.position = playhead() ?? pausedAt ?? 0;
      out.meter = chain.level();
      chain.meters(out.meters);
      lanes.peek(out.automation);
    },
    syncReports: () => port.sync(),
    dispose: (restarting) => {
      halt("command", restarting);
      port.dispose();
      lanes.clear();
      retick();
      chain.dispose();
    },
  };
}
