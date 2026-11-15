/**
 * The export door, without a browser: what an exported file is named, how long a take is and
 * where it begins, how long a session takes to settle, the commands a render replays, and what
 * the door refuses before it renders anything. What an export sounds like is checked by
 * ./scripts/smoke, against the real render.
 */
import { describe, expect, it } from "vitest";

import { EXPORT_NAME_BASE } from "@/lib/exportName";
import { SETTLE_FLOOR_SECS } from "@/lib/settle";
import { importedBlobId } from "@/lib/source";
import { sessionSnapshot } from "@/state/session";

import { manualClock } from "./clock";
import { silentEngine } from "./engineDouble";
import {
  defaultExportName,
  EXPORT_AUDIO_FILE,
  exportAudio,
  exportEnvelopes,
  exportFileName,
  EXPORT_MAX_SECS,
  exportTake,
  sessionSettleSecs,
} from "./exportAudio";
import { createInstrument } from "./facade";

/** An instrument holding source `a`, loaded with a tone. */
const loaded = () => {
  const instrument = createInstrument(manualClock(), () => silentEngine());
  instrument.send({ t: "source.add", source: "a", name: "A" });
  instrument.send({ t: "source.load", source: "a", ref: { gen: "sine", hz: 220 } });
  return instrument;
};

/** The settle of whatever an instrument holds, off the snapshot an export takes. */
const settle = (instrument: ReturnType<typeof loaded>) =>
  sessionSettleSecs(sessionSnapshot(instrument.state.getState()));

const lane = [
  { at: 0, value: 0 },
  { at: 1, value: 1 },
];

describe("exportFileName", () => {
  it("names the file from the typed name, a field being one word", () => {
    expect(exportFileName("Take One")).toBe("Take-One.wav");
  });

  it("takes off an extension that was typed, in whatever case, and only one", () => {
    expect(exportFileName("take.WAV")).toBe("take.wav");
    expect(exportFileName("take.mp3.wav")).toBe("take-mp3.wav");
  });

  it("cleans a name the filesystem will not take rather than refusing it", () => {
    expect(exportFileName('A/C: "live?" <b>\u0007 | 90%')).toBe("A-C-live-b-90.wav");
    expect(exportFileName("birds\u0000.wav")).toBe("birds.wav");
  });

  it("keeps the fields a typed name has and never two separators in a row", () => {
    expect(exportFileName("2026-08-24_base-1911_birds")).toBe("2026-08-24_base-1911_birds.wav");
    expect(exportFileName("a__b")).toBe("a_b.wav");
    expect(exportFileName("_a_")).toBe("a.wav");
  });

  it("falls back to the default rather than naming a file after nothing or a device", () => {
    for (const typed of ["   ", "", ".wav", "///", "con", "NUL", "com1"]) {
      expect(exportFileName(typed)).toBe(`${EXPORT_AUDIO_FILE.base}.wav`);
    }
    expect(exportFileName("second con")).toBe("second-con.wav");
  });

  it("keeps a name short enough for a filesystem, cut between characters and not on a mark", () => {
    const long = exportFileName("a".repeat(500));
    expect(long.length).toBeLessThanOrEqual(96 + EXPORT_AUDIO_FILE.extension.length);
    const astral = exportFileName("𠀀".repeat(200)).slice(0, -EXPORT_AUDIO_FILE.extension.length);
    expect(new TextEncoder().encode(astral).length).toBeLessThanOrEqual(96);
    expect(astral.endsWith("𠀀")).toBe(true);
    expect(exportFileName(`${"a".repeat(95)}_bb`)).toBe(`${"a".repeat(95)}.wav`);
  });
});

describe("defaultExportName", () => {
  const when = new Date(2026, 7, 22, 17, 19);

  it("says what the active source is made of: its generator, or the file it was imported as", () => {
    const instrument = loaded();
    expect(defaultExportName(instrument.state.getState(), when)).toBe(
      `2026-08-22_${EXPORT_NAME_BASE}-1719_sine`,
    );
    const blob = importedBlobId("Birds at Dawn.flac", "uid");
    instrument.send({ t: "source.add", source: "b", name: "B" });
    const state = instrument.state.getState();
    const imported = {
      ...state,
      activeSource: "b",
      sources: { ...state.sources, b: { ...state.sources.b!, source: { blobId: blob } } },
    };
    expect(defaultExportName(imported, when)).toBe(
      `2026-08-22_${EXPORT_NAME_BASE}-1719_Birds-at-Dawn`,
    );
  });

  it("says when, and nothing else, for a session that holds no source", () => {
    const empty = createInstrument(manualClock()).state.getState();
    expect(defaultExportName(empty, when)).toBe(`2026-08-22_${EXPORT_NAME_BASE}-1719`);
  });
});

describe("exportAudio", () => {
  const spec = {
    name: "take",
    secs: 1,
    backSecs: 0,
    fromStart: false,
    fadeInSecs: 0,
    fadeOutSecs: 0,
  };

  it("refuses a length no render should be started for", async () => {
    for (const secs of [0, Number.NaN, EXPORT_MAX_SECS + 1]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is its own case, in order
      await expect(exportAudio(loaded(), { ...spec, secs })).rejects.toThrow(/an export is/u);
    }
  });

  it("refuses a take that does not say where it begins, or whether from the start", async () => {
    const unsaid = { ...spec };
    Reflect.deleteProperty(unsaid, "fromStart");
    await expect(exportAudio(loaded(), unsaid)).rejects.toThrow(/says where it begins/u);
    for (const backSecs of [Number.NaN, EXPORT_MAX_SECS + 1, -(EXPORT_MAX_SECS + 1)]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is its own case, in order
      await expect(exportAudio(loaded(), { ...spec, backSecs })).rejects.toThrow(/begins within/u);
    }
  });
});

