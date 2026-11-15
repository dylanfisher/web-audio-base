/**
 * @role Every automatable parameter offline: each lane against the same session cleared, a lane on
 *   the second of two trims landing on that instance and not the other, one gesture rendered at
 *   two spans, and a lane still moving past the horizon one arming covers (0005).
 */
import { AUTOMATION_HORIZON_SECS, AUTOMATION_REARM_SECS } from "../../src/audio/transport.ts";
import { compareFingerprints, WINDOW_SECS } from "../../src/lib/fingerprint.ts";
import { fail, report } from "./harness.js";

/** Long enough for each lane to move through several fingerprint windows. */
const LANES_RENDER_SECS = 0.6;
/** The gesture the span claim stretches: long enough to cross every window of the render once. */
const SPAN_LANE_SECS = 0.4;
/**
 * Past the horizon by two re-arm stops: the first arming reaches a whole horizon past the play, so
 * the render runs well beyond that before what sounds is only what the pump armed.
 */
const HORIZON_RENDER_SECS = AUTOMATION_HORIZON_SECS + 2 * AUTOMATION_REARM_SECS;
const HORIZON_LANE_SECS = 2;
/** Where the early swing is read from, clear of the lookahead and the first window. */
const HORIZON_SETTLE_SECS = 2;
/** How much of its early swing a lane must keep after the horizon to count as still played. */
const HORIZON_SWING_SHARE = 0.5;
/** How often the source under that lane is played again: inside the four seconds it holds. */
const REPLAY_SECS = 3.5;

/**
 * Every automatable parameter there is, one gesture each: the source's own fader, a trim on the
 * source's rack, and a trim on the master's. They ride one session, so one cleared render is the
 * control for all of them.
 */
const LANES = [
  { source: "a", param: "source.gain", from: 0.05, to: 1 },
  { source: "a", param: "trim.gain", instance: "t1", from: 0.05, to: 2 },
  { source: null, param: "trim.gain", instance: "m1", from: 0.05, to: 2 },
];

/** One lane as the command that holds it. */
const laneOf = ({ source, instance, param }, points) => ({
  t: "automation.set",
  source,
  ...(instance === undefined ? {} : { instance }),
  param,
  points,
});

/**
 * The session every claim here shares, a steady sine through two trims on its rack and one on the
 * master's, with `before` sent ahead of the play and `after` behind it. Built here and handed to
 * the page as data, so the page only renders.
 */
const session = (secs, before = [], after = []) => ({
  secs,
  envelopes: [
    { t: "source.add", source: "a", name: "A" },
    { t: "source.load", source: "a", ref: { gen: "sine", hz: 733 } },
    { t: "param.set", source: "a", param: "source.gain", value: 0.3 },
    { t: "effect.add", source: "a", id: "t1", effect: "trim" },
    { t: "effect.add", source: "a", id: "t2", effect: "trim" },
    { t: "effect.add", source: null, id: "m1", effect: "trim" },
    ...before,
    { t: "source.play", source: "a" },
    ...after,
  ],
});

/** Each spec rendered in the page at once, as its fingerprint and its final probe. */
const renderAll = (page, specs) =>
  page.evaluate(
    (all) =>
      Promise.all(
        all.map(async (spec) => {
          const result = await window.base.render(spec);
          return { fingerprint: result.fingerprint, probe: result.probes.at(-1).probe };
        }),
      ),
    specs,
  );

/** Every lane the final probe holds, as `param` for a source's own and `instance:param` on a rack. */
const heldLanes = ({ probe }) => {
  const rack = (effects) =>
    effects.flatMap((entry) =>
      Object.keys(entry.automation).map((param) => `${entry.id}:${param}`),
    );
  return [
    ...Object.keys(probe.sources.a.automation),
    ...rack(probe.sources.a.effects),
    ...rack(probe.master.effects),
  ].join(",");
};

