import { describe, expect, it } from "vitest";

import { scanSource } from "./scan.js";

// The entry point is spliced in rather than written out: this file is itself one of the scripts
// the scan reads, and a call spelled whole inside a string here would read as a closure missed.
const EVALUATE = "evaluate";
const IMPORT = 'import { GEN, other } from "../src/lib/waveform.ts";\n';
const script = (body, method = EVALUATE) => `${IMPORT}await page.${method}(${body});\n`;
/** @type {(body: string, method?: string) => string[]} */
const reads = (body, method) => scanSource(script(body, method)).bad.map(({ name }) => name);

// One flat list of the scanner's pinned cases: the length is how many are pinned, not logic.
// oxlint-disable-next-line max-lines-per-function
describe("scanSource", () => {
  it("names an import a closure reads", () => {
    expect(reads("() => GEN")).toEqual(["GEN"]);
  });

  it("passes an import handed over as evaluate's second argument", () => {
    expect(reads("(GEN) => GEN, GEN")).toEqual([]);
  });

  it("reads past property names, object keys, strings and comments", () => {
    expect(reads('() => ({ GEN: window.GEN, at: "GEN" /* GEN */ })')).toEqual([]);
  });

  it("scans the second argument of $eval, whose first is a selector", () => {
    expect(reads('"canvas", () => GEN', "$eval")).toEqual(["GEN"]);
  });

  it("reads a spread as a read, not as a member access", () => {
    expect(reads("() => [...GEN]")).toEqual(["GEN"]);
  });

  it("reads a parameter's default as a read, not as a binding", () => {
    expect(reads("(a = GEN) => a")).toEqual(["GEN"]);
    expect(reads("({ a = GEN }) => a")).toEqual(["GEN"]);
  });

  it("scopes a nested function's parameter to that function", () => {
    expect(reads("() => { const f = (GEN) => GEN; return GEN; }")).toEqual(["GEN"]);
    expect(reads("() => [(GEN) => GEN, GEN]")).toEqual(["GEN"]);
  });

  it("scopes a declaration to its block", () => {
    expect(reads("() => { { const GEN = 1; } return GEN; }")).toEqual(["GEN"]);
    expect(reads("() => { const GEN = 1; return GEN; }")).toEqual([]);
  });

  it("reads what a for-of walks, binding only its loop variable", () => {
    expect(reads("() => { for (const x of GEN) x; }")).toEqual(["GEN"]);
    expect(reads("() => { for (const GEN of other) GEN; }")).toEqual(["other"]);
  });

  it("reads a declaration's initializer, binding only its name", () => {
    expect(reads("() => { const a = 1, b = GEN; return a + b; }")).toEqual(["GEN"]);
  });

  it("reports a call whose closure never balances", () => {
    expect(scanSource(`${IMPORT}page.${EVALUATE}(() => {`).broken).toHaveLength(1);
  });

  it("reports an entry point the masker swallowed as a miss", () => {
    // A slash after `[` opens a regex literal, so this one runs to the next slash on its line.
    const text = `${IMPORT}const odd = [/, page.${EVALUATE}(() => GEN), /];\n`;
    expect(scanSource(text)).toMatchObject({ closures: 0, missed: true });
  });
});
