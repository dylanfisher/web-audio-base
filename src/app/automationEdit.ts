/**
 * @role The lane commands: one parameter's lane, the span it repeats on, and the window it is
 *   played inside, which lives exactly as long as the lane does (0005). Every one of them resolves
 *   its address through the rule `param.set` uses.
 * @instead The address rule → src/app/effects.ts (`targetOf`). The maths of a lane →
 *   src/lib/automation.ts. Arming a lane on the clock → src/audio/lanes.ts.
 */
import { isAutomationParam, paramIn, PARAMS, type AutomationParamId } from "@/audio/params";
import {
  normalizeAutomationLane,
  playedLane,
  stretchLane,
  type AutomationLane,
  type LaneBounds,
} from "@/lib/automation";
import { clamp, snapToStep } from "@/lib/range";
import { laneIn, patchRack, patchSource, type RackId } from "@/state/store";

import type { Command } from "./commands";
import { patchInstance, targetOf, type ParamTarget } from "./effects";
import type { Runtime } from "./runtime";

/** A target whose parameter takes a lane. */
type LaneTarget = ParamTarget & { param: AutomationParamId };

/** The target narrowed to a lane's. The wire checked it already; a miss here is a bug. */
function laneTarget(target: ParamTarget): LaneTarget {
  if (isAutomationParam(target.param)) return target;
  throw new TypeError(`param does not support automation: ${String(target.param)}`);
}

/** What a target holds beside its value: its lanes and their windows, by parameter. */
const ownerOf = (target: LaneTarget) => (target.instance === null ? target.owner : target.entry);

/** The window a target's lane is played inside, or undefined for its parameter's whole range. */
function windowOf(target: LaneTarget): LaneBounds | undefined {
  const held: Partial<Record<string, LaneBounds>> = ownerOf(target).laneBounds;
  return held[target.param];
}

/** The manual value a target's lane hands back to. */
const baseOf = (target: LaneTarget): number =>
  target.instance === null
    ? target.owner.params[target.param]
    : paramIn(target.entry.params, target.param);

/**
 * Hand the graph a target's lane as it plays: the gesture read through its window against the
 * target's manual value. Every path a lane reaches the graph by goes through here, so no two of
 * them play the same lane differently.
 */
function schedule(
  rt: Runtime,
  rack: RackId,
  target: LaneTarget,
  lane: AutomationLane,
  window: LaneBounds | undefined,
  base: number,
): void {
  const played = playedLane(lane, PARAMS[target.param], window);
  rt.engine?.setAutomation(rack, target.instance, target.param, played, base);
}

/**
 * Write one target's lane and window together. An emptied lane takes its window with it, so a
 * window on a parameter holding no lane is never stored (0009).
 */
function write(
  rt: Runtime,
  rack: RackId,
  target: LaneTarget,
  lane: AutomationLane,
  window: LaneBounds | undefined,
): void {
  const param = target.param;
  const next = <T extends { automation: object; laneBounds: object }>(current: T): T => {
    const automation: Partial<Record<string, AutomationLane>> = { ...current.automation };
    const laneBounds: Partial<Record<string, LaneBounds>> = { ...current.laneBounds };
    if (lane.length === 0) delete automation[param];
    else automation[param] = lane;
    if (lane.length === 0 || window === undefined) delete laneBounds[param];
    else laneBounds[param] = window;
    return { ...current, automation, laneBounds };
  };
  if (target.instance === null) {
    const { automation, laneBounds } = next(target.owner);
    patchSource(rt.store, target.source, { automation, laneBounds });
  } else {
    patchRack(rt.store, rack, patchInstance(target.held.effects, target.instance, next));
  }
}

/** The address half every lane event carries: `instance` only where there is one. */
const addressOf = (rack: RackId, target: LaneTarget) => ({
  source: rack,
  ...(target.instance === null ? {} : { instance: target.instance }),
  param: target.param,
});

