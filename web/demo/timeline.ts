// When a plate's layers start: what a simulated printer goes by.
import { parseGcode } from "../src/components/preview/parser";
import type { Timeline } from "./recording";

const tenth = (n: number) => Math.round(n * 10) / 10;

export function timelineOf(gcode: Uint8Array): Timeline {
  const { layers, extrusions } = parseGcode(gcode);
  const start: number[] = [];
  const offset: number[] = [];
  for (let i = 0; i < layers.count; i++) {
    start.push(tenth(layers.start[i]));
    offset.push(extrusions.offset[layers.extrusionStart[i]] ?? gcode.length);
  }
  return { start, offset, seconds: tenth(layers.start[layers.count] ?? 0), bytes: gcode.length };
}
