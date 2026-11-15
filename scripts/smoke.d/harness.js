/**
 * @role What every scenario of the browser half shares: the failure they raise, the claims they
 *   make, and the tolerances more than one of them reads.
 */
import { AsyncLocalStorage } from "node:async_hooks";

/**
 * How long anything in the browser half waits before it is a failure. Playwright's default is
 * 30 s of nothing per blind round trip; every wait here is sub-second in a passing run, and one
 * that legitimately takes longer carries its own timeout at the call.
 */
export const WAIT_MS = 15_000;

/** How long the parity render is: long enough for its lane to rise through two windows. */
export const PARITY_RENDER_SECS = 0.25;

/**
 * A failed assertion inside the browser half. Thrown rather than exited on: the drive runs beside
 * this browser have their own assertions in flight, and taking the process down here would lose
 * them for one failure. `./browser.js` prints it whole, with the page it read.
 *
 * `evidence` is everything the failing assertion had, printed whole (0013).
 */
export class SmokeFailure extends Error {
  constructor(message, evidence) {
    super(message);
    this.evidence = evidence;
  }
}

/** The `fail()` a scenario asserts with: everything it had, and out of the browser half. */
export const fail = (message, evidence) => {
  throw new SmokeFailure(message, evidence);
};

/**
 * Which lane's summary a `report()` writes into. The lanes run at once, so one shared list would
 * order the summary by whichever page was quickest rather than by the order the assertions read
 * in. A lane runs its scenarios inside `inLane`, and every `report()` underneath, across every
 * await, lands in that lane's own list.
 */
const lane = new AsyncLocalStorage();
export const inLane = (claims, run) => lane.run(claims, run);

/** One line of the summary a passing run prints, written where the assertions that earned it are. */
export const report = (claim) => {
  const claims = lane.getStore();
  if (claims === undefined) throw new Error(`a claim made outside a lane: ${claim}`);
  claims.push(claim);
};
