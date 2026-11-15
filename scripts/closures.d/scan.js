/**
 * @role The closure scan itself, with no file system: what a script hands the page, and which of
 *   its imports a page closure reads. ../closures walks scripts/ and reports what this finds.
 */
// Over the soft cap: one scanner, a masker and a scope walk over the same masked text, and split
// they would hand that text and its offsets between files with one caller each.
// oxlint-disable max-lines
/**
 * Methods whose argument runs in the page, with the position of that argument.
 * @type {Record<string, number>}
 */
const ENTRY_POINTS = {
  evaluate: 0,
  evaluateHandle: 0,
  waitForFunction: 0,
  addInitScript: 0,
  evaluateOnNewDocument: 0,
  $eval: 1,
  $$eval: 1,
};
const ENTRY_NAMES = Object.keys(ENTRY_POINTS)
  .map((name) => name.replaceAll("$", "\\$"))
  .join("|");
const entryCall = () => new RegExp(`\\.(${ENTRY_NAMES})\\s*\\(`, "gu");

/**
 * The names this module's imports bind. `import x, { a, b as c } from` binds x, a and c. The local
 * name is what a closure body would spell, so `as` takes the right-hand side.
 */
/** @type {(text: string) => Set<string>} */
const importedNames = (text) => {
  /** @type {Set<string>} */
  const names = new Set();
  for (const match of text.matchAll(/^import\s+([^;]+?)\s+from\s+["'][^"']+["']/gmu)) {
    const clause = match[1];
    const braces = clause.match(/\{([^}]*)\}/u);
    if (braces) {
      for (const part of braces[1].split(",")) {
        const name = part
          .trim()
          .split(/\s+as\s+/u)
          .pop()
          ?.trim();
        if (name !== undefined && name !== "") names.add(name);
      }
    }
    const bare = clause
      .replace(/\{[^}]*\}/u, "")
      .replaceAll(/^\s*,|,\s*$/gu, "")
      .trim();
    for (const part of bare.split(",")) {
      const name = part.trim().replace(/^\*\s+as\s+/u, "");
      if (name && /^[A-Za-z_$][\w$]*$/u.test(name)) names.add(name);
    }
  }
  return names;
};

