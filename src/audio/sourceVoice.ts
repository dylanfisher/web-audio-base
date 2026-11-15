/**
 * @role The contract one source's transport fills: everything a host may ask of a voice (load,
 *   play, parameter, lane, rack and per-frame read) and nothing about how any of it is done.
 * @instead The transport that fills it → src/audio/source.ts. The per-frame read it writes into →
 *   src/audio/sourcePeek.ts.
 */
import type { AutomationPoint } from "@/lib/automation";
import type { EffectInstanceId } from "./effects/contract";
import type { EffectId } from "./effects/registry";
import type { AutomationParamId, EffectParamValues, ParamId } from "./params";
import type { SourcePeek } from "./sourcePeek";

export type SourceVoice = {
  /** Halts whatever is playing and holds `buffer` from its top. */
  load(buffer: AudioBuffer): void;
  /** The buffer this source is holding, or null before its first load. */
  loaded(): AudioBuffer | null;
  /**
   * Starts `LOOKAHEAD_SECS` from now, from wherever a pause or a seek left the playhead, or the
   * top when nothing is held. Playing a playing source restarts it, which reports no stop.
   */
  play(): void;
  /** Stops and forgets the playhead: the next play starts at the top. */
  stop(): void;
  /**
   * Stops and holds the playhead where it is, so the next play carries on from there. Returns
   * where it was held, or null when nothing was playing and the pause changed nothing. A pause
   * inside a play's lookahead reports no stop, so the return is the only word of what it held.
   */
  pause(): number | null;
  /**
   * Move the playhead to `position` seconds, clamped to the buffer. Stopped, it is where the next
   * play begins; playing, the transport restarts from there without a stop. Returns where the
   * playhead was actually put.
   */
  seek(position: number): number;
  /** Whether a source is planned, including the lookahead before its started report. */
  planned(): boolean;
  /**
   * Heard, or not: a scale at the end of the chain and never a stop, so a muted source goes on
   * running and is where it would have been when it is heard again.
   */
  setMuted(muted: boolean): void;
  setParam(instance: EffectInstanceId | null, param: ParamId, value: number): void;
  /** The hand let go: every rebuild a plugin declared is paid for now, once (0003). */
  endGesture(): void;
  /**
   * Hold a lane, or drop it when `lane` is empty. Nothing is heard until the transport arms it:
   * the points are gesture-relative, and the voice decides where each cycle lands (0005).
   */
  setAutomation(
    instance: EffectInstanceId | null,
    param: AutomationParamId,
    lane: readonly AutomationPoint[],
    base: number,
  ): void;
  addEffect(instance: EffectInstanceId, effect: EffectId, values: EffectParamValues): number;
  setEffectBypass(instance: EffectInstanceId, bypassed: boolean): void;
  /** Removes the instance and every lane it held. */
  removeEffect(instance: EffectInstanceId): void;
  reorderEffects(order: readonly EffectInstanceId[]): void;
  /**
   * Arm every held lane across the horizon from wherever the clock stands: the tick's own work,
   * done on demand by an offline host, where no interval fires while the context renders (0005).
   */
  armAutomation(): void;
  /** Writes the playhead, the meter and the lane phases into `out`. */
  peek(out: SourcePeek): void;
  /** Resolves after the reporter has received every plan and returned every prior report. */
  syncReports(): Promise<void>;
  /**
   * Permanently disconnect this voice and cancel its pending transport and report state.
   * `restarting` is a teardown under a source that another voice plays on at once: like a restart,
   * it reports no stop (0006).
   */
  dispose(restarting: boolean): void;
};
