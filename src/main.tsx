/**
 * @role The entry point: the one place the instrument, its live context and the React root are
 *   constructed and joined, and the only file that belongs to no tier.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { bootInstrument } from "@/app/boot";
import type { Instrument } from "@/app/facade";
import { createLiveContext } from "@/audio/context";

import "./index.css";

declare global {
  interface Window {
    /** Set by ./scripts/drive before any module here runs. */
    __BASE_DRIVE__?: boolean;
    base?: Instrument;
  }
}

/**
 * How often scheduled envelopes are handed over, in milliseconds. Well inside the transport's
 * lookahead: this decides when a command is delivered, never when a sound starts.
 */
const PUMP_MS = 10;

const root = document.getElementById("root");
if (!root) throw new Error("#root is missing from index.html");

async function boot(mount: HTMLElement): Promise<void> {
  const instrument = await bootInstrument(createLiveContext());
  setInterval(() => {
    instrument.pump();
  }, PUMP_MS);
  // Gated at runtime, not compile time: drive loads the preview build, where DEV-only code is
  // stripped, so the hook is inert in production rather than absent from it.
  // The flag's name is the harness's, set from outside the page, so its underscores are fixed.
  // oxlint-disable-next-line no-underscore-dangle
  if (import.meta.env.DEV || window.__BASE_DRIVE__ === true) window.base = instrument;
  // Said on the page whether or not the hook attached, so ./scripts/drive can tell a page that
  // booted without attaching from one that never booted at all.
  mount.dataset.instrument = "ready";
}

createRoot(root).render(<StrictMode />);
// A promise chain rather than a top-level await, for this handler: a worklet that fails to load
// leaves the page with no instrument, and the page is the only place left to say so.
// oxlint-disable-next-line unicorn/prefer-top-level-await
boot(root).catch((error: unknown) => {
  root.textContent = `web-audio-base failed to start: ${String(error)}`;
  throw error;
});
