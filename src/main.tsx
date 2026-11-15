/**
 * @role The entry point: the one place the instrument, its live context and the React root are
 *   constructed and joined, and the only file that belongs to no tier.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { bootInstrument } from "@/app/boot";
import {
  defaultExportName,
  exportAudio,
  type AudioExport,
  type ExportSpec,
} from "@/app/exportAudio";
import type { Instrument } from "@/app/facade";
import { renderOffline, type DrivenResult, type RenderSpec } from "@/app/render";
import { createLiveContext } from "@/audio/context";

import "./index.css";

/**
 * What `window.base` is: the live instrument, plus what it cannot do on its own. A render is a
 * second session on its own context and belongs to no instrument (src/app/render.ts), and an
 * export takes the live one as an argument, so both are attached here rather than on the facade.
 */
type Driven = Instrument & {
  render(spec: RenderSpec): Promise<DrivenResult>;
  exportAudio(spec: ExportSpec): Promise<AudioExport>;
  /** The name an export of the session as it stands is offered, against this minute's clock. */
  exportName(): string;
};

declare global {
  interface Window {
    /** Set by ./scripts/drive before any module here runs. */
    __BASE_DRIVE__?: boolean;
    base?: Driven;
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
  if (import.meta.env.DEV || window.__BASE_DRIVE__ === true) {
    window.base = {
      ...instrument,
      // Encoded for the wire here and nowhere else: a render produces bytes because an export
      // saves them, and text is what a binding to a driver carries.
      render: async (spec) => {
        const { wav, ...rest } = await renderOffline(spec);
        return wav === undefined ? rest : { ...rest, wav: wav.toBase64() };
      },
      exportAudio: (spec) => exportAudio(instrument, spec),
      exportName: () => defaultExportName(instrument.state.getState(), new Date()),
    };
  }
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
