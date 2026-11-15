/**
 * @role One instance of one rack as a probe holds it, or a loud miss: the (instance, param) half of
 *   every rack lookup the command tests make. A module because several test files ask for it, and
 *   a test file is not somewhere another test file may import from. Test support only.
 * @instead The graph double those tests drive → src/app/engineDouble.ts.
 */
import type { EffectInstanceId } from "@/audio/effects/contract";
import type { SessionEffect } from "@/state/session";
import { rackIn, type RackId } from "@/state/store";

import type { Instrument } from "./facade";

export const instanceIn = (
  instrument: Instrument,
  rack: RackId,
  instance: EffectInstanceId,
): SessionEffect => {
  const entry = rackIn(instrument.state.getState(), rack).effects.find(
    (current) => current.id === instance,
  );
  if (entry === undefined) throw new Error(`rack ${String(rack)} holds no instance ${instance}`);
  return entry;
};
