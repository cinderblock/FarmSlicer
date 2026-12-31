// Where a running print is in its G-code, from what the printer reports.
// Pure (no DOM, no React): unit-tested in web/test/preview-live.test.ts.
//
// Printers tell us different things (crates/core/src/printer/status.rs):
//  - where they are in the file, in bytes (Klipper, OctoPrint): exact to
//    the move (a second or so ahead: the printer's motion queue);
//  - the layer (Bambu, Klipper, Elegoo SDCP): exact to the layer; inside it
//    we estimate from the time since the layer changed and the layer's moves;
//  - only a percentage (OctoPrint, PrusaLink): mapped onto the file's time
//    estimate, so an estimate to the move.

import { GAP, type ParsedGcode } from "./types";

/** What the page knows about the print, from the printer's status. */
export interface PrintProgress {
  /** Bytes of the file the printer has read: exact to the move. */
  filePosition?: number | null;
  /** The printer's layer (1-based; 0 or null before the first). */
  layer?: number | null;
  totalLayers?: number | null;
  /** 0-100. */
  percent?: number | null;
  /** The print has ended (finished): show all of it. */
  done?: boolean;
  /** Paused: the position holds still. */
  paused?: boolean;
  /** Stopped (failed, cancelled): where it got to, from the last percentage. */
  ended?: boolean;
  /** The printer's speed, % of normal (100 = as sliced). */
  speedPercent?: number | null;
  /** The printer's layer when the page asked, and for how many seconds it had
   *  been on it: for a page opened in the middle of one. A new array per answer. */
  layerAge?: [layer: number, seconds: number] | null;
}

export interface LivePosition extends MomentInFile {
  /** Layer index in the parsed file (0-based). */
  layer: number;
  /**
   * How it was found: "file" = the printer's place in the file (exact);
   * "layer" = the layer is exact, the move an estimate; "percent" = both
   * estimated from the slicer's times.
   */
  source: "file" | "layer" | "percent" | "done";
  /** The printer's layer count differs from the file's. */
  layerMismatch: boolean;
}

/** What's printed at some moment, and where the nozzle is. */
export interface MomentInFile {
  /** Extrusion segments done (exclusive end). */
  upTo: number;
  /** Null: at the end of what's printed. */
  nozzle: [number, number, number] | null;
}

/** Seconds a layer takes the printer: our own clock, which follows printers
 *  closely, else (a slice under way) what's known. */
export function layerSeconds({ start, time }: ParsedGcode["layers"], layer: number): number {
  return Math.max(start[layer + 1] - start[layer] || time[layer], 1e-3);
}

/** The first of `times[lo..hi)`, which never go down, that's after `t`. */
function firstAfter(times: Float32Array, lo: number, hi: number, t: number): number {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] > t) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/**
 * The moment a fraction of the way through a layer, by the file's clock. The
 * nozzle follows every move, also the ones that print nothing: travels, and
 * trips to the wiper and back.
 */
