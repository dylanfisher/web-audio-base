/**
 * @role The reports a render drains, at its start, at each stop and at its end, with every message
 *   on a reporter's port crossing as late as its barrier allows: a plan due at the start and one
 *   due at a stop each heard by the probe after them, a source's end crossing while a play of it
 *   comes due, and a source that runs out in the render's last block.
 */
import { LOOKAHEAD_SECS, RENDER_QUANTUM } from "../../src/audio/transport.ts";
import { GEN_SECS } from "../../src/lib/waveform.ts";
import { fail, report } from "./harness.js";

/**
 * The render's rate, which src/app/render.ts fixes as RENDER_SAMPLE_RATE. That module cannot be
 * loaded into Node, so the number is written here too; the scenario fails if the render's own
 * fingerprint reports another.
 */
const RENDER_RATE = 48_000;

/** The first block that starts at or after `secs`: where the reporter notices what is due then. */
const blockAt = (secs) =>
  (Math.ceil((secs * RENDER_RATE) / RENDER_QUANTUM) * RENDER_QUANTUM) / RENDER_RATE;
const BLOCK_SECS = RENDER_QUANTUM / RENDER_RATE;

/**
 * Source `a` plays from the start and runs out at `endsAt`, which the reporter notices in the block
 * starting at `blockAt(endsAt)`. Its second play is due inside that block, so the render stops at
 * the block's end with the end report posted and not yet crossed.
 */
const A_ENDS_AT = LOOKAHEAD_SECS + GEN_SECS;
const A_REPLAY_AT = blockAt(A_ENDS_AT) + BLOCK_SECS / 2;
/** Past `a`'s start and before anything else is due: only the start's own plan can have sounded. */
const A_PROBE_AT = LOOKAHEAD_SECS * 1.5;
/**
 * Source `b` plays from a stop at `B_PLAY_AT`'s block, is probed once it has started, and runs out
 * one block before the render ends.
 */
const B_PLAY_AT = 0.1;
const B_PROBE_AT = blockAt(B_PLAY_AT) + LOOKAHEAD_SECS * 2;
const B_ENDS_AT = blockAt(B_PLAY_AT) + LOOKAHEAD_SECS + GEN_SECS;
const RENDER_SECS = blockAt(B_ENDS_AT) + BLOCK_SECS;

export const renderReports = async ({ page }) => {
  const rendered = await page.evaluate(
    async ({ secs, replayAt, playBAt, probes }) => {
      // Every message on a port the render opens crosses as late as the drain's barrier allows:
      // a plan reaches the audio thread, and a report the main thread, only together with the
      // next sync, in the order sent. At native speed this Chromium delivers a block's reports
      // before the suspension after that block resolves, so a render that never drained would
      // pass here too, and nothing specifies that order. Delayed this way, only the drain carries
      // a message across. The live instrument's ports were opened before this and are untouched.
      const proto = MessagePort.prototype;
      const native = {
        add: proto.addEventListener,
        remove: proto.removeEventListener,
        post: proto.postMessage,
      };
      const outgoing = new WeakMap();
      const wrapped = new WeakMap();
      proto.addEventListener = function holdReports(type, listener, options) {
        if (type !== "message") {
          native.add.call(this, type, listener, options);
          return;
        }
        outgoing.set(this, []);
        const held = [];
        const late = (event) => {
          if (event.data?.t !== "synced") {
            held.push(event);
            return;
          }
          for (const reported of held.splice(0)) listener(reported);
          listener(event);
        };
        wrapped.set(listener, late);
        native.add.call(this, type, late, options);
      };
      proto.removeEventListener = function letGo(type, listener, options) {
        native.remove.call(this, type, wrapped.get(listener) ?? listener, options);
      };
      proto.postMessage = function holdPlans(message, ...rest) {
        const held = outgoing.get(this);
        // A sync carries every plan before it; a dispose is let through at once, so a released
        // voice's processor still stops.
        if (held !== undefined && message?.t !== "sync" && message?.t !== "dispose") {
          held.push(message);
          return;
        }
        for (const plan of held?.splice(0) ?? []) native.post.call(this, plan);
        native.post.call(this, message, ...rest);
      };
      let result;
      try {
        result = await window.base.render({
          secs,
          probes,
          envelopes: [
            { t: "source.add", source: "a", name: "A" },
            { t: "source.load", source: "a", ref: { gen: "sine" } },
            { t: "source.play", source: "a" },
            { t: "source.add", source: "b", name: "B" },
            { t: "source.load", source: "b", ref: { gen: "sine", hz: 220 } },
            { at: playBAt, cmd: { t: "source.play", source: "b" } },
            { at: replayAt, cmd: { t: "source.play", source: "a" } },
          ],
        });
      } finally {
        Object.assign(proto, {
          addEventListener: native.add,
          removeEventListener: native.remove,
          postMessage: native.post,
        });
      }
      const transport = (source) =>
        result.events
          .filter((event) => event.source === source)
          .filter((event) => event.t === "source.started" || event.t === "source.stopped")
          .map((event) => ({ t: event.t, reason: event.reason, at: event.at }));
      return {
        sampleRate: result.fingerprint.sampleRate,
        a: transport("a"),
        b: transport("b"),
        probed: result.probes.map(({ probe }) => ({
          a: probe.sources.a.playing,
          b: probe.sources.b.playing,
        })),
      };
    },
    {
      secs: RENDER_SECS,
      replayAt: A_REPLAY_AT,
      playBAt: B_PLAY_AT,
      probes: [A_PROBE_AT, B_PROBE_AT],
    },
  );

  const times = {
    aProbeAt: A_PROBE_AT,
    bProbeAt: B_PROBE_AT,
    aEndsAt: A_ENDS_AT,
    aReplayAt: A_REPLAY_AT,
    bEndsAt: B_ENDS_AT,
    secs: RENDER_SECS,
  };
  if (rendered.sampleRate !== RENDER_RATE) {
    fail(`the render ran at ${rendered.sampleRate}, not the ${RENDER_RATE} this scenario times`);
  }
  const [atA, atB, final] = rendered.probed;
  // The plans posted before the render started reached the reporter before the clock moved.
  if (atA?.a !== true)
    fail("a play due at the render's start had not started by its probe", rendered);
  // The plan a stop's command posted reached the reporter before the render resumed.
  if (atB?.b !== true) fail("a play due at a stop had not started by its probe", rendered);
  // Its end, then its replay: drained before the play replaced the plan, the end was not stale.
  const a = rendered.a.map(({ t, reason }) => (reason === undefined ? t : `${t}:${reason}`));
  if (a.join(",") !== "source.started,source.stopped:ended,source.started") {
    fail("source a's end, crossing as its replay came due, did not report before the replay", {
      ...rendered,
      ...times,
    });
  }
  // The render's last block noticed b ran out; its last probe has to have heard it.
  const bEnded = rendered.b.find((event) => event.reason === "ended");
  if (bEnded === undefined || final?.b !== false) {
    fail("source b ran out in the render's last block, and the render's end did not hear it", {
      ...rendered,
      ...times,
    });
  }
  report(
    "with every port message crossing only at a drain, a render heard a play due at its start " +
      "and one due at a stop by the next probe, a source's end before a replay due in the block " +
      "that noticed it, and a source that ran out in its last block by its final probe",
  );
};
