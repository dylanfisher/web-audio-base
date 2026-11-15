/**
 * @role The port the reducer is handed: the store, the bus, and every capability a command may
 *   need that the reducer does not own.
 * @instead What a command does with them → src/app/execute.ts. Who fills them in →
 *   src/app/facade.ts, the only implementation there is.
 */
import type { SessionStore } from "@/state/store";

import type { EventBody } from "./events";

export type Runtime = {
  store: SessionStore;
  bus: { emit(body: EventBody, at?: number): void };
};