export function momentAt(parsed: ParsedGcode, layer: number, fraction: number): MomentInFile {
  const { layers, extrusions: ex, travels: tr } = parsed;
  const from = layers.extrusionStart[layer] ?? 0;
  const to = layers.extrusionStart[layer + 1] ?? from;
  if (fraction <= 0 || to <= from) return { upTo: from, nozzle: null };
  if (fraction >= 1) return { upTo: to, nozzle: null };
  const [begin, end] = [layers.start[layer], layers.start[layer + 1]];
  // Layers of a slice under way have no times yet.
  if (!(end > begin)) return { upTo: from + Math.round((to - from) * fraction), nozzle: null };
  const t = begin + (end - begin) * fraction;

  const i = firstAfter(ex.end, from, to, t);
  // The last travel begun by then, if nothing was extruded since.
  const [tFrom, tTo] = [layers.travelStart[layer], layers.travelStart[layer + 1]];
  let j = firstAfter(tr.end, tFrom, tTo, t);
  if (j === tTo || tr.end[j] - tr.took[j] > t) j--;
  const between = (p: Float32Array, a: number, b: number, part: number): [number, number, number] => {
    const k = Math.min(1, Math.max(0, part));
    return [p[a] + (p[b] - p[a]) * k, p[a + 1] + (p[b + 1] - p[a + 1]) * k, p[a + 2] + (p[b + 2] - p[a + 2]) * k];
  };
  const travelled = j >= tFrom && tr.at[j] >= i;
  const more = j + 1 < tTo && tr.at[j + 1] === i;
  if (travelled && (t < tr.end[j] || more || i === to || ex.feature[i] === GAP)) {
    // On its way, or waiting where that travel ended.
    const start = tr.end[j] - tr.took[j];
    return { upTo: i, nozzle: between(tr.ends, j * 6, j * 6 + 3, (t - start) / (tr.took[j] || 1)) };
  }
  if (i === to || ex.feature[i] === GAP) return { upTo: i, nozzle: null };
  const start = Math.max(i > 0 ? ex.end[i - 1] : 0, travelled ? tr.end[j] : 0);
  const part = (t - start) / (ex.end[i] - start || 1);
  return { upTo: part < 0.5 ? i : i + 1, nozzle: between(ex.points, i * 3, i * 3 + 3, part) };
}

/** Segments (exclusive end) made by lines that start before `position` (bytes). */
export function segmentAtOffset(parsed: ParsedGcode, position: number): number {
  const { offset, count } = parsed.extrusions;
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offset[mid] < position) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The layer holding segment `segment` (the last layer starting at or before it). */
export function layerOfSegment(parsed: ParsedGcode, segment: number): number {
  const { extrusionStart, count } = parsed.layers;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (extrusionStart[mid] <= segment) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Where the print is. `layerElapsed` = seconds since the printer's layer
 * last changed (for the estimate inside a layer); null = unknown (the
 * layer's start).
 */
export function livePosition(parsed: ParsedGcode, progress: PrintProgress, layerElapsed: number | null): LivePosition | null {
  const { layers } = parsed;
  const count = layers.count;
  if (count === 0) return null;
  const last = count - 1;
  const end = layers.extrusionStart[count] ?? 0;
  if (progress.done) return { layer: last, upTo: end, nozzle: null, source: "done", layerMismatch: false };

  const layerMismatch = !!progress.totalLayers && progress.totalLayers !== count;
  if (progress.filePosition != null && progress.filePosition >= 0 && parsed.extrusions.count > 0) {
    const upTo = segmentAtOffset(parsed, progress.filePosition);
    const layer = layerOfSegment(parsed, Math.max(0, upTo - 1));
    return { layer, upTo, nozzle: null, source: "file", layerMismatch };
  }
  if (progress.layer != null) {
    // Bambu reports 0 during the start sequence, which the file counts as layer 1.
    const layer = Math.max(0, Math.min(last, progress.layer - 1));
    const speed = progress.speedPercent && progress.speedPercent > 0 ? progress.speedPercent / 100 : 1;
    const time = layerSeconds(layers, layer);
    // Never past the layer's last move on an estimate: the printer says when it's done.
    const fraction = layerElapsed != null ? Math.min(0.99, (layerElapsed * speed) / time) : 0;
    return { layer, ...momentAt(parsed, layer, fraction), source: "layer", layerMismatch };
  }

  if (progress.percent != null) {
    let total = 0;
    for (let i = 0; i < count; i++) total += layers.time[i];
    const target = (Math.max(0, Math.min(100, progress.percent)) / 100) * total;
    let acc = 0;
    for (let i = 0; i < count; i++) {
      const t = layers.time[i];
      if (acc + t >= target || i === last) {
        const fraction = t > 0 ? Math.max(0, Math.min(1, (target - acc) / t)) : 1;
        return { layer: i, ...momentAt(parsed, i, fraction), source: "percent", layerMismatch };
      }
      acc += t;
    }
  }
  return null;
}
