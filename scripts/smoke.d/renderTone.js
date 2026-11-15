/**
 * @role Every generated source offline: each renders the same file twice, sounds or is silent as
 *   it is meant to, and a gain moved mid-render neither restarts it nor clicks.
 */
import { GEN_KINDS } from "../../src/lib/waveform.ts";
import { compareFingerprints } from "../../src/lib/fingerprint.ts";
import { fail, PARITY_RENDER_SECS, report } from "./harness.js";

/** How loud a generated tone has to peak to count as sounding. */
const AUDIBLE_DB = -20;
/** The gain move: from, to, and when, inside a render long enough to hear both sides of it. */
const MOVE_FROM = 0.2;
const MOVE_TO = 1;
const MOVE_AT = 0.3;
const MOVE_SECS = 0.6;

export const renderTone = async ({ page }) => {
  const rendered = await page.evaluate(
    async ({ secs, kinds, from, to, at, moveSecs }) => {
      const tone = (gen) => [
        { t: "source.add", source: "a", name: "A" },
        { t: "source.load", source: "a", ref: { gen } },
        { t: "source.play", source: "a" },
      ];
      const twice = await Promise.all(
        kinds.map(async (gen) => {
          const [first, second] = [
            await window.base.render({ secs, envelopes: tone(gen) }),
            await window.base.render({ secs, envelopes: tone(gen) }),
          ];
          return { gen, first: first.fingerprint, second: second.fingerprint };
        }),
      );
      const moving = (moves) =>
        window.base.render({
          secs: moveSecs,
          envelopes: [
            { t: "source.add", source: "a", name: "A" },
            { t: "source.load", source: "a", ref: { gen: "sine" } },
            { t: "param.set", source: "a", param: "source.gain", value: from },
            { t: "source.play", source: "a" },
            ...moves.map((value) => ({
              at,
              cmd: { t: "param.set", source: "a", param: "source.gain", value },
            })),
          ],
        });
      const [held, moved] = [await moving([]), await moving([to])];
      return {
        twice,
        held: { clicks: held.fingerprint.clicks, rmsDb: held.fingerprint.rmsDb },
        moved: {
          clicks: moved.fingerprint.clicks,
          rmsDb: moved.fingerprint.rmsDb,
          gain: moved.probes.at(-1).probe.sources.a.params["source.gain"],
          starts: moved.events.filter((event) => event.t === "source.started").length,
        },
      };
    },
    {
      secs: PARITY_RENDER_SECS,
      kinds: GEN_KINDS,
      from: MOVE_FROM,
      to: MOVE_TO,
      at: MOVE_AT,
      moveSecs: MOVE_SECS,
    },
  );

  for (const { gen, first, second } of rendered.twice) {
    const differences = compareFingerprints(first, second);
    if (differences.length > 0) fail(`two renders of one ${gen} were two files`, differences);
    const peak = Math.max(...first.peakDb);
    // Silence is the one generator meant to say nothing, and it must say exactly that.
    if (gen === "silence" ? first.silence.length !== 1 : !(peak > AUDIBLE_DB)) {
      fail(`a ${gen} source rendered ${gen === "silence" ? "sound" : "nothing audible"}`, first);
    }
  }
  if (rendered.moved.starts !== 1) fail("a gain move restarted the source", rendered.moved);
  if (rendered.moved.clicks > rendered.held.clicks) {
    fail("a gain move left a discontinuity the held render does not have", rendered);
  }
  if (rendered.moved.gain !== MOVE_TO) fail("the moved gain did not reach the session", rendered);
  if (JSON.stringify(rendered.moved.rmsDb) === JSON.stringify(rendered.held.rmsDb)) {
    fail("a gain move changed nothing about the render", rendered);
  }
  report(
    `every generated source (${GEN_KINDS.join(", ")}) rendered the same file twice; a gain moved ` +
      `${MOVE_FROM} to ${MOVE_TO} mid-render kept one start and added no clicks`,
  );
};