export const renderLanes = async ({ page }) => {
  const secs = LANES_RENDER_SECS;
  const rise = (lane) => [
    { at: 0, value: lane.from },
    { at: secs, value: lane.to },
  ];
  const [cleared, ...automated] = await renderAll(page, [
    session(secs),
    ...LANES.map((lane) => session(secs, [laneOf(lane, rise(lane))])),
  ]);
  if (heldLanes(cleared) !== "") fail("the cleared render held a lane", cleared.probe);
  for (const [index, lane] of LANES.entries()) {
    const run = automated[index];
    const expected = lane.instance === undefined ? lane.param : `${lane.instance}:${lane.param}`;
    if (heldLanes(run) !== expected)
      fail(`a ${expected} lane was not held where it was sent`, run.probe);
    if (compareFingerprints(cleared.fingerprint, run.fingerprint).length === 0) {
      fail(`a ${expected} lane rendered the same as the session cleared`, {
        cleared: cleared.fingerprint.rmsDb,
        automated: run.fingerprint.rmsDb,
      });
    }
  }
  report(
    `every automatable parameter performed offline (source.gain, a source's trim.gain, the ` +
      "master's trim.gain), each differing from the one cleared render they share",
  );

  // The seam: one lane on whichever of two identical trims it names.
  const [first, second] = await renderAll(
    page,
    ["t1", "t2"].map((instance) =>
      session(secs, [
        laneOf({ source: "a", instance, param: "trim.gain" }, [
          { at: 0, value: 0.05 },
          { at: secs, value: instance === "t1" ? 2 : 0.5 },
        ]),
      ]),
    ),
  );
  if (heldLanes(first) !== "t1:trim.gain" || heldLanes(second) !== "t2:trim.gain") {
    fail("a lane did not stay on the instance it named", {
      first: first.probe,
      second: second.probe,
    });
  }
  if (
    compareFingerprints(cleared.fingerprint, first.fingerprint).length === 0 ||
    compareFingerprints(cleared.fingerprint, second.fingerprint).length === 0 ||
    compareFingerprints(first.fingerprint, second.fingerprint).length === 0
  ) {
    fail("one lane on either of two trims did not move the instance it named", {
      cleared: cleared.fingerprint.rmsDb,
      first: first.fingerprint.rmsDb,
      second: second.fingerprint.rmsDb,
    });
  }
  report("a trim lane moved whichever of two trims it named: the target is the instance");

  // Past the horizon: a lane armed once would freeze after it, and the pump's re-arms keep it
  // going. On the master's trim, whose lanes ride the context clock, so the source under it can be
  // played again before each of its four seconds runs out (a restart is not a halt) and the lane
  // never stops with it.
  const replays = Array.from(
    { length: Math.floor(HORIZON_RENDER_SECS / REPLAY_SECS) },
    (_, index) => ({ at: (index + 1) * REPLAY_SECS, cmd: { t: "source.play", source: "a" } }),
  );
  const [long] = await renderAll(page, [
    session(
      HORIZON_RENDER_SECS,
      [
        laneOf({ source: null, instance: "m1", param: "trim.gain" }, [
          { at: 0, value: 0.05 },
          { at: HORIZON_LANE_SECS / 2, value: 2 },
          { at: HORIZON_LANE_SECS, value: 0.05 },
        ]),
      ],
      replays.filter(({ at }) => at < HORIZON_RENDER_SECS),
    ),
  ]);
  const windows = long.fingerprint.rmsDb;
  const between = (from, to) =>
    windows.slice(Math.round(from / WINDOW_SECS), Math.round(to / WINDOW_SECS));
  const swing = (span) => Math.max(...span) - Math.min(...span);
  const early = swing(between(HORIZON_SETTLE_SECS, HORIZON_SETTLE_SECS + 2 * HORIZON_LANE_SECS));
  const late = swing(between(HORIZON_RENDER_SECS - 2 * HORIZON_LANE_SECS, HORIZON_RENDER_SECS));
  if (late < early * HORIZON_SWING_SHARE) {
    fail(
      `a lane swung ${early.toFixed(1)}dB inside the ${AUTOMATION_HORIZON_SECS}s horizon and ` +
        `${late.toFixed(1)}dB after it: it stopped being played`,
      windows,
    );
  }
  report(
    `a lane rendered ${HORIZON_RENDER_SECS}s, past the ${AUTOMATION_HORIZON_SECS}s one arming ` +
      `covers, and still swung ${late.toFixed(1)}dB in its last cycles against ` +
      `${early.toFixed(1)}dB in its first`,
  );

  // One gesture at two spans: the same points, stretched mid-render onto a shorter cycle.
  const gesture = laneOf({ source: "a", param: "source.gain" }, [
    { at: 0, value: 0.05 },
    { at: SPAN_LANE_SECS / 2, value: 1 },
    { at: SPAN_LANE_SECS, value: 0.05 },
  ]);
  const stretch = {
    at: secs / 4,
    cmd: { t: "automation.span", source: "a", param: "source.gain", span: SPAN_LANE_SECS / 4 },
  };
  const [played, stretched] = await renderAll(page, [
    session(secs, [gesture]),
    session(secs, [gesture], [stretch]),
  ]);
  const lane = ({ probe }) => probe.sources.a.automation["source.gain"];
  if (
    lane(played).at(-1).at !== SPAN_LANE_SECS ||
    lane(stretched).at(-1).at !== SPAN_LANE_SECS / 4 ||
    lane(stretched).length !== 3
  ) {
    fail("a stretched lane did not end up the length it was sent, with its points", {
      played: lane(played),
      stretched: lane(stretched),
    });
  }
  if (compareFingerprints(played.fingerprint, stretched.fingerprint).length === 0) {
    fail("one gesture rendered the same at two spans", {
      played: played.fingerprint.rmsDb,
      stretched: stretched.fingerprint.rmsDb,
    });
  }
  report(
    `one gesture rendered differently at ${SPAN_LANE_SECS}s and ${SPAN_LANE_SECS / 4}s: the same ` +
      "points, stretched onto a shorter cycle",
  );
};