// Where an expression may start, so a `/` there opens a regex literal rather than dividing.
const REGEX_AFTER = /[(,=:[!&|?{};*%<>~^]$/u;
const KEYWORD_AFTER = /\b(?:return|typeof|case|in|of|void|delete|throw|yield|await|else|do)$/u;

/**
 * A same-length copy of the source with comments, string contents and regex bodies blanked to
 * spaces (newlines kept, so indices and line numbers match the original). A template's text is
 * blanked but each `${…}` body stays as code, wrapped in parens. A regex is told from a division
 * by what precedes the slash; one that never closes on its line is taken as a division.
 */
/** @type {(text: string) => string} */
// One masker: its scanners write into one output buffer and call each other at shared positions,
// and split they would take both as arguments from their one caller.
// oxlint-disable-next-line max-lines-per-function
const mask = (text) => {
  const out = text.split("");
  const len = text.length;
  /** @type {(from: number, to: number) => void} */
  const blank = (from, to) => {
    for (let k = from; k < Math.min(to, len); k++) if (out[k] !== "\n") out[k] = " ";
  };
  /** @type {(i: number) => boolean} */
  const regexMayStart = (i) => {
    const before = out
      .slice(Math.max(0, i - 12), i)
      .join("")
      .trimEnd();
    return before === "" || REGEX_AFTER.test(before) || KEYWORD_AFTER.test(before);
  };
  // Code from `start` to the end, or, nested in a template, to the `}` closing its interpolation.
  /** @type {(start: number, nested: boolean) => number} */
  // One loop over one index: each branch is one kind of token, and each advances the same `i`.
  // oxlint-disable-next-line max-lines-per-function
  const code = (start, nested) => {
    let depth = 0;
    let i = start;
    while (i < len) {
      const c = text[i];
      const next = text[i + 1];
      if (c === "/" && next === "/") {
        const end = text.indexOf("\n", i);
        const stop = end === -1 ? len : end;
        blank(i, stop);
        i = stop;
        continue;
      }
      if (c === "/" && next === "*") {
        const end = text.indexOf("*/", i + 2);
        const stop = end === -1 ? len : end + 2;
        blank(i, stop);
        i = stop;
        continue;
      }
      if (c === '"' || c === "'") {
        let j = i + 1;
        while (j < len && text[j] !== c && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
        blank(i + 1, j);
        i = j + 1;
        continue;
      }
      if (c === "`") {
        i = template(i);
        continue;
      }
      if (c === "/" && regexMayStart(i)) {
        let j = i + 1;
        let inClass = false;
        while (j < len && text[j] !== "\n" && (inClass || text[j] !== "/")) {
          if (text[j] === "\\") j++;
          else if (text[j] === "[") inClass = true;
          else if (text[j] === "]") inClass = false;
          j++;
        }
        if (text[j] === "/") {
          blank(i + 1, j);
          i = j + 1;
          continue;
        }
      }
      if (c === "{") depth++;
      else if (c === "}") {
        if (nested && depth === 0) return i;
        depth--;
      }
      i++;
    }
    return i;
  };
  /** @type {(open: number) => number} */
  const template = (open) => {
    let i = open + 1;
    while (i < len && text[i] !== "`") {
      if (text[i] === "\\") {
        blank(i, i + 2);
        i += 2;
      } else if (text[i] === "$" && text[i + 1] === "{") {
        out[i] = " ";
        out[i + 1] = "(";
        const end = code(i + 2, true);
        if (end < len) out[end] = ")";
        i = end + 1;
      } else {
        blank(i, i + 1);
        i++;
      }
    }
    return i + 1;
  };
  code(0, false);
  return out.join("");
};

/**
 * From the open paren of a call, the source span of its argument at `index`. Scans balanced over
 * masked text, so only real brackets and commas count. Null when the call never balances or has
 * too few arguments.
 */
/** @type {(masked: string, open: number, index: number) => string | null} */
const argumentAt = (masked, open, index) => {
  let depth = 0;
  let argument = 0;
  let from = open + 1;
  for (let i = open; i < masked.length; i++) {
    const c = masked[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) return argument === index ? masked.slice(from, i) : null;
    } else if (c === "," && depth === 1) {
      if (argument === index) return masked.slice(from, i);
      argument++;
      from = i + 1;
    }
  }
  return null;
};

const OPENERS = "([{";
const CLOSERS = ")]}";

/** The index of the bracket that closes the one opened at `open`, or -1 when none does. */
/** @type {(s: string, open: number) => number} */
const closing = (s, open) => {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (OPENERS.includes(s[i])) depth++;
    else if (CLOSERS.includes(s[i])) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
};

/** The index of the `(` that the `)` at `close` closes, scanning back, or -1 when none does. */
/** @type {(s: string, close: number) => number} */
const openingParen = (s, close) => {
  let depth = 0;
  for (let i = close; i >= 0; i--) {
    if (s[i] === ")") depth++;
    else if (s[i] === "(") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
};

/** Where an expression starting at `from` ends: at the comma, semicolon or closer of its depth. */
/** @type {(s: string, from: number) => number} */
const expressionEnd = (s, from) => {
  let depth = 0;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (OPENERS.includes(c)) depth++;
    else if (CLOSERS.includes(c)) {
      if (depth === 0) return i;
      depth--;
    } else if ((c === "," || c === ";") && depth === 0) return i;
  }
  return s.length;
};

/** Where a body that begins after `from` ends: its block's closing brace, or its expression's end. */
/** @type {(s: string, from: number) => number} */
const bodyEnd = (s, from) => {
  let i = from;
  while (i < s.length && /\s/u.test(s[i])) i++;
  if (s[i] !== "{") return expressionEnd(s, i);
  const end = closing(s, i);
  return end === -1 ? s.length : end;
};

/** The span of the innermost block around `at`, or the whole closure when no block holds it. */
/** @type {(s: string, at: number) => { from: number, to: number }} */
const blockAround = (s, at) => {
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    if (CLOSERS.includes(s[i])) depth++;
    else if (OPENERS.includes(s[i])) {
      if (depth > 0) depth--;
      else if (s[i] === "{") {
        const end = closing(s, i);
        return { from: i, to: end === -1 ? s.length : end };
      }
    }
  }
  return { from: 0, to: s.length };
};

/**
 * Every identifier a span spells as a read, with where it stands, skipping property names after a
 * dot and object-literal keys (an identifier after `{` or `,` and before `:`). A shorthand
 * `{ peaks }` is a read and is kept, and so is a spread: its last dot is not a member access.
 */
/** @type {(span: string) => { name: string, at: number }[]} */
const occurrences = (span) => {
  /** @type {{ name: string, at: number }[]} */
  const found = [];
  for (const match of span.matchAll(/(\.\s*)?\b([A-Za-z_$][\w$]*)\b/gu)) {
    if (match[1] && span[match.index - 1] !== ".") continue;
    const before = span.slice(0, match.index).trimEnd().slice(-1);
    const after = span.slice(match.index + match[0].length).trimStart()[0];
    if ((before === "{" || before === ",") && after === ":") continue;
    found.push({ name: match[2], at: match.index + match[0].length - match[2].length });
  }
  return found;
};

/**
 * The names a binding pattern binds: a parameter list or a declarator's head. A default is a read
 * of whatever it names, never a binding, so each one is blanked to the comma or closer that ends
 * it before the names are taken.
 */
/** @type {(pattern: string) => string[]} */
const patternNames = (pattern) => {
  const out = pattern.split("");
  for (let i = 0; i < out.length; i++) {
    if (out[i] !== "=" || "=>".includes(pattern[i + 1]) || "=!<>".includes(pattern[i - 1])) {
      continue;
    }
    const end = expressionEnd(pattern, i + 1);
    for (let k = i; k < end; k++) out[k] = " ";
    i = end - 1;
  }
  return occurrences(out.join("")).map(({ name }) => name);
};

/** Each declarator a `const`, `let` or `var` starting at `from` binds, initializers skipped. */
/** @type {(s: string, from: number) => string[]} */
const declared = (s, from) => {
  /** @type {string[]} */
  const names = [];
  let i = from;
  for (;;) {
    while (i < s.length && /\s/u.test(s[i])) i++;
    let end;
    if (s[i] === "{" || s[i] === "[") {
      end = closing(s, i) + 1;
      if (end === 0) return names;
    } else {
      const name = /^[A-Za-z_$][\w$]*/u.exec(s.slice(i));
      if (name === null) return names;
      end = i + name[0].length;
    }
    names.push(...patternNames(s.slice(i, end)));
    i = end;
    while (i < s.length && /\s/u.test(s[i])) i++;
    if (s[i] === "=") i = expressionEnd(s, i + 1);
    if (s[i] !== ",") return names;
    i++;
  }
};

/**
 * Every name the closure binds for itself, each with the span it is bound over: a parameter over
 * its own function, a declaration over its block (a `for` head's over its loop), and a function or
 * class name over the block it is declared in. A read is fine only inside a span binding its name,
 * which is how a parameter named after an import brings a constant in through evaluate's second
 * argument without hiding a read of the import elsewhere in the same closure.
 */
/** @type {(bare: string) => { name: string, from: number, to: number }[]} */
const bindingsIn = (bare) => {
  /** @type {{ name: string, from: number, to: number }[]} */
  const bound = [];
  /** @type {(names: string[], from: number, to: number) => void} */
  const bind = (names, from, to) => {
    for (const name of names) bound.push({ name, from, to });
  };
  // Walk back from each arrow: either a balanced (…) group or one bare identifier.
  for (const arrow of [...bare.matchAll(/=>/gu)].map((m) => m.index)) {
    let i = arrow - 1;
    while (i >= 0 && /\s/u.test(bare[i])) i--;
    const to = bodyEnd(bare, arrow + 2);
    if (bare[i] === ")") {
      const open = openingParen(bare, i);
      if (open < 0) continue;
      bind(patternNames(bare.slice(open, arrow)), open, to);
    } else {
      const single = bare.slice(0, i + 1).match(/([A-Za-z_$][\w$]*)\s*$/u);
      if (single) bind([single[1]], single.index, to);
    }
  }
  // `function (a, b)` has no arrow; neither does `catch (err)`.
  for (const match of bare.matchAll(/\b(?:function\s*\*?\s*[\w$]*|catch)\s*\(/gu)) {
    const open = match.index + match[0].length - 1;
    const close = closing(bare, open);
    if (close === -1) continue;
    bind(patternNames(bare.slice(open, close + 1)), match.index, bodyEnd(bare, close + 1));
  }
  for (const match of bare.matchAll(/\b(?:const|let|var)\s+/gu)) {
    const names = declared(bare, match.index + match[0].length);
    const head = /\bfor\s*(?:await\s*)?\(\s*$/u.exec(bare.slice(0, match.index));
    if (head === null) {
      const { from, to } = blockAround(bare, match.index);
      bind(names, from, to);
      continue;
    }
    const open = bare.lastIndexOf("(", match.index);
    const close = closing(bare, open);
    bind(names, open, close === -1 ? bare.length : bodyEnd(bare, close + 1));
  }
  for (const match of bare.matchAll(/\b(?:function|class)\s+([A-Za-z_$][\w$]*)/gu)) {
    const { from, to } = blockAround(bare, match.index);
    bind([match[1]], from, to);
  }
  return bound;
};

/** Each import the closure `bare` reads outside every span that binds the name, once each. */
/** @type {(bare: string, imported: Set<string>) => Set<string>} */
const unboundReads = (bare, imported) => {
  const bound = bindingsIn(bare);
  /** @type {Set<string>} */
  const reached = new Set();
  for (const { name, at } of occurrences(bare)) {
    if (!imported.has(name) || reached.has(name)) continue;
    if (!bound.some((b) => b.name === name && b.from <= at && at <= b.to)) reached.add(name);
  }
  return reached;
};

/** @type {(text: string, index: number) => number} */
const lineOf = (text, index) => text.slice(0, index).split("\n").length;

/**
 * What one script hands the page: how many closures were scanned, each import one of them reads,
 * each call whose closure argument does not balance, and whether the file names an entry point
 * outside a comment yet yielded no closure, which is the scanner missing rather than a clean file.
 */
/** @type {(text: string) => { closures: number, bad: { line: number, name: string }[], broken: { line: number, method: string }[], missed: boolean }} */
export const scanSource = (text) => {
  const imported = importedNames(text);
  const masked = mask(text);
  /** @type {{ line: number, name: string }[]} */
  const bad = [];
  /** @type {{ line: number, method: string }[]} */
  const broken = [];
  let closures = 0;
  for (const match of masked.matchAll(entryCall())) {
    const open = match.index + match[0].length - 1;
    const line = lineOf(text, open);
    const bare = argumentAt(masked, open, ENTRY_POINTS[match[1]]);
    if (bare === null) {
      broken.push({ line, method: match[1] });
      continue;
    }
    closures++;
    for (const name of unboundReads(bare, imported)) bad.push({ line, name });
  }
  // Cross-check on the raw text with whole comment lines dropped: a call there that the masked
  // scan never saw means the masker swallowed it.
  const crude = text
    .split("\n")
    .filter((l) => !/^\s*(?:\/\/|\/\*|\*)/u.test(l))
    .join("\n");
  const missed =
    closures === 0 && new RegExp(`(?<!\\\\)\\.(${ENTRY_NAMES})\\s*\\(`, "u").test(crude);
  return { closures, bad, broken, missed };
};
