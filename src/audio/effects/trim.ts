/**
 * @role The trim effect plugin: one gain stage, the reference entry that proves a rack carries an
 *   effect end to end.
 * @instead A source's own level → src/audio/params.ts. Trim is an effect a rack holds instances
 *   of, not the fader every source already has.
 */
import { bindParam, type ParamBinding } from "@/audio/ramp";
import { SETTLE_FLOOR_SECS } from "@/lib/settle";
import {
  defineEffect,
  type EffectInstance,
  instanceFromBindings,
  type ParamDeclaration,
} from "./contract";

const params = [
  {
    id: "trim.gain",
    // Not "Gain": a lane is named by its label alone, and the source's own fader has that one.
    label: "Trim",
    min: 0,
    max: 2,
    default: 1,
    precision: 2,
    automation: "linear",
  },
] as const satisfies readonly ParamDeclaration[];

type TrimParamId = (typeof params)[number]["id"];

export const trimEffect = defineEffect({
  id: "trim",
  label: "Trim",
  // A gain holds no state between samples.
  settle: () => SETTLE_FLOOR_SECS,
  params,
  build: (ctx, values): EffectInstance<TrimParamId> => {
    const gain = ctx.createGain();
    const bindings = {
      "trim.gain": bindParam(gain.gain),
    } satisfies Record<TrimParamId, ParamBinding>;
    return {
      input: gain,
      output: gain,
      ...instanceFromBindings(params, bindings, values),
      dispose: () => {
        gain.disconnect();
      },
    };
  },
});
