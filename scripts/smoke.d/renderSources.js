/** @role Two sources summing into the master offline: louder together than either alone. */
import { fail, PARITY_RENDER_SECS, report } from "./harness.js";

/** How much louder the pair has to be than the louder of the two alone to count as a sum. */
const SUMMED_DB = 1;

export const renderSources = async ({ page }) => {
  const rendered = await page.evaluate(async (secs) => {
    const session = (sources) => ({
      secs,
      envelopes: [
        // Both added whichever plays, so the three takes differ only in what sounds.
        { t: "source.add", source: "a", name: "A" },
        { t: "source.add", source: "b", name: "B" },
        ...[
          ["a", 733],
          ["b", 220],
        ]
          .filter(([source]) => sources.includes(source))
          .flatMap(([source, hz]) => [
            { t: "source.load", source, ref: { gen: "sine", hz } },
            { t: "param.set", source, param: "source.gain", value: 0.3 },
            { t: "source.play", source },
          ]),
      ],
    });
    const both = await window.base.render(session(["a", "b"]));
    const onlyA = await window.base.render(session(["a"]));
    const onlyB = await window.base.render(session(["b"]));
    return {
      started: both.events
        .filter((event) => event.t === "source.started")
        .map((event) => event.source)
        // Both start in one block, and which report crosses first is the audio thread's business.
        .toSorted()
        .join(","),
      // The second window: past the lookahead, so every take is sounding in it.
      bothDb: both.fingerprint.rmsDb[1],
      aDb: onlyA.fingerprint.rmsDb[1],
      bDb: onlyB.fingerprint.rmsDb[1],
    };
  }, PARITY_RENDER_SECS);

  if (rendered.started !== "a,b") fail("both sources did not start in the render", rendered);
  if (!(rendered.bothDb - Math.max(rendered.aDb, rendered.bDb) > SUMMED_DB)) {
    fail("two sources did not sound together through the master", rendered);
  }
  report(
    `offline two sources summed through the master to ${rendered.bothDb.toFixed(1)}dB against ` +
      `${rendered.aDb.toFixed(1)}dB and ${rendered.bDb.toFixed(1)}dB alone`,
  );
};
