// Where a simulated printer's bed and head are. Pure: web/test/demo-camera.test.ts.
import { momentAt } from "../../../src/components/preview/live";
import type { ParsedGcode } from "../../../src/components/preview/types";
import { type OnBed, secondsAt, type Sight } from "../../sight";

/** The nozzle over the bed: X and Y, and the gap between them (mm). */
export interface Pose {
  x: number;
  y: number;
  gap: number;
}

export interface Scene {
  /** How much of the G-code is on the bed: the layer under way, and its segments (exclusive end). */
  layer: number;
  upTo: number;
  pose: Pose;
}

/** How far the bed is from a head that waits, over what's printed. */
const WAITING: Record<OnBed["phase"], number> = { starting: 2, printing: 0, paused: 8, finished: 30, cancelled: 30 };
const EMPTY = 60;

/** What's there `now`; `parsed`: the G-code of what's on the bed. */
export function sceneAt(sight: Sight, parsed: ParsedGcode | null, parked: [x: number, y: number], now: number): Scene {
  const [x, y] = parked;
  const { print } = sight;
  if (!print || !parsed) return { layer: 0, upTo: 0, pose: { x, y, gap: EMPTY } };
  const { layers, extrusions } = parsed;
  if (print.phase === "starting") return { layer: 0, upTo: 0, pose: { x, y, gap: WAITING.starting } };
  const t = print.phase === "finished" ? Infinity : secondsAt(sight, now);
  let layer = 0;
  while (layer < layers.count - 1 && layers.start[layer + 1] <= t) layer++;
  const [from, to] = [layers.start[layer], layers.start[layer + 1]];
  const { upTo, nozzle } = momentAt(parsed, layer, (t - from) / (to - from || 1));
  if (print.phase !== "printing") return { layer, upTo, pose: { x, y, gap: layers.z[layer] + WAITING[print.phase] } };
  const end = upTo * 3;
  return {
    layer,
    upTo,
    pose: { x: nozzle?.[0] ?? extrusions.points[end], y: nozzle?.[1] ?? extrusions.points[end + 1], gap: layers.z[layer] },
  };
}

/** Seconds to get most of the way when the printer turns to something else. */
const SWIFT = 0.45;
/** Nobody was looking for so long (ms): it's just there. */
const AWAY = 3000;

/** Glides to where it should be after a change of plan, instead of jumping. */
export class Hand {
  private shown: Pose | null = null;
  private off: Pose = { x: 0, y: 0, gap: 0 };
  private plan = "";
  private at = 0;

  /** `plan`: what the printer is doing. */
  reach(to: Pose, plan: string, now: number): Pose {
    const passed = now - this.at;
    const { shown, off } = this;
    if (!shown || passed > AWAY) this.off = { x: 0, y: 0, gap: 0 };
    else if (plan !== this.plan) this.off = { x: shown.x - to.x, y: shown.y - to.y, gap: shown.gap - to.gap };
    else {
      const left = Math.exp(-passed / 1000 / SWIFT);
      this.off = { x: off.x * left, y: off.y * left, gap: off.gap * left };
    }
    this.plan = plan;
    this.at = now;
    this.shown = { x: to.x + this.off.x, y: to.y + this.off.y, gap: to.gap + this.off.gap };
    return this.shown;
  }

  /** It has got there. */
  get still(): boolean {
    return Math.abs(this.off.x) + Math.abs(this.off.y) + Math.abs(this.off.gap) < 0.2;
  }
}
