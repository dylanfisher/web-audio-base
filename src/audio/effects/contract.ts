/**
 * @role The contract every effect plugin implements: identity, owned parameter declarations,
 *   graph construction, parameter binding, and disposal.
 * @instead The list of plugins and the rules across them → src/audio/effects/registry.ts.
 */
import type { ParamBinding } from "@/audio/ramp";
import { assertDurableText } from "@/lib/guards";

export type ParamSpec = {
  label: string;
  min: number;
  max: number;
  default: number;
  /**
   * Decimal places the value is read at. Declared, never guessed: a readout painted per frame
   * would otherwise spend every frame repainting the float's last digits.
   */
  precision: number;
  /** Discrete choices remain numbers, quantized to this interval from `min`. */
  step?: number;
  /**
   * What each step of this parameter is called, from `min` upward: present on a parameter whose
   * value is a choice between named things rather than an amount of something. A surface draws
   * it as a picker, reading the names and sending the index.
   *
   * The list names every step and no more, exactly `(max - min) / step + 1` entries, refused at
   * `defineEffect` otherwise: a list a name short is a value the node can stand in and no picker
   * can reach again.
   */
  choices?: readonly string[];
  /**
   * Present when moving this parameter makes its plugin rebuild something (a buffer, a curve)
   * rather than write a number, which a run of moves at a pointer's rate cannot afford. The plugin
   * records the value and builds in `endGesture`; the rack decides which moves are a run. Never
   * declared together with `automation`: a lane asks for a value per point and no gesture ends
   * between two of them.
   */
  rebuild?: true;
  curve?: "log";
  /** Present only when this parameter owns a durable automation lane. */
  automation?: "linear";
};

export type ParamDeclaration<Id extends string = string> = ParamSpec & { id: Id };

/**
 * One occurrence of an effect in one rack: an opaque, caller-supplied, durable string, exactly
 * like a source's id. It is not an index and not a label: a rack holds any number of instances of
 * the same registry entry, so the effect id cannot be the identity and a value lookup is
 * (instance, param) rather than param alone (0003).
 */
export type EffectInstanceId = string;

/** The one guard on an instance id, shared by the commands and the stored-shape validator. */
export function assertEffectInstanceId(
  value: unknown,
  at: string,
): asserts value is EffectInstanceId {
  assertDurableText(value, at);
}

export type EffectInstance<Param extends string = string> = {
  input: AudioNode;
  output: AudioNode;
  setParam(param: Param, value: number, when: number): void;
  /**
   * Build what the `rebuild` moves since the last one only recorded, once, whichever of them
   * moved, because they may be arguments to one thing. Required exactly of a plugin that declares
   * such a parameter; the rack throws for one that declares it and binds no `endGesture`, as it
   * does for a missing `automationTarget`.
   */
  endGesture?(): void;
  /**
   * The bound `AudioParam` an automation lane is scheduled onto. Required exactly for the
   * parameters this plugin declared `automation`, and absent for the rest: the declaration is
   * what makes it required, so the rack throws rather than guessing.
   */
  automationTarget?(param: Param): AudioParam;
  /**
   * What this effect's graph is doing right now, as one number a meter paints, such as a
   * compressor's gain reduction in dB. A measurement of what the audio just did and never a
   * setting: it declares no `ParamSpec`, never enters the session and is read per frame by
   * whoever paints it. Present only on a plugin that has such a number.
   */
  meter?(): number;
  dispose(): void;
};

export type Effect<
  Id extends string = string,
  Params extends readonly ParamDeclaration[] = readonly ParamDeclaration[],
> = {
  id: Id;
  label: string;
  /**
   * How long this entry, at these values, goes on sounding like what it was given rather than
   * like what it is being given: its memory, in seconds. An export's warm-up is bounded by the
   * longest one in the rack (src/lib/settle.ts).
   *
   * Declared by every entry and never defaulted: an effect that remembers nothing and one nobody
   * thought about look identical from outside, and the second is a shortened warm-up that renders
   * the wrong file. An entry with no state of its own returns `SETTLE_FLOOR_SECS`.
   * `Infinity` is a real answer, for a feedback loop that never decays, and holds the whole
   * warm-up.
   */
  settle(values: Readonly<Record<Params[number]["id"], number>>): number;
  params: Params;
  build(
    ctx: BaseAudioContext,
    values: Readonly<Record<Params[number]["id"], number>>,
  ): EffectInstance<Params[number]["id"]>;
};

/**
 * The half of an instance every plugin writes identically: build the instance at the values it
 * was handed, then route each later move and each automation lane to the binding for that
 * parameter. A plugin's `build` spreads this beside the nodes only it knows: its `input`,
 * `output` and `dispose`.
 *
 * The bindings are initialized here, as the call happens, rather than on first use: a plugin with
 * a source node to start does it on the line after this one, and a lazy initialize would leave
 * that node running at its own default in between.
 */
export function instanceFromBindings<Param extends string>(
  params: readonly ParamDeclaration<Param>[],
  bindings: Readonly<Record<Param, ParamBinding>>,
  values: Readonly<Record<Param, number>>,
): Pick<EffectInstance<Param>, "setParam" | "automationTarget"> {
  for (const param of params) bindings[param.id].initialize(values[param.id]);
  // A plugin answers with a lane's AudioParam for exactly the parameters it declared
  // `automation` on, so a lane the declarations say does not exist throws here instead of being
  // scheduled onto whatever the binding happens to hold.
  const lanes = new Set<Param>(
    params.filter(({ automation }) => automation === "linear").map(({ id }) => id),
  );

  return {
    setParam: (param, value, when) => {
      bindings[param].set(value, when);
    },
    automationTarget: (param) => {
      if (!lanes.has(param)) throw new Error(`plugin binds no automation target: ${param}`);
      return bindings[param].target;
    },
  };
}

/**
 * Preserve each plugin's literal ids while checking the complete contract.
 *
 * The rules answered here rather than in `validateEffects` are the ones about one declaration
 * that need no other entry to read them, so the throw names the plugin file that got it wrong:
 * a parameter that names its steps names every one of them, and takes no lane.
 */
export function defineEffect<
  const Id extends string,
  const Params extends readonly ParamDeclaration[],
>(effect: Effect<Id, Params>): Effect<Id, Params> {
  for (const param of effect.params) {
    if (param.choices === undefined) continue;
    if (param.step === undefined) {
      throw new Error(`a parameter naming its choices must be stepped: ${param.id}`);
    }
    // Rounded, and the rounding checked: `(1 - -1) / 0.1` is 19.999999999999996 in binary
    // floating point, and a list of twenty correct names refused as the wrong length would name
    // the wrong fault.
    const span = (param.max - param.min) / param.step;
    const steps = Math.round(span) + 1;
    if (Math.abs(span - Math.round(span)) > 1e-9) {
      throw new Error(`a parameter's range must be a whole number of steps: ${param.id}`);
    }
    if (param.choices.length !== steps) {
      throw new Error(
        `a parameter must name every one of its steps: ${param.id} has ${steps} and names ${param.choices.length}`,
      );
    }
    // A picker is one press and draws no lane, so a lane on a choice would be a value a hand
    // picked and the next pass overwrote, with nothing on screen saying why.
    if (param.automation !== undefined) {
      throw new Error(`a parameter naming its choices cannot take a lane: ${param.id}`);
    }
  }
  return effect;
}