/** A whole lane, normalized, held and scheduled; an empty one clears the lane and its window. */
export function setAutomation(cmd: Extract<Command, { t: "automation.set" }>, rt: Runtime): void {
  const lane = normalizeAutomationLane(cmd.points, PARAMS[cmd.param]);
  const found = targetOf(cmd, rt);
  if (found === null) return;
  const target = laneTarget(found);
  const window = lane.length === 0 ? undefined : windowOf(target);
  write(rt, cmd.source, target, lane, window);
  schedule(rt, cmd.source, target, lane, window, baseOf(target));
  rt.bus.emit({
    t: "automation.changed",
    ...addressOf(cmd.source, target),
    points: lane.map((point) => ({ at: point.at, value: point.value })),
  });
}

/** A target's lane, or an error on the log naming the command that found none. */
function heldLane(rt: Runtime, t: Command["t"], target: LaneTarget): AutomationLane | undefined {
  const lane = laneIn(target.held, target.instance, target.param);
  if (lane === undefined) {
    rt.bus.emit({
      t: "error",
      detail: `${t}: ${target.param} holds no lane on ${target.instance ?? "the source"}`,
    });
  }
  return lane;
}

/**
 * The lane already held, scaled onto the span one gesture asked for, through the one command
 * that writes a lane. Its address is resolved by the rule the other lane commands use, so an
 * address with nothing on it, and a parameter holding no lane, are refused on the log the same
 * way, never thrown and never written as an empty lane.
 */
export function setSpan(cmd: Extract<Command, { t: "automation.span" }>, rt: Runtime): void {
  const found = targetOf(cmd, rt);
  if (found === null) return;
  const target = laneTarget(found);
  const lane = heldLane(rt, cmd.t, target);
  if (lane === undefined) return;
  setAutomation(
    {
      t: "automation.set",
      source: cmd.source,
      ...(cmd.instance === undefined ? {} : { instance: cmd.instance }),
      param: cmd.param,
      points: stretchLane(lane, cmd.span),
    },
    rt,
  );
}

/**
 * The floor and ceiling one lane is played inside, or null for its parameter's whole range. Its
 * ends are put in order and held inside the parameter's range, snapped to its step where it has
 * one. The gesture stored is untouched; what the graph hears is the gesture read through the
 * window.
 */
export function setLaneBounds(
  cmd: Extract<Command, { t: "automation.bounds" }>,
  rt: Runtime,
): void {
  const found = targetOf(cmd, rt);
  if (found === null) return;
  const target = laneTarget(found);
  const lane = heldLane(rt, cmd.t, target);
  if (lane === undefined) return;
  const spec = PARAMS[target.param];
  const end = (value: number): number =>
    spec.step === undefined
      ? clamp(value, spec.min, spec.max)
      : snapToStep(value, spec.min, spec.max, spec.step);
  const window =
    cmd.bounds === null
      ? undefined
      : {
          min: end(Math.min(cmd.bounds.min, cmd.bounds.max)),
          max: end(Math.max(cmd.bounds.min, cmd.bounds.max)),
        };
  write(rt, cmd.source, target, lane, window);
  schedule(rt, cmd.source, target, lane, window, baseOf(target));
  rt.bus.emit({
    t: "automation.bounds.changed",
    ...addressOf(cmd.source, target),
    bounds: window === undefined ? null : { min: window.min, max: window.max },
  });
}

/**
 * A held lane re-based onto the value a knob was just left at: it keeps its shape and its window,
 * and only the manual value it hands back to moves. Nothing is written; the lane is unchanged.
 */
export function rebaseLane(rt: Runtime, rack: RackId, target: ParamTarget, value: number): void {
  if (!isAutomationParam(target.param)) return;
  const lanes = laneTarget(target);
  const lane = laneIn(lanes.held, lanes.instance, lanes.param);
  if (lane === undefined) return;
  schedule(rt, rack, lanes, lane, windowOf(lanes), value);
}
