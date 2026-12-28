// The shape of each printer's camera picture (width / height), so what shows
// it can have that shape instead of black bars: few are 16:9. Known from the
// first picture on, and remembered for the next visit.

import { useSyncExternalStore } from "react";

const KEY = "farmslicer.camera.pictures";
const USUAL = 16 / 9;

const sane = (v: unknown): v is number => typeof v === "number" && v > 0.3 && v < 4;

function read(): Map<string, number> {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return new Map(Object.entries(kept ?? {}).filter((e): e is [string, number] => sane(e[1])));
  } catch {
    // Private window, blocked storage, or not ours: they're learned again.
    return new Map();
  }
}

let pictures: Map<string, number> | null = null;
const known = () => (pictures ??= read());
const listeners = new Set<() => void>();

/** A picture of this size came from the printer's camera. */
export function sawPicture(printerId: string, width: number, height: number) {
  const shape = Math.round((width / height) * 1e4) / 1e4;
  if (!sane(shape) || known().get(printerId) === shape) return;
  known().set(printerId, shape);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(known())));
  } catch {
    // As above.
  }
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Width / height of the printer's camera picture; 16:9 until one was seen. */
export function usePicture(printerId: string | null | undefined): number {
  return useSyncExternalStore(subscribe, () => (printerId ? known().get(printerId) : undefined) ?? USUAL);
}
