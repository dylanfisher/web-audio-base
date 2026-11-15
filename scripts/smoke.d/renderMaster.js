/**
 * @role The master bus offline: an effect on the rack under every source reaches the output,
 *   renders the same take twice, sounds the same moved there as built there, and the bus's limiter
 *   and soft clip hold a sum far past full scale under it (0004).
 */
import { fail, RACK_RENDER_SECS, report } from "./harness.js";

/**
 * A master trim this far down, and the least it must take off the take. Not its whole 20 dB: the
 * limiter after the master rack applies its own makeup gain, so the level out of the bus is not
 * linear in the level into it.
 */
const MASTER_TRIM = 0.1;
const MASTER_TRIM_DB = 15;
const SAME_TAKE_DB = 0.5;
/**
 * Full scale, which the bus's output may not reach whatever is summed into it. The soft clip's own
 * ceiling sits under it (src/audio/context.ts), in a module this script cannot load.
 */
const FULL_SCALE_DB = 0;

export const renderMaster = async ({ page }) => {
  const takes = await page.evaluate(
    async ({ secs, trim }) => {
      const session = (envelopes) => ({
        secs,
        envelopes: [
          { t: "source.add", source: "a", name: "A" },
          { t: "source.load", source: "a", ref: { gen: "sine", hz: 733 } },
          ...envelopes,
          { t: "source.play", source: "a" },
        ],
      });
      const onMaster = [
        { t: "effect.add", source: null, id: "mst", effect: "trim" },
        { t: "param.set", source: null, instance: "mst", param: "trim.gain", value: trim },
      ];
      const bare = await window.base.render(session([]));
      const master = await window.base.render(session(onMaster));
      const again = await window.base.render(session(onMaster));
      const moved = await window.base.render(
        session([
          { t: "effect.add", source: "a", id: "mst", effect: "trim" },
          { t: "param.set", source: "a", instance: "mst", param: "trim.gain", value: trim },
          { t: "effect.move", from: "a", to: null, instance: "mst", index: 0 },
        ]),
      );
      // Three loud sources at once, far past full scale before the bus: the limiter and the clip
      // are what stand between that sum and the output.
      const hot = await window.base.render({
        secs,
        envelopes: ["a", "b", "c"].flatMap((source, index) => [
          { t: "source.add", source, name: source },
          { t: "source.load", source, ref: { gen: "sine", hz: 220 * (index + 1) } },
          { t: "param.set", source, param: "source.gain", value: 1.5 },
          { t: "source.play", source },
        ]),
      });
      const at = (result) => result.fingerprint.rmsDb[2];
      const probe = moved.probes.at(-1).probe;
      return {
        bareDb: at(bare),
        masterDb: at(master),
        againDb: at(again),
        movedDb: at(moved),
        onSource: probe.sources.a.effects.length,
        held: probe.master.effects.map((entry) => `${entry.id}:${entry.effect}`).join(","),
        heldGain: probe.master.effects[0]?.params["trim.gain"],
        hotPeakDb: Math.max(...hot.fingerprint.peakDb),
      };
    },
    { secs: RACK_RENDER_SECS, trim: MASTER_TRIM },
  );

  if (takes.bareDb - takes.masterDb < MASTER_TRIM_DB) {
    fail(`a ${MASTER_TRIM} trim on the master took less than ${MASTER_TRIM_DB}dB off`, takes);
  }
  if (Math.abs(takes.masterDb - takes.againDb) > SAME_TAKE_DB) {
    fail("one session through a master rack rendered two different takes", takes);
  }
  if (takes.onSource !== 0 || takes.held !== "mst:trim" || takes.heldGain !== MASTER_TRIM) {
    fail("an instance moved onto the master did not arrive whole", takes);
  }
  if (Math.abs(takes.movedDb - takes.masterDb) > SAME_TAKE_DB) {
    fail("a trim moved onto the master sounded unlike one built there", takes);
  }
  if (!(takes.hotPeakDb < FULL_SCALE_DB)) {
    fail(`a hot sum peaked at ${takes.hotPeakDb}dB, at or past full scale`, takes);
  }
  report(
    `a ${MASTER_TRIM} trim under every source took ${(takes.bareDb - takes.masterDb).toFixed(1)}dB ` +
      `off the take, rendered twice within ${Math.abs(takes.masterDb - takes.againDb).toFixed(2)}dB, ` +
      `and moved there from a source's rack within ` +
      `${Math.abs(takes.movedDb - takes.masterDb).toFixed(2)}dB; three sources at 1.5 peaked at ` +
      `${takes.hotPeakDb}dB, under full scale`,
  );
};