// One `it` per place a take can be asked to begin; the length is how many there are.
// oxlint-disable-next-line max-lines-per-function
describe("where a take begins", () => {
  it("warms the whole performance for a take from where the ear is", () => {
    expect(exportTake(90, { backSecs: 0, secs: 30, fromStart: false })).toEqual({
      beginsSecs: 90,
      warmSecs: 90,
      secs: 30,
      clamped: false,
    });
  });

  it("takes the whole run from its beginning, whatever the offset says", () => {
    const fromStart = exportTake(90, { backSecs: 12, secs: 30, fromStart: true });
    expect(fromStart).toEqual({ beginsSecs: 0, warmSecs: 0, secs: 30, clamped: false });
    expect(fromStart).toEqual(exportTake(90, { backSecs: 90, secs: 30, fromStart: false }));
  });

  it("runs on past the ear for a take the offset puts in front of it, settling like one at it", () => {
    expect(exportTake(90, { backSecs: -30, secs: 30, fromStart: false }, 8)).toEqual({
      beginsSecs: 120,
      warmSecs: 8,
      secs: 30,
      clamped: false,
    });
  });

  it("renders the whole warm-up in front of a lookback, never a shortened one", () => {
    expect(exportTake(1800, { backSecs: 30, secs: 30, fromStart: false }, 8)).toEqual({
      beginsSecs: 1770,
      warmSecs: 1770,
      secs: 30,
      clamped: false,
    });
    expect(exportTake(90, { backSecs: 500, secs: 30, fromStart: false }).warmSecs).toBe(0);
  });

  it("warms only as long as the session has to settle, however old the performance is", () => {
    expect(exportTake(1800, { backSecs: 0, secs: 30, fromStart: false }, 8).warmSecs).toBe(8);
    expect(exportTake(3, { backSecs: 0, secs: 30, fromStart: false }, 8).warmSecs).toBe(3);
    expect(
      exportTake(1800, { backSecs: 0, secs: 30, fromStart: false }, Number.POSITIVE_INFINITY)
        .warmSecs,
    ).toBe(1800);
  });

  it("clamps the warm-up and the take together at the cap, and says it clamped", () => {
    const older = exportTake(EXPORT_MAX_SECS * 2, { backSecs: 0, secs: 30, fromStart: false });
    expect(older).toEqual({
      beginsSecs: EXPORT_MAX_SECS - 30,
      warmSecs: EXPORT_MAX_SECS - 30,
      secs: 30,
      clamped: true,
    });
  });
});

describe("how long a session has to settle", () => {
  it("is the floor for a session whose racks remember nothing", () => {
    const instrument = loaded();
    expect(settle(instrument)).toBe(SETTLE_FLOOR_SECS);
    instrument.send({ t: "effect.add", source: "a", id: "t", effect: "trim" });
    instrument.send({ t: "effect.add", source: null, id: "m", effect: "trim" });
    expect(settle(instrument)).toBe(SETTLE_FLOOR_SECS);
  });

  it("is everything for a lane anywhere, because a lane's phase is a function of its age", () => {
    for (const [source, instance] of [
      ["a", undefined],
      ["a", "t"],
      [null, "m"],
    ] as const) {
      const instrument = loaded();
      instrument.send({ t: "effect.add", source: "a", id: "t", effect: "trim" });
      instrument.send({ t: "effect.add", source: null, id: "m", effect: "trim" });
      const param = instance === undefined ? "source.gain" : "trim.gain";
      instrument.send({
        t: "automation.set",
        source,
        ...(instance === undefined ? {} : { instance }),
        param,
        points: lane,
      });
      expect(settle(instrument)).toBe(Number.POSITIVE_INFINITY);
    }
  });

  it("ignores a lane on a bypassed instance, which hears nothing", () => {
    const instrument = loaded();
    instrument.send({ t: "effect.add", source: "a", id: "t", effect: "trim" });
    instrument.send({
      t: "automation.set",
      source: "a",
      instance: "t",
      param: "trim.gain",
      points: lane,
    });
    instrument.send({ t: "effect.bypass", source: "a", instance: "t", bypassed: true });
    expect(settle(instrument)).toBe(SETTLE_FLOOR_SECS);
  });
});

describe("exportEnvelopes", () => {
  it("rebuilds the session the way a reload does, then starts every loaded source", () => {
    const instrument = loaded();
    instrument.send({ t: "source.add", source: "b", name: "B" });
    const envelopes = exportEnvelopes(sessionSnapshot(instrument.state.getState()));
    expect(envelopes.some((cmd) => cmd.t === "source.add" && cmd.source === "a")).toBe(true);
    expect(envelopes.some((cmd) => cmd.t === "source.load" && cmd.source === "a")).toBe(true);
    // Source b holds nothing, and a play of it would be refused. Plays come last, once the
    // sources and racks they play through exist.
    expect(envelopes.filter((cmd) => cmd.t === "source.play")).toEqual([
      { t: "source.play", source: "a" },
    ]);
    expect(envelopes.at(-1)).toEqual({ t: "source.play", source: "a" });
  });
});
