// What a simulated printer's camera has in front of it: the service worker
// says (worker/cameras.ts), and the page's camera draws it (page/camera).
import type { Phase } from "./worker/clock";

/** The print on the bed, or what's left of it. */
export interface OnBed {
  id: string;
  /** Where its G-code is. */
  gcode: string;
  /** Each filament slot's colour, null where nobody said. */
  colors: (string | null)[];
  phase: Exclude<Phase, "uploading">;
  /** Where it is by the G-code's own clock, and how much of that passes per second. */
  seconds: number;
  pace: number;
}

export interface Sight {
  name: string;
  /** Base model, e.g. "Bambu Lab X1 Carbon". */
  model: string;
  /** When this was so (ms). */
  at: number;
  /** null: an empty bed. */
  print: OnBed | null;
}

/** Where the print is `now`, a little after the sight was asked for. */
export const secondsAt = ({ at, print }: Sight, now: number): number => (print ? print.seconds + Math.max(0, (now - at) / 1000) * print.pace : 0);
