// The simulated printers. Each is a clock: what it's doing follows from when
// its print was sent, how fast it goes, and what time it is, so nothing has
// to keep running between requests.
import type { PrinterStatus, Temperature } from "../../src/printers";
import type { Timeline } from "../recording";

/** Sending the file, then getting ready, take this long (ms). */
const UPLOAD = 2_500;
const PREPARE = 5_500;
/** A print the visitor sends is over in about this many seconds. */
const FAST = 75;
const ROOM = 24;

/** A print on a printer. */
export interface Run {
  print: string;
  /** When it was sent (ms). */
  sent: number;
  /** Its print time by the slicer, seconds. */
  total: number;
  /** Seconds of it that were done at `at`. */
  done: number;
  at: number;
  /** Seconds of the print per second: 1 = as a real printer would. */
  pace: number;
  paused: boolean;
  stopped: boolean;
  /** Bambu's speed level, or a percentage. */
  level: number;
  percent: number;
  nozzle: number;
  bed: number;
  timeline: Timeline;
  /** What the printer calls it, and its file. */
  key: string;
  file: string;
}

/** Bambu's speed levels: silent, standard, sport, ludicrous. */
const LEVELS = [1, 0.5, 1, 1.24, 1.66];

/** Seconds of the print per second. */
export const speed = (run: Run) => run.pace * (LEVELS[run.level] ?? 1) * (run.percent / 100);

export type Phase = "uploading" | "starting" | "printing" | "paused" | "finished" | "cancelled";

/** When the plate itself begins. */
export const beginsAt = (run: Run) => run.sent + UPLOAD + PREPARE;
export const uploadedAt = (run: Run) => run.sent + UPLOAD;

export function doneAt(run: Run, now: number): number {
  const from = Math.max(run.at, beginsAt(run));
  if (run.paused || run.stopped || now <= from) return run.done;
  return Math.min(run.total, run.done + ((now - from) / 1000) * speed(run));
}

export function phaseAt(run: Run, now: number): Phase {
  if (run.stopped) return "cancelled";
  if (now < uploadedAt(run)) return "uploading";
  if (now < beginsAt(run)) return "starting";
  if (doneAt(run, now) >= run.total) return "finished";
  return run.paused ? "paused" : "printing";
}

/** When it was, or will be, over at this speed. */
export const endsAt = (run: Run) => Math.max(run.at, beginsAt(run)) + ((run.total - run.done) / speed(run)) * 1000;

/** The run with `change` from `now` on. */
export function changed(run: Run, now: number, change: Partial<Pick<Run, "paused" | "stopped" | "level" | "percent">>): Run {
  return { ...run, done: doneAt(run, now), at: now, ...change };
}

export interface Sending {
  print: string;
  file: string;
  total: number;
  material: string;
  timeline: Timeline;
}

export function sendAt(now: number, s: Sending): Run {
  const [nozzle, bed] = materialTemps(s.material);
  return {
    print: s.print,
    sent: now,
    total: s.total,
    done: 0,
    at: now,
    pace: Math.max(1, s.total / FAST),
    paused: false,
    stopped: false,
    level: 2,
    percent: 100,
    nozzle,
    bed,
    timeline: s.timeline,
    key: s.file.replace(/(\.gcode)?\.3mf$|\.gcode$/, ""),
    file: s.file,
  };
}

/** A print that is `part` done when the visitor comes, and goes on at a real printer's pace. */
export function underWay(now: number, s: Sending, part: number): Run {
  const done = s.total * part;
  return { ...sendAt(now - done * 1000 - UPLOAD - PREPARE, s), pace: 1, done, at: now };
}

/** Typical nozzle and bed temperatures (src/farm_api.rs `material_temps`). */
export function materialTemps(material: string): [nozzle: number, bed: number] {
  const base = material.toUpperCase().split(/[- ]/)[0];
  if (/^(PETG|PET|PCTG)$/.test(base)) return [250, 70];
  if (/^(ABS|ASA)$/.test(base)) return [260, 100];
  if (/^(PA|PA6|PAHT|PA12|PPA)$/.test(base)) return [280, 100];
  if (/^(PVA|BVOH)$/.test(base)) return [220, 55];
  if (base === "TPU") return [230, 40];
  if (base === "PC") return [270, 110];
  return [220, 60];
}

// ---- temperatures ------------------------------------------------------------------

/** The heaters: where they were at `at`, and what they were set to then. */
export interface Heat {
  at: number;
  nozzle: Temperature;
  bed: Temperature;
}

/** Seconds to get two thirds of the way: heating up, cooling down. */
const NOZZLE_LAG = [2, 45] as const;
const BED_LAG = [2.5, 240] as const;

