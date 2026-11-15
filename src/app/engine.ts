/**
 * @role The audio host wired to the log: it owns the context's master bus and one voice per
 *   source, and turns the graph's own reports into events. `audio` may not import `app`, so this
 *   is the inversion that lets a start the audio thread saw travel up as an event.
 * @instead What a command does to the session → src/app/execute.ts. The contract →
 *   src/app/audioEngine.ts.
 *
 * `playing` is written in this file, from the voice's `started` and `stopped` reports and nothing
 * else: playback begins a lookahead after the command, and a source ends without anyone asking.
 * Every start is followed by exactly one stop before the source is quiet, and a restart reports
 * neither, so the reports alone keep the field true (0006).
 */
import { createMasterBus } from "@/audio/context";
import { createDecodeCache } from "@/audio/decodeCache";
import type { EffectInstanceId } from "@/audio/effects/contract";
import { renderGenBuffer } from "@/audio/genBuffer";
import { createSourceVoice } from "@/audio/source";
import type { SourceVoice } from "@/audio/sourceVoice";
import { MASTER_HOLDS_NO_PARAMS } from "@/audio/masterEffects";
import { SOURCE_REPORTER } from "@/audio/worklet";
import { fromIds } from "@/lib/records";
import { isBlobSource, type SourceRef } from "@/lib/source";
// The host composes the graph's owners below it, one import each: the count is how many there are.
// oxlint-disable-next-line import/max-dependencies
import type { Session } from "@/state/session";
import {
  patchSource,
  sourceIdsOf,
  sourceIn,
  type RackId,
  type SourceId,
  type SessionStore,
} from "@/state/store";

import type { AudioEngine, BlobReader, Emit, PreparedRestore } from "./audioEngine";
import { restoreMaster, restoreVoice, silenceRacks, type RackBuilder } from "./rackRebuild";

/**
 * A decoded buffer, refused when it holds no frames. Accepting one would hand a voice a buffer
 * of nothing and report a duration of zero: a source half-loaded with silence and no error.
 */
function framed(buffer: AudioBuffer): AudioBuffer {
  if (buffer.length === 0) throw new RangeError("decoded audio has no frames");
  return buffer;
}

/**
 * The instance a call on the master names. The master holds no parameter of its own, so a value
 * arriving there without one is a caller that skipped the reducer's guard: loud rather than
 * written onto nothing.
 */
function onMaster(instance: EffectInstanceId | null): EffectInstanceId {
  if (instance === null) throw new TypeError(MASTER_HOLDS_NO_PARAMS);
  return instance;
}

/** The rewires a rack takes wherever it stands, so one address resolves to either. */
type RackHost = RackBuilder & Pick<SourceVoice, "reorderEffects">;

/**
 * `AudioContext.renderCapacity` is in the Web Audio spec but not in lib.dom, and it is read in
 * one place, so the narrowest shape that read needs is declared here. A guard rather than a
 * cast: only the `in` check decides.
 */
type RenderCapacity = {
  addEventListener(type: "update", listener: (event: { averageLoad: number }) => void): void;
  start(options: { updateInterval: number }): void;
  stop(): void;
};

const hasRenderCapacity = (
  context: BaseAudioContext,
): context is BaseAudioContext & { renderCapacity: RenderCapacity } => "renderCapacity" in context;

/** How often the audio thread reports its load, in seconds. Twice a second is a readout. */
const RENDER_CAPACITY_INTERVAL_SECS = 0.5;

/**
 * `resume` is how this host starts its clock, or null for one that has none to start. Live, a
 * gesture does, so it is `ctx.resume`; offline, the render drives suspension itself and a second
 * resumer would fight it. The context's worklets are loaded before this is called (0006).
 */
