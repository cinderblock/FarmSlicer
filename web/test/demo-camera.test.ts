// The simulated printers' cameras (web/demo/page/camera): where things are,
// and whose picture is drawn when. The drawing itself: web/demo/e2e.
import { describe, expect, test } from "bun:test";
import { Hand, sceneAt } from "../demo/page/camera/pose";
import { nextOf, Pace, periodOf, restAfter, type Viewer } from "../demo/page/camera/turns";
import type { OnBed, Sight } from "../demo/sight";
import { parseGcode } from "../src/components/preview/parser";

const PARKED: [number, number] = [98, 251];
// Two layers of one line each, 50 mm along X and back.
const parsed = parseGcode(`;LAYER_CHANGE
;Z:0.2
;HEIGHT:0.2
;TYPE:Outer wall
;WIDTH:0.45
G1 X100 Y100 Z0.2 F6000
M83
G1 X150 Y100 E2 F600
;LAYER_CHANGE
;Z:0.4
;HEIGHT:0.2
;TYPE:Outer wall
G1 X150 Y100 Z0.4 F6000
G1 X100 Y100 E2 F600
`);
const T = 1_000_000;
const sight = (phase: OnBed["phase"], seconds: number, pace = 1): Sight => ({
  name: "X1C Left",
  model: "Bambu Lab X1 Carbon",
  at: T,
  print: { id: "p", gcode: "", colors: [], phase, seconds, pace: phase === "printing" ? pace : 0 },
});
const { start } = parsed.layers;
const halfway = (layer: number) => (start[layer] + start[layer + 1]) / 2;

describe("what's on the bed, and where the head is", () => {
  test("an empty bed: the head waits, well above it", () => {
    const { upTo, pose } = sceneAt({ name: "", model: "", at: T, print: null }, null, PARKED, T);
    expect(upTo).toBe(0);
    expect(pose).toMatchObject({ x: 98, y: 251 });
    expect(pose.gap).toBeGreaterThan(20);
  });

  test("printing: the nozzle is where the G-code has it, at its layer's height", () => {
    const { layer, pose } = sceneAt(sight("printing", halfway(1)), parsed, PARKED, T);
    expect(layer).toBe(1);
    expect(pose.x).toBeGreaterThan(105);
    expect(pose.x).toBeLessThan(145);
    expect(pose.y).toBeCloseTo(100);
    expect(pose.gap).toBeCloseTo(0.4);
  });

  test("it goes on between two looks, as fast as the print does", () => {
    const sec = (start[1] - start[0]) / 4;
    const at = (now: number, pace: number) => sceneAt(sight("printing", halfway(0), pace), parsed, PARKED, now).pose.x;
    const [before, after, twice] = [at(T, 1), at(T + sec * 500, 1), at(T + sec * 500, 2)];
    expect(after).toBeGreaterThan(before);
    expect(twice - before).toBeCloseTo((after - before) * 2, 0);
  });

  test("paused: the head waits above what's there, which stays", () => {
    const scene = sceneAt(sight("paused", halfway(1)), parsed, PARKED, T + 60_000);
    expect(scene).toMatchObject({ layer: 1, pose: { x: 98, y: 251 } });
    expect(scene.pose.gap).toBeGreaterThan(0.4);
  });

  test("finished: all of it", () => {
    expect(sceneAt(sight("finished", 0), parsed, PARKED, T)).toMatchObject({ layer: 1, upTo: parsed.extrusions.count });
  });

  test("the head glides over when the printer turns to something else", () => {
    const hand = new Hand();
    const [here, there] = [
      { x: 150, y: 100, gap: 10 },
      { x: 98, y: 251, gap: 40 },
    ];
    expect(hand.reach(here, "printing", T)).toEqual(here);
    // Following the print, it's never late.
    expect(hand.reach({ ...here, x: 100 }, "printing", T + 100).x).toBe(100);
    expect(hand.reach(there, "paused", T + 200).x).toBe(100);
    const between = hand.reach(there, "paused", T + 500);
    expect(between.y).toBeGreaterThan(100);
    expect(between.y).toBeLessThan(251);
    expect(hand.still).toBe(false);
    for (let i = 1; i < 60; i++) hand.reach(there, "paused", T + 500 + i * 100);
    expect(hand.still).toBe(true);
    // Nobody was looking: it's just there.
    expect(hand.reach(here, "printing", T + 60_000)).toEqual(here);
  });
});

describe("whose picture is next", () => {
  const viewer = (v: Partial<Viewer>): Viewer => ({ live: false, active: true, ready: true, drawn: T, ...v });

  test("the one that has waited longest for its turn", () => {
    const [idle, active] = [viewer({ active: false }), viewer({})];
    expect(nextOf([idle, active], 0)).toEqual({ viewer: active, due: T + periodOf(active) });
    active.drawn = T + 5000;
    expect(nextOf([idle, active], 0)?.viewer).toBe(idle);
  });

  test("nobody, when all still have one to show", () => {
    expect(nextOf([viewer({ ready: false })], 0)).toBeNull();
  });

  test("not before the rest is over", () => {
    expect(nextOf([viewer({ drawn: 0 })], T)?.due).toBe(T);
  });

  test("watching live goes before the previews behind it", () => {
    const [live, preview] = [viewer({ live: true, drawn: T + 1000 }), viewer({})];
    expect(nextOf([preview], 0)?.due).toBeLessThan(T + 1000);
    expect(nextOf([preview, live], 0)?.viewer).toBe(live);
  });

  test("previews leave the computer alone most of the time", () => {
    expect(40 / (40 + restAfter(false, 40))).toBeLessThanOrEqual(0.25);
  });
});

describe("how large the pictures are", () => {
  test("full size, though the first took seconds", () => {
    const pace = new Pace();
    for (const ms of [4000, 60, 70, 900, 65]) pace.took(ms);
    expect(pace.scale).toBe(1);
    expect(pace.cost).toBeLessThan(100);
  });

  test("smaller where drawing is slow, but never tiny", () => {
    const pace = new Pace();
    for (let i = 0; i < 3; i++) pace.took(900);
    expect(pace.scale).toBeLessThan(1);
    for (let i = 0; i < 50; i++) pace.took(900);
    expect(pace.scale).toBe(0.5);
  });
});
