import { describe, expect, it } from "vitest";

import {
  assertBlobId,
  assertSourceRef,
  genOf,
  importedBlobId,
  importedFileName,
  isBlobSource,
  isGenSource,
} from "./source";

const UID = "6f1c2a9e-3b4d-4e8f-9a01-2c3d4e5f6a7b";
const OTHER_UID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

describe("the durable shape of a source", () => {
  it("takes a generator's frequency and a blob's id, and refuses a mixture of the two", () => {
    expect(() => {
      assertSourceRef({ blobId: "abc" });
    }).not.toThrow();
    expect(() => {
      assertSourceRef({ gen: "sine", hz: 440.25 });
    }).not.toThrow();
    expect(() => {
      assertSourceRef({ gen: "noise" });
    }).not.toThrow();
    expect(() => {
      assertSourceRef({ blobId: "abc", gen: "sine" });
    }).toThrow(/mixes blob and generator/u);
    expect(() => {
      assertSourceRef({ gen: "shepard" });
    }).toThrow(/gen is unknown/u);
  });

  it("refuses a blob id that is not durable text and a frequency that is not one", () => {
    expect(() => {
      assertSourceRef({ blobId: "" });
    }).toThrow(/source\.blobId/u);
    expect(() => {
      assertSourceRef({ gen: "sine", hz: -1 });
    }).toThrow(/hz is not a frequency/u);
    expect(() => {
      assertSourceRef({ gen: "sine", hz: "440" });
    }).toThrow(/hz is not a frequency/u);
    expect(() => {
      assertSourceRef(null, "load.source");
    }).toThrow(/load\.source is not a source/u);
  });

  it("refuses a generator that carries a length: a generated source is one fixed length", () => {
    expect(() => {
      assertSourceRef({ gen: "sine", secs: 2 });
    }).toThrow(/not a generator source/u);
    expect(() => {
      assertSourceRef({ gen: "sine", hz: 220, secs: 2 });
    }).toThrow(/not a generator source/u);
  });
});

describe("the two halves of a source", () => {
  it("narrows to one or the other", () => {
    expect(isBlobSource({ blobId: "abc" })).toBe(true);
    expect(isGenSource({ blobId: "abc" })).toBe(false);
    expect(isGenSource({ gen: "sine" })).toBe(true);
    expect(genOf({ gen: "sine", hz: 220 })).toEqual({ gen: "sine", hz: 220 });
    expect(genOf({ blobId: "abc" })).toBeNull();
    expect(genOf(null)).toBeNull();
  });
});

describe("the name an imported blob carries", () => {
  it("hands back the file it was minted from", () => {
    expect(importedFileName(importedBlobId("birds.wav", UID))).toBe("birds.wav");
  });

  it("says nothing for an id no import minted", () => {
    expect(importedFileName(UID)).toBeNull();
    expect(importedFileName("take-1")).toBeNull();
    expect(importedFileName("import:")).toBeNull();
  });

  it("is two ids for one file imported twice", () => {
    expect(importedBlobId("birds.wav", UID)).not.toBe(importedBlobId("birds.wav", OTHER_UID));
  });

  it("stays a durable id whatever the file was called", () => {
    const long = importedBlobId(`${"unreasonably long field recording".repeat(4)}.wav`, UID);
    expect(() => {
      assertBlobId(long, "blobId");
    }).not.toThrow();
    // Truncated rather than refused: the name is a description, and the id is what has a limit.
    expect(importedFileName(long)?.startsWith("unreasonably long")).toBe(true);
  });
});
