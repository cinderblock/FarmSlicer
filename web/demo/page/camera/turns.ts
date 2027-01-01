// Whose picture is drawn next, and when. Pure: web/test/demo-camera.test.ts.
//
// One at a time, with a rest after each that follows from how long it took,
// so the demo never keeps a visitor's computer busy.

/** Somebody looking at a printer's camera. */
export interface Viewer {
  /** Full size, as it happens; else a small preview. */
  live: boolean;
  /** A preview of a printer that's busy. */
  active: boolean;
  /** It has the last picture, and can take another. */
  ready: boolean;
  /** When its last picture was begun (ms). */
  drawn: number;
}

/** Milliseconds from one picture to the next: previews as on a real farm
 *  (src/camera/mod.rs), the live view at a pace that suits a drawing. */
export const periodOf = (v: Pick<Viewer, "live" | "active">) => (v.live ? 1000 / 12 : v.active ? 500 : 2000);

/** While somebody watches live, previews come this much less often. */
const BEHIND = 6;

/** How long to rest after a picture that takes `cost` ms. Over half of that
 *  is the browser making a JPEG of it, which keeps little else waiting. */
export const restAfter = (live: boolean, cost: number) => cost * (live ? 0.3 : 3);

/** The viewer whose picture is due first, and when; null when nobody waits. */
export function nextOf<V extends Viewer>(viewers: Iterable<V>, rested: number): { viewer: V; due: number } | null {
  let next: { viewer: V; due: number } | null = null;
  const watched = [...viewers].some((v) => v.live);
  for (const viewer of viewers) {
    if (!viewer.ready) continue;
    const due = viewer.drawn + periodOf(viewer) * (watched && !viewer.live ? BEHIND : 1);
    if (!next || due < next.due) next = { viewer, due };
  }
  return next && { ...next, due: Math.max(next.due, rested) };
}

/** Pictures this much smaller are tried when they take long to draw (ms). */
const SIZES = [1, 0.75, 0.5];
const LONG = 350;
/** Until it's known. */
const GUESS = 80;

/** How long a viewer's pictures take, and so how large they should be. */
export class Pace {
  private step = 0;
  /** The last one's. The first takes far longer: the graphics card's programs are made then. */
  private last: number | null = null;
  cost = GUESS;

  /** Of the full size. */
  get scale(): number {
    return SIZES[this.step];
  }

  took(ms: number) {
    // One alone that took long says little: the computer was busy.
    if (this.last !== null) this.cost = Math.min(ms, this.last);
    this.last = ms;
    if (this.cost < LONG || this.step === SIZES.length - 1) return;
    this.step++;
    this.last = null;
    this.cost = GUESS;
  }
}
