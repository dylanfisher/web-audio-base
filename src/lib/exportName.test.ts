import { describe, expect, it } from "vitest";

import {
  EXPORT_NAME_BASE,
  EXPORT_NAME_SEPARATOR,
  exportDateStamp,
  exportNameField,
  exportSourceName,
} from "./exportName";

/** One take, made at a minute that is not the minute this test runs in. */
const MADE = new Date(2026, 7, 22, 17, 19, 44);
/** The two fields every offered name opens with, however little the session has to say. */
const STAMP = `2026-08-22_${EXPORT_NAME_BASE}-1719`;

describe("exportDateStamp", () => {
  it("says the local day and the local minute, in characters a filesystem writes back", () => {
    expect(exportDateStamp(MADE)).toEqual({ day: "2026-08-22", minute: "1719" });
    // Padded on both halves, or January the ninth at 09:05 sorts between October and November.
    expect(exportDateStamp(new Date(2026, 0, 9, 9, 5))).toEqual({
      day: "2026-01-09",
      minute: "0905",
    });
  });

  it("separates two takes of one source taken a minute apart", () => {
    expect(exportSourceName("sine", new Date(2026, 7, 22, 17, 19))).not.toBe(
      exportSourceName("sine", new Date(2026, 7, 22, 17, 20)),
    );
  });
});

describe("exportNameField", () => {
  it("makes one word of a field, a hyphen wherever it held a space", () => {
    expect(exportNameField("Old Thicket")).toBe("Old-Thicket");
    // Already a word: idempotent, because a typed name is read back through this.
    expect(exportNameField("click-train")).toBe("click-train");
  });

  it("drops an apostrophe in any of the shapes it arrives in, rather than breaking a word on it", () => {
    expect(exportNameField("Don't Stop 'til You Get Enough")).toBe("Dont-Stop-til-You-Get-Enough");
    for (const mark of ["'", "‘", "’", "`", "´", "ʼ", "ʻ"]) {
      expect(exportNameField(`Don${mark}t Stop`)).toBe("Dont-Stop");
    }
  });

  it("composes a letter before deciding it is one", () => {
    // macOS hands back a picked file's name decomposed, where the accent is a combining mark.
    expect(exportNameField("Café Sessions".normalize("NFD"))).toBe("Café-Sessions");
    expect(exportNameField("Café".normalize("NFD"))).toBe(exportNameField("Café".normalize("NFC")));
  });

  it("lets nothing but letters, digits and the hyphen through, and never two hyphens in a row", () => {
    expect(exportNameField('A/C: "live?" <b> | 90%')).toBe("A-C-live-b-90");
    expect(exportNameField(`a${EXPORT_NAME_SEPARATOR}b`)).toBe("a-b");
    expect(exportNameField("...hidden...")).toBe("hidden");
    expect(exportNameField(" & ")).toBe("");
    expect(exportNameField("夏 の 音")).toBe("夏-の-音");
  });
});

describe("exportSourceName", () => {
  it("is the day, the app's own name with the minute, and what the source is made of", () => {
    expect(exportSourceName("Don't Stop 'til You Get Enough.mp3", MADE)).toBe(
      `${STAMP}_Dont-Stop-til-You-Get-Enough`,
    );
    expect(exportSourceName("sine", MADE)).toBe(`${STAMP}_sine`);
  });

  it("leaves a field that says nothing out rather than joining it empty", () => {
    expect(exportSourceName(null, MADE)).toBe(STAMP);
    expect(exportSourceName(".wav", MADE)).toBe(STAMP);
  });

  it("takes off the source's own extension, one of them, in whatever case it arrived", () => {
    expect(exportSourceName("birds.WAV", MADE)).toBe(`${STAMP}_birds`);
    expect(exportSourceName("birds.wav.mp3", MADE)).toBe(`${STAMP}_birds-wav`);
  });
});