// The host's whole surface: each member a few lines of delegation into the voices this closure
// owns. Split, the map would be threaded through helpers with one caller each.
// oxlint-disable-next-line max-lines-per-function
export function createAudioEngine(
  ctx: BaseAudioContext,
  store: SessionStore,
  emit: Emit,
  resume: (() => Promise<void>) | null,
): AudioEngine {
  const master = createMasterBus(ctx);
  const decodes = createDecodeCache(
    async (bytes: ArrayBuffer) => framed(await ctx.decodeAudioData(bytes)),
    (buffer) => buffer.length * buffer.numberOfChannels * 4,
  );

  /** The one source whose voice is being torn down under a restart, or null. */
  let restarting: SourceId | null = null;

  /** One source's voice, its reports named as the events they are. The only mapping there is. */
  const newVoice = (source: SourceId): SourceVoice => {
    const reporter = new AudioWorkletNode(ctx, SOURCE_REPORTER);
    // It outputs silence; the connection exists only so the audio thread keeps pulling it.
    reporter.connect(ctx.destination);
    return createSourceVoice(ctx, master.input, reporter, {
      started: (at, offset) => {
        // Playing is the end of being held, whatever put it there: the position is consumed.
        patchSource(store, source, { playing: true, paused: null });
        emit({ t: "source.started", source, offset }, at);
      },
      stopped: (reason, held, at) => {
        // A voice torn down under a source the caller plays again at once is the stop half of a
        // restart, and a restart is not a stop (0006).
        if (restarting === source) return;
        patchSource(store, source, { playing: false, paused: held });
        emit({ t: "source.stopped", source, reason }, at ?? undefined);
      },
    });
  };

  const voices = new Map<SourceId, SourceVoice>();
  const voice = (source: SourceId): SourceVoice => {
    const found = voices.get(source);
    if (found === undefined) throw new Error(`no voice for source ${source}`);
    return found;
  };

  /**
   * The rack one address names: a source's voice, or the master's own (master instances go
   * through the bus's rack), the one narrowing every rack call goes through.
   */
  const rackAt = (source: RackId): RackHost => (source === null ? master.effects : voice(source));

  /** Hand a buffer to a voice; the load halts it, and whatever it held is forgotten. */
  const accept = (source: SourceId, buffer: AudioBuffer): number => {
    voice(source).load(buffer);
    patchSource(store, source, { paused: null });
    return buffer.duration;
  };

  let renderLoad: number | null = null;
  let measuring = false;
  const capacity = hasRenderCapacity(ctx) ? ctx.renderCapacity : null;
  capacity?.addEventListener("update", (event) => {
    if (measuring) renderLoad = event.averageLoad;
  });

  /**
   * The unlock gate. A context built before the page saw a gesture starts suspended, and its
   * clock, which every envelope is scheduled against, does not move until it resumes. Play is the
   * gesture, so it is the one place this is done.
   */
  const unlock = (): void => {
    if (resume === null || ctx.state === "running") return;
    void resume().catch((error: unknown) => {
      emit({ t: "error", detail: `audio could not start: ${String(error)}` });
    });
  };

  /**
   * The buffer one stored ref names: a tone rendered on the spot, or a blob through the cache, so
   * a session whose audio is already decoded (every undo) decodes nothing again and reads nothing.
   */
  const bufferOf = (ref: SourceRef, read: BlobReader): Promise<AudioBuffer> => {
    if (!isBlobSource(ref)) return Promise.resolve(framed(renderGenBuffer(ctx, ref)));
    return decodes.get(ref.blobId, async () => {
      const bytes = await read(ref.blobId);
      if (bytes === null) throw new Error(`missing blob: ${ref.blobId}`);
      return bytes;
    });
  };

  /**
   * Every live voice torn down and the prepared ones put in their place, then the master rack
   * rebuilt in place where it differs: there is one master bus, so it cannot be prepared beside.
   */
  const swapIn = (
    next: ReadonlyMap<SourceId, SourceVoice>,
    session: Session,
    carried: ReadonlySet<SourceId>,
  ): void => {
    try {
      for (const [source, current] of voices) {
        restarting = carried.has(source) ? source : null;
        current.dispose();
      }
    } finally {
      // Cleared however the loop ends, so one throwing dispose does not silence that source's
      // real stops for the life of the host.
      restarting = null;
    }
    voices.clear();
    for (const [source, prepared] of next) voices.set(source, prepared);
    restoreMaster(master.effects, store.getState().master.effects, session.master.effects);
  };

  /**
   * The replacement graph: each source's sound, then the rest of it in the order restoration's
   * commands use (`restoreVoice`). Every voice it builds is committed together or released
   * together.
   */
  const prepare = async (session: Session, read: BlobReader): Promise<PreparedRestore> => {
    const ids = sourceIdsOf(session.sourceList);
    const next = new Map<SourceId, SourceVoice>();
    const durations = fromIds(ids, () => 0);
    const preparedIn = (source: SourceId): SourceVoice => {
      const found = next.get(source);
      if (found === undefined) throw new Error(`no prepared voice for source ${source}`);
      return found;
    };
    const release = (): void => {
      for (const prepared of next.values()) prepared.dispose();
      next.clear();
    };
    try {
      for (const source of ids) next.set(source, newVoice(source));
      for (const source of ids) {
        const stored = sourceIn(session.sources, source);
        // Serial, which bounds memory while two graphs hold audio.
        // oxlint-disable-next-line no-await-in-loop
        const buffer = stored.source === null ? null : await bufferOf(stored.source, read);
        const prepared = preparedIn(source);
        if (buffer !== null) {
          prepared.load(buffer);
          durations[source] = buffer.duration;
        }
        restoreVoice(prepared, stored);
      }
    } catch (error) {
      release();
      throw error;
    }
    let settled = false;
    return {
      durations,
      commit: (carried = new Set()) => {
        if (settled) throw new Error("prepared session is already settled");
        settled = true;
        swapIn(next, session, carried);
      },
      discard: () => {
        if (settled) return;
        settled = true;
        release();
      },
    };
  };

  return {
    addSource: (source) => {
      if (voices.has(source)) throw new Error(`source ${source} already has a voice`);
      voices.set(source, newVoice(source));
    },
    removeSource: (source) => {
      voice(source).dispose();
      voices.delete(source);
    },
    load: (source, ref) => accept(source, framed(renderGenBuffer(ctx, ref))),
    loadBlob: async (source, blobId, read, current) => {
      const buffer = await decodes.get(blobId, read);
      if (!current()) return null;
      return accept(source, buffer);
    },
    play: (source) => {
      unlock();
      voice(source).play();
    },
    stop: (source) => {
      voice(source).stop();
      // A stop forgets the playhead whether or not anything was sounding to report it.
      patchSource(store, source, { paused: null });
    },
    pause: (source) => {
      // Written here as well as by the stopped report: a pause inside a play's lookahead never
      // sounded, so it reports nothing, and the session would keep a playhead the voice dropped.
      const held = voice(source).pause();
      if (held !== null) patchSource(store, source, { paused: held });
    },
    seek: (source, position) => {
      const voiced = voice(source);
      const held = voiced.seek(position);
      // Playing, the seek is a restart and the next `started` consumes it; stopped, it is where
      // the next play begins, the same fact a pause leaves.
      if (!voiced.planned()) patchSource(store, source, { paused: held });
    },
    planned: (source) => voice(source).planned(),
    setMuted: (source, muted) => {
      voice(source).setMuted(muted);
    },
    setParam: (source, instance, param, value) => {
      if (source === null) master.effects.setParam(onMaster(instance), param, value);
      else voice(source).setParam(instance, param, value);
    },
    setAutomation: (source, instance, param, lane, base) => {
      if (source === null) master.effects.setAutomation(onMaster(instance), param, lane, base);
      else voice(source).setAutomation(instance, param, lane, base);
    },
    addEffect: (source, instance, effect, values) =>
      rackAt(source).addEffect(instance, effect, values),
    setEffectBypass: (source, instance, bypassed) => {
      rackAt(source).setEffectBypass(instance, bypassed);
    },
    removeEffect: (source, instance) => {
      rackAt(source).removeEffect(instance);
    },
    reorderEffects: (source, order) => {
      rackAt(source).reorderEffects(order);
    },
    endGesture: () => {
      for (const held of voices.values()) held.endGesture();
      master.effects.endGesture();
    },
    silence: () => {
      silenceRacks(master.effects, voices, store.getState());
    },
    peek: (source, out) => {
      if (source !== null) {
        voice(source).peek(out);
        return;
      }
      out.position = 0;
      out.meter = 0;
      master.effects.meters(out.meters);
      master.effects.peekLanes(out.automation);
    },
    masterPeek: (out) => {
      master.peek(out);
    },
    contextState: () => ctx.state,
    renderLoad: () => renderLoad,
    measureRenderLoad: (enabled) => {
      if (capacity === null || enabled === measuring) return;
      measuring = enabled;
      if (enabled) {
        capacity.start({ updateInterval: RENDER_CAPACITY_INTERVAL_SECS });
        return;
      }
      capacity.stop();
      renderLoad = null;
    },
    bufferBytes: () => decodes.bytesHeld(),
    prepareRestore: (session, read) => prepare(session, read),
    armAutomation: () => {
      for (const held of voices.values()) held.armAutomation();
      master.effects.armAutomation();
    },
    syncReports: async () => {
      await Promise.all([...voices.values()].map((held) => held.syncReports()));
    },
  };
}
