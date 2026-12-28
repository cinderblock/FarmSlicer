// The divider between a camera's picture and the sliced model
// (components/PlayerCompare.tsx). Pure: web/test/compare.test.ts.

/** Where the divider is. */
export interface Swipe {
  /** The video's part of the picture, from the left; 1: all of it, no model. */
  split: number;
  /** Being dragged. The page around waits until it's let go to rearrange. */
  held: boolean;
}

/** Out of the way, at the right edge: just the video. */
export const AT_REST: Swipe = { split: 1, held: false };

/** Let go this close to the right edge, it goes back there. */
const SNAP = 0.02;

export const isComparing = (s: Swipe) => s.split < 1 && !s.held;

/** `x`: how far across the picture the pointer has it, 0 to 1. */
export const dragged = (x: number): Swipe => ({ split: Math.min(1, Math.max(0, x)), held: true });

export const released = (s: Swipe): Swipe => (s.split > 1 - SNAP ? AT_REST : { split: s.split, held: false });

/** What a key does to it; null: nothing. */
export function keyed(s: Swipe, key: string, big: boolean): Swipe | null {
  const step = big ? 0.1 : 0.02;
  const to = (split: number): Swipe => ({ split: Math.min(1, Math.max(0, Math.round(split * 100) / 100)), held: false });
  if (key === "ArrowLeft" || key === "ArrowDown") return to(s.split - step);
  if (key === "ArrowRight" || key === "ArrowUp") return to(s.split + step);
  if (key === "Home") return to(0);
  if (key === "End") return to(1);
  return null;
}

/** Why there's no model to compare the picture with. */
export function noModel(print: { name: string | null } | null | undefined, printing: boolean): string {
  if (!print) return printing ? "No model: FarmSlicer didn't send this print." : "No model: nothing is printing.";
  return print.name ? "No model: this print has no G-code to show." : "No model: you don't have permission to see this print.";
}
