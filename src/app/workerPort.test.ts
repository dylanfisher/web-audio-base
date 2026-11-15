/**
 * The worker seam, checked rather than remembered: every host that builds a worker writes the
 * `new Worker(new URL(…, import.meta.url), …)` expression inline, and the helper they share builds
 * none, because a bundler rewrites that expression where it is written and follows nothing handed
 * in as a variable (0016). And the helper's own three listeners.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { workerPort } from "./workerPort";

const HERE = import.meta.dirname;

/** Read as text: what a module holds under Node says nothing about what a build would emit. */
const sourceOf = (name: string): string => readFileSync(join(HERE, name), "utf8");

/** One file's source with every comment line dropped: what the bundler is handed. */
const code = (source: string): string =>
  source
    .split("\n")
    .filter((line) => {
      const said = line.trim();
      return !said.startsWith("*") && !said.startsWith("//") && !said.startsWith("/*");
    })
    .join("\n");

/** Every host that builds a worker, and the entry point each must name inline. */
const HOSTS: readonly (readonly [string, string])[] = [["wavEncode.ts", "../workers/wav.ts"]];

/** A worker as the event target and the post it is, recording what it was handed. */
function fakeWorker() {
  const target = new EventTarget();
  const posted: { message: unknown; transfer: Transferable[] }[] = [];
  const worker = Object.assign(target, {
    postMessage: (message: unknown, transfer: Transferable[] = []) => {
      posted.push({ message, transfer });
    },
  });
  // oxlint-disable-next-line no-unsafe-type-assertion -- the port reads only the members above
  return { worker: worker as unknown as Worker, target, posted };
}

describe("the worker seam", () => {
  it("builds every worker inline, where a bundler can see it", () => {
    for (const [host, entry] of HOSTS) {
      expect(code(sourceOf(host)), `${host} builds its worker inline`).toContain(
        `new Worker(new URL("${entry}", import.meta.url)`,
      );
    }
  });

  it("builds no worker in the helper the hosts share", () => {
    expect(code(sourceOf("workerPort.ts"))).not.toContain("new Worker(");
  });
});

describe("a worker port", () => {
  it("posts with what it transfers, and hands every reply on", () => {
    const { worker, target, posted } = fakeWorker();
    const port = workerPort<string, string>(worker);
    const bytes = new ArrayBuffer(4);
    port.post("ask", [bytes]);
    const heard: string[] = [];
    port.listen((reply) => {
      heard.push(reply);
    });
    target.dispatchEvent(new MessageEvent("message", { data: "answer" }));
    expect(posted).toEqual([{ message: "ask", transfer: [bytes] }]);
    expect(heard).toEqual(["answer"]);
  });

  it("names a worker that never started, and a reply that could not cross", () => {
    const { worker, target } = fakeWorker();
    const failures: string[] = [];
    workerPort(worker).listenFailure((detail) => {
      failures.push(detail);
    });
    // A worker that never ran its first line fires a plain Event, with no message to read.
    target.dispatchEvent(new Event("error"));
    target.dispatchEvent(new Event("messageerror"));
    expect(failures).toEqual(["it failed to start", "a reply could not be deserialized"]);
  });
});