function towards(t: Temperature, [up, down]: readonly [number, number], sec: number): Temperature {
  const goal = t.target || ROOM;
  return { target: t.target, current: goal + (t.current - goal) * Math.exp(-sec / (goal > t.current ? up : down)) };
}

export function heatAt(heat: Heat, now: number): Heat {
  const sec = Math.max(0, now - heat.at) / 1000;
  return { at: now, nozzle: towards(heat.nozzle, NOZZLE_LAG, sec), bed: towards(heat.bed, BED_LAG, sec) };
}

export function heatedTo(heat: Heat, now: number, nozzle: number, bed: number): Heat {
  const h = heatAt(heat, now);
  return { at: now, nozzle: { ...h.nozzle, target: nozzle }, bed: { ...h.bed, target: bed } };
}

export const cold = (now: number): Heat => ({
  at: now,
  nozzle: { current: ROOM, target: 0 },
  bed: { current: ROOM, target: 0 },
});

export const hot = (now: number, nozzle: number, bed: number): Heat => ({
  at: now,
  nozzle: { current: nozzle, target: nozzle },
  bed: { current: bed, target: bed },
});

/** A degree either way, as a real one wavers. */
const wavering = (t: Temperature, now: number, by: number): Temperature => ({
  current: Math.round(t.current + (Math.abs(t.current - t.target) < 2 ? Math.sin(now / 7000 + t.target) * by : 0)),
  target: t.target,
});

// ---- where it is in the file -------------------------------------------------------

/** The index of the last of `list`, which never goes down, that's at most `v`. */
function lastUpTo(list: number[], v: number): number {
  let lo = 0;
  let hi = list.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (list[mid] <= v) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export interface Place {
  /** 0-based. */
  layer: number;
  /** Seconds it has been on it. */
  layerAge: number;
  /** Bytes. */
  offset: number;
}

export function placeAt(run: Run, now: number): Place {
  const { start, offset, seconds, bytes } = run.timeline;
  // The slicer's total and our clock's differ a little.
  const scale = seconds / run.total;
  const t = doneAt(run, now) * scale;
  const layer = lastUpTo(start, t);
  const into = Math.min(1, Math.max(0, (t - start[layer]) / ((start[layer + 1] ?? seconds) - start[layer] || 1)));
  return {
    layer,
    layerAge: Math.max(0, (t - start[layer]) / scale / speed(run)),
    offset: Math.round(offset[layer] + ((offset[layer + 1] ?? bytes) - offset[layer]) * into),
  };
}

// ---- the status --------------------------------------------------------------------

const STATES: Record<Phase, [state: string, bambu: string, others: string]> = {
  uploading: ["IDLE", "IDLE", "standby"],
  starting: ["PREPARE", "PREPARE", "printing"],
  printing: ["RUNNING", "RUNNING", "printing"],
  paused: ["PAUSE", "PAUSE", "paused"],
  finished: ["FINISH", "FINISH", "complete"],
  cancelled: ["CANCELLED", "FAILED", "cancelled"],
};

/** What the printer reports. `idle`: its status with nothing on it. */
export function statusAt(idle: PrinterStatus, protocol: string, run: Run | null, heat: Heat, now: number): PrinterStatus {
  if (!idle.online) return idle;
  const { nozzle, bed } = heatAt(heat, now);
  const status: PrinterStatus = {
    ...idle,
    updated_at: new Date(now).toISOString(),
    nozzles: [wavering(nozzle, now, 1.4)],
    bed: wavering(bed, now, 0.6),
    chamber: idle.chamber == null ? null : Math.round(ROOM + (bed.current - ROOM) * 0.25),
  };
  const phase = run && phaseAt(run, now);
  if (!run || !phase || phase === "uploading") return status;
  const [state, bambuState, others] = STATES[phase];
  const bambu = protocol === "bambu";
  // PrusaLink tells the percentage and the time left, no more.
  const tellsLayers = protocol !== "prusalink";
  const done = doneAt(run, now);
  const { layer, offset } = placeAt(run, now);
  const layers = run.timeline.start.length;
  return {
    ...status,
    state,
    vendor_state: bambu ? bambuState : others,
    percent: Math.floor((done / run.total) * 100),
    remaining_minutes: phase === "finished" || phase === "cancelled" ? 0 : Math.ceil((run.total - done) / speed(run) / 60),
    layer: !tellsLayers ? null : phase === "starting" ? 0 : phase === "finished" ? layers : layer + 1,
    total_layers: tellsLayers ? layers : null,
    file_position: protocol === "moonraker" ? (phase === "starting" ? 0 : offset) : null,
    job_name: run.key,
    job_key: run.key,
    job_file: bambu ? "/data/Metadata/plate_1.gcode" : run.file,
    speed_level: idle.speed_level == null ? null : run.level,
    speed_percent: idle.speed_percent == null ? null : run.percent,
  };
}
