/**
 * @role The contract the audio host fills: everything the command tier may ask of a graph
 *   (sources, transport, mute, per-frame reads, counters) and nothing about how any of it is done.
 * @instead The host that fills it → src/app/engine.ts. The double tests fill it with →
 *   src/app/engineDouble.ts.
 */
import type { MasterPeek } from "@/audio/context";
import type { EffectInstanceId } from "@/audio/effects/contract";
import type { EffectId } from "@/audio/effects/registry";
import type { AutomationParamId, EffectParamValues, ParamId } from "@/audio/params";
import type { AutomationPoint } from "@/lib/automation";
import type { SourcePeek } from "@/audio/sourcePeek";
import type { BlobId, GenSource } from "@/lib/source";
import type { Session } from "@/state/session";
import type { RackId, SourceId } from "@/state/store";

import type { EventBody } from "./events";

/** How an event reaches the bus. `at` overrides the clock stamp when the audio thread knows. */
export type Emit = (body: EventBody, at?: number) => void;

export type Engine = {
  /** Give this host a voice for a source the session is adding. */
  addSource(source: SourceId): void;
  /** Dispose the voice of a departing source; a source that was sounding reports its stop. */
  removeSource(source: SourceId): void;
  /** Render a generated source and hand it to the voice. Returns its duration in seconds. */
  load(source: SourceId, ref: GenSource): number;
  /**
   * Decode stored bytes through this host's context, once per blob id, and hand them to the
   * voice. `read` is asked only on a miss. Resolves to the duration, or null when `current` says
   * a later load, a remove or a restore has overtaken this one, which then lands nowhere.
   */
  loadBlob(
    source: SourceId,
    blobId: BlobId,
    read: () => Promise<ArrayBuffer>,
    current: () => boolean,
  ): Promise<number | null>;
  /**
   * Start one source a lookahead from now. Sources played inside one drain land together without
   * being told to: `currentTime` does not advance inside a synchronous task.
   */
  play(source: SourceId): void;
  /** Stop and forget the playhead: the next play starts at the top. */
  stop(source: SourceId): void;
  /** Stop and hold the playhead, so the next play carries on from there. */
  pause(source: SourceId): void;
  /** Move the playhead: where the next play begins, or where a playing source carries on. */
  seek(source: SourceId, position: number): void;
  /** Whether a source is planned, including one still waiting inside the lookahead. */
  planned(source: SourceId): boolean;
  /** Whether a source is heard: a gain of its own after the meter's tap, never a stop (0004). */
  setMuted(source: SourceId, muted: boolean): void;
  // Every rack call takes a rack address, null for the master, which is built inside the master
  // bus and reached the way a voice is (0004).
  /** A move, made now. A source's own parameter names no instance; the master has none. */
  setParam(source: RackId, instance: EffectInstanceId | null, param: ParamId, value: number): void;
  /**
   * Hold a lane at an address, or drop it when `lane` is empty, against `base`, the manual value
   * it hands back to. `lane` is the gesture as the graph plays it, already read through its
   * window; the holder's clock decides where each cycle lands (0005).
   */
  setAutomation(
    source: RackId,
    instance: EffectInstanceId | null,
    param: AutomationParamId,
    lane: readonly AutomationPoint[],
    base: number,
  ): void;
  /** Build an instance onto the end of a rack, at `values`; answers the slot it landed in. */
  addEffect(
    source: RackId,
    instance: EffectInstanceId,
    effect: EffectId,
    values: EffectParamValues,
  ): number;
  /** Rewire a held instance out of, or back into, its rack's signal path (0003). */
  setEffectBypass(source: RackId, instance: EffectInstanceId, bypassed: boolean): void;
  removeEffect(source: RackId, instance: EffectInstanceId): void;
  /** Rewire a rack into `order`, which must be its own instances rearranged. */
  reorderEffects(source: RackId, order: readonly EffectInstanceId[]): void;
  /** The hand let go: every rebuild a plugin was holding back is paid for now, once (0003). */
  endGesture(): void;
  /**
   * Every rack this host holds, the sources' and the master's, emptied and built again from the
   * entries the session holds, so whatever the nodes were ringing with goes with them.
   */
  silence(): void;
  /**
   * The per-frame read, written into `out`, never allocating. Null is the master rack, whose
   * read is its instances' meters and lanes and no transport's.
   */
  peek(source: RackId, out: SourcePeek): void;
  /** The whole output's read, beside the per-source one: a sum of meters is not what the bus
   *  carries. */
  masterPeek(out: MasterPeek): void;
  /** The context's clock: suspended until a gesture starts it. */
  contextState(): AudioContextState;
  /**
   * The audio thread's average load over the last interval, 0 to 1, or null while nothing is
   * measuring and forever in a browser that cannot answer (0007).
   */
  renderLoad(): number | null;
  /** Start or stop measuring `renderLoad`. Stopping clears the number rather than leaving it. */
  measureRenderLoad(enabled: boolean): void;
  /** What the decoded buffers held weigh, in bytes: they live outside the JS heap. */
  bufferBytes(): number;
  /**
   * Build a whole replacement graph for `session` beside the live one, which it does not touch.
   * `read` is asked only for a blob this host has not decoded, so an undo over audio already
   * held reads nothing from storage (0010).
   */
  prepareRestore(session: Session, read: BlobReader): Promise<PreparedRestore>;
};

/**
 * The engine as its own host holds it: the contract, plus the two things only a host that drives
 * its own clock asks for. An offline render fires no interval and hears no report until it lets
 * the main thread run, so its pump does both by hand (0005, 0006).
 */
export type AudioEngine = Engine & {
  /** Arm every lane each voice and the master hold across the horizon from where the clock is. */
  armAutomation(): void;
  /** Resolves once every voice's reporter has received every plan and returned every report. */
  syncReports(): Promise<void>;
};

/** One stored blob's bytes, fresh for this caller (a decode detaches them), or null for none. */
export type BlobReader = (id: BlobId) => Promise<ArrayBuffer | null>;

export type PreparedRestore = {
  /** Seconds of audio each source of the session now holds; 0 for one that holds nothing. */
  durations: Record<SourceId, number>;
  /**
   * Swap the prepared graph in: everything was built and decoded before this. `restarting` names
   * the sources the caller is about to play again on the far side: tearing down their old voice
   * is the stop half of a restart, which reports nothing (0006). Every other voice that was
   * sounding stops and says so. The store is the caller's to replace.
   */
  commit(restarting?: ReadonlySet<SourceId>): void;
  /** Release a prepared graph nobody will commit. Nothing after a commit. */
  discard(): void;
};
