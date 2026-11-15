/**
 * @role The comparison half of ./scripts/profile: which numbers moved, which way, and whether the
 *   move is worth reading. Nothing here prints or exits; it returns lines, so the arithmetic that
 *   decides what turns red is tested without a browser (0017).
 */

/**
 * @typedef {{ key: string, label: string, better: "higher" | "lower", tolerance: number,
 *   stable: boolean, format: (value: number) => string }} Metric
 * @typedef {{ metrics: Record<string, unknown>, accepted?: string, sha?: string | null }} Run
 * @typedef {{ ok: (text: unknown) => string, bad: (text: unknown) => string,
 *   dim: (text: unknown) => string, bold: (text: unknown) => string }} Brush
 * @typedef {{ metric: Metric, verdict: "unknown" } | { metric: Metric, verdict: "worse" | "better" |
 *   "steady", value: number, seen: number[], middle: number, low: number, high: number,
 *   drift: number }} Judged
 */

/** How many past runs a comparison reads: enough to see a trend, few enough to forget a machine. */
export const WINDOW = 10;
/** Below this many past runs a median is one run's opinion, so the comparison says so and stops. */
const MIN_HISTORY = 3;

/**
 * The metrics a comparison speaks about, most trustworthy first. The stable ones run the same code
 * on the same input every time, so a move there is a move in the code. The rest share a machine
 * with the compositor, the collector and a null audio sink, so a move there is a question. Each
 * `tolerance` is how far from the median a run outside the band must drift to be worth a word, and
 * it is looser for the noisy half.
 */
/** @type {readonly Metric[]} */
export const TRACKED = [
  {
    key: "realtimeFactor",
    label: "realtime factor",
    better: "higher",
    tolerance: 0.15,
    stable: true,
    format: (value) => `${value.toFixed(1)}x`,
  },
  {
    key: "loadedFactor",
    label: "loaded factor",
    better: "higher",
    tolerance: 0.05,
    stable: true,
    format: (value) => `${value.toFixed(1)}x`,
  },
  {
    key: "churnMs",
    label: "churn wall clock",
    better: "lower",
    tolerance: 0.1,
    stable: true,
    format: (value) => `${value.toFixed(0)}ms`,
  },
  {
    key: "framePct95",
    label: "frame p95",
    better: "lower",
    tolerance: 0.25,
    stable: false,
    format: (value) => `${value.toFixed(1)}ms`,
  },
  {
    key: "heapDeltaMb",
    label: "heap delta",
    better: "lower",
    tolerance: 0.25,
    stable: false,
    format: (value) => `${value.toFixed(2)} MB`,
  },
  {
    key: "longestTaskMs",
    label: "longest task",
    better: "lower",
    tolerance: 0.25,
    stable: false,
    format: (value) => `${value.toFixed(0)}ms`,
  },
];

/**
 * The gate's vocabulary: green ✓, red ✗, dim for asides, bold for headings. Whether to paint is
 * the caller's decision, so this stays a pure function of its arguments.
 */
/** @type {(enabled: boolean) => Brush} */
export const paint = (enabled) => {
  const wrap = (code) => (text) => (enabled ? `\u001B[${code}m${text}\u001B[0m` : String(text));
  return { ok: wrap(32), bad: wrap(31), dim: wrap(2), bold: wrap(1) };
};

/** Whether stdout carries escape codes: NO_COLOR wins, FORCE_COLOR overrides a pipe, a pipe is plain. */
/** @type {(env: Record<string, string | undefined>, stream: { isTTY?: boolean }) => boolean} */
export const wantsColour = (env, stream) => {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "") return true;
  return stream.isTTY === true;
};

const BLOCKS = "▁▂▃▄▅▆▇█";
/** How many cells a sparkline gets: about a window's worth, narrow enough to sit in a row. */
const SPARK_CELLS = 8;

/**
 * The window as one glyph per run, oldest first, scaled between its own extremes: which way the
 * last runs have been walking, which a band cannot show. A flat window is drawn flat.
 */
/** @type {(values: number[], cells?: number) => string} */
export const sparkline = (values, cells = SPARK_CELLS) => {
  const recent = values.slice(-cells);
  if (recent.length === 0) return "";
  const low = Math.min(...recent);
  const high = Math.max(...recent);
  if (high === low) return BLOCKS[3].repeat(recent.length);
  return recent
    .map((value) => BLOCKS[Math.round(((value - low) / (high - low)) * (BLOCKS.length - 1))])
    .join("");
};

/** @type {(values: number[]) => number} */
const median = (values) => {
  // The lint's library, like src/'s ES2022, has no toSorted; the spread is fresh, so sorting it
  // cannot mutate a caller's value.
  // oxlint-disable-next-line unicorn/no-array-sort
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/**
 * Where this run sits against the ones before it. A metric is worse only when it is outside every
 * recorded run and past its tolerance from the median: outside the band alone fires constantly on
 * a small history, and the tolerance alone fires on a metric that has always been wide. The band
 * drops its own extremes once there are five runs to spare, because one unlucky run would widen it
 * for the next ten and quietly turn the detector off.
 */
/** @type {(value: number, seen: number[], metric: Metric) => { verdict: "worse" | "better" | "steady", middle: number, low: number, high: number, drift: number }} */
export const judge = (value, seen, metric) => {
  // As in `median`: a fresh copy, because there is no toSorted here.
  // oxlint-disable-next-line unicorn/no-array-sort
  const ranked = [...seen].sort((a, b) => a - b);
  const band = ranked.length >= 5 ? ranked.slice(1, -1) : ranked;
  const middle = median(seen);
  const low = band[0];
  const high = band.at(-1);
  const worse = metric.better === "higher" ? value < low : value > high;
  const drift = middle === 0 ? 0 : Math.abs(value - middle) / Math.abs(middle);
  const better = metric.better === "higher" ? value > high : value < low;
  const verdict = worse && drift > metric.tolerance ? "worse" : better ? "better" : "steady";
  return { verdict, middle, low, high, drift };
};

/** The move against the median, signed, in percent, with a true minus sign. */
/** @type {(value: number, middle: number) => string} */
const delta = (value, middle) => {
  if (middle === 0) return "—";
  const percent = ((value - middle) / Math.abs(middle)) * 100;
  const rounded = Math.abs(percent) < 10 ? percent.toFixed(1) : percent.toFixed(0);
  return `${percent > 0 ? "+" : percent < 0 ? "−" : ""}${rounded.replace("-", "")}%`;
};

const ICON = { worse: "✗", better: "✓", steady: "·" };

const LABEL_WIDTH = Math.max(...TRACKED.map((metric) => metric.label.length));

/** Every tracked metric read against the window, in TRACKED's order. */
/** @type {(record: Run, past: Run[]) => Judged[]} */
const judgeAll = (record, past) =>
  TRACKED.map((metric) => {
    const value = record.metrics[metric.key];
    const seen = past
      .map((run) => run.metrics[metric.key])
      .filter((one) => typeof one === "number");
    if (value === null || value === undefined || seen.length < MIN_HISTORY) {
      return { metric, verdict: "unknown" };
    }
    return { metric, value, seen, ...judge(value, seen, metric) };
  });

/** @type {(ones: Judged[]) => string} */
const named = (ones) => ones.map((one) => one.metric.label).join(", ");

/**
 * The last line the profiler prints, and usually the only one read. Red only when a stable metric
 * regressed, yellow when only the half that shares the machine moved, so red keeps meaning the
 * code. It judges nothing that exits non-zero.
 */
/** @type {(record: Run, past: Run[], options: { cycles: number, colour: boolean }) => string} */
export const verdictLine = (record, past, { cycles, colour }) => {
  const { ok, bad, dim } = paint(colour);
  if (past.length < MIN_HISTORY) {
    return `🟡 ${dim(`no verdict — ${past.length} of ${MIN_HISTORY} runs recorded at ${cycles} cycles`)}`;
  }
  const judged = judgeAll(record, past);
  const worse = judged.filter((one) => one.verdict === "worse");
  if (worse.some((one) => one.metric.stable)) {
    return `🔴 ${bad("bad")} — ${named(worse)} regressed. Re-run, then bisect from the sha in the history.`;
  }
  if (worse.length > 0) {
    return `🟡 ${dim(`unsure — ${named(worse)} moved, and that half shares the machine. Re-run before you believe it.`)}`;
  }
  const better = judged.filter((one) => one.verdict === "better");
  const gained = better.length === 0 ? "" : `, ${named(better)} at its best recorded`;
  return `🟢 ${ok("good")} — nothing regressed against the last ${past.length} runs${gained}.`;
};

/** One metric's line: verdict, value, its move, the window's shape, and what it was judged against. */
/** @type {(one: Judged, brush: Brush) => string} */
const metricLine = (one, { ok, bad, dim }) => {
  const label = one.metric.label.padEnd(LABEL_WIDTH);
  if (one.verdict === "unknown") {
    return `  ${dim("·")} ${label} ${dim("not recorded often enough to compare")}`;
  }
  const tint = one.verdict === "worse" ? bad : one.verdict === "better" ? ok : dim;
  return (
    `  ${tint(ICON[one.verdict])} ${label} ` +
    `${one.metric.format(one.value).padStart(9)} ${tint(delta(one.value, one.middle).padStart(6))}  ` +
    `${tint(sparkline([...one.seen, one.value]))}  ` +
    dim(
      `median ${one.metric.format(one.middle).padEnd(9)} ` +
        `band ${one.metric.format(one.low)}–${one.metric.format(one.high)}`,
    )
  );
};

/** The whole comparison section, as lines, its tally first: a push's scrollback is read from the top. */
/** @type {(record: Run, past: Run[], options: { cycles: number, colour: boolean }) => string[]} */
export const trendLines = (record, past, { cycles, colour }) => {
  const brush = paint(colour);
  const { ok, bad, dim, bold } = brush;
  const lines = [
    "",
    bold(`▸ against the last ${past.length} run${past.length === 1 ? "" : "s"} on this machine`),
  ];
  const note = (text) => lines.push(`  ${dim(text)}`);

  const from = past.find((run) => typeof run.accepted === "string");
  if (from !== undefined)
    note(`baseline reset at ${from.sha ?? "an earlier run"} — ${from.accepted}`);
  if (past.length < MIN_HISTORY) {
    lines.push(
      `  ${`${past.length} recorded`.padEnd(26)} ` +
        `at ${cycles} cycles — ${MIN_HISTORY} needed before a median means anything`,
    );
    return lines;
  }

  const judged = judgeAll(record, past);
  const counted = (verdict) => judged.filter((one) => one.verdict === verdict).length;
  const tally = [
    counted("worse") > 0 ? bad(`${counted("worse")} regressed`) : null,
    counted("better") > 0 ? ok(`${counted("better")} improved`) : null,
    counted("steady") > 0 ? `${counted("steady")} steady` : null,
    counted("unknown") > 0 ? dim(`${counted("unknown")} unknown`) : null,
  ].filter((part) => part !== null);
  const headline = counted("worse") > 0 ? bad("✗") : counted("better") > 0 ? ok("✓") : dim("·");
  lines.push("", `  ${headline} ${tally.join(", ")}`);

  for (const one of judged) {
    if (!one.metric.stable && TRACKED[TRACKED.indexOf(one.metric) - 1]?.stable) {
      note("── below here the machine has as much say as the code ──");
    }
    lines.push(metricLine(one, brush));
  }
  note("the sparkline is this window oldest-first with this run last, scaled to its own");
  note("extremes. This exits 0 whatever it finds: re-run a flagged number before you");
  note("believe it, and bisect from the sha in the history rather than from the feeling.");
  return lines;
};
