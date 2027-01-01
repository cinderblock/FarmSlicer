import { describe, expect, test } from "bun:test";
import { axes, cameraOf, lensMesh, pixelOf, printerCamera, rayAt, WIDEST, type Vec3 } from "../src/printerCameras";

const x1c = printerCamera("Bambu Lab X1 Carbon")!;
const h2d = printerCamera("Bambu Lab H2D")!;
const off = (a: [number, number] | null, b: [number, number]) => (a ? Math.hypot(a[0] - b[0], a[1] - b[1]) : Infinity);

test("only cameras we've measured", () => {
  expect(printerCamera("Bambu Lab A1")).toBeNull();
  expect(printerCamera("toString")).toBeNull();
  expect(printerCamera(undefined)).toBeNull();
});

test("only a printer that has its camera has a view from it", () => {
  const printer = { machine_profile: "Bambu Lab X1 Carbon", configured: true, capabilities: { camera: true } };
  expect(cameraOf(printer)).toBe(x1c);
  expect(cameraOf({ ...printer, capabilities: { camera: false } })).toBeNull();
  expect(cameraOf({ ...printer, capabilities: null })).toBeNull();
  expect(cameraOf({ ...printer, configured: false })).toBeNull();
  expect(cameraOf({ ...printer, machine_profile: "Voron 2.4 350" })).toBeNull();
  expect(cameraOf(null)).toBeNull();
});

describe("where real prints are in the picture", () => {
  // Bed X and Y, height on the print, height printed so far, pixel in a frame of the recording.
  const seen: [typeof x1c, number, number, number, number, [number, number]][] = [
    // One X1C: a 12.6 mm tall part and its prime tower, by the back left corner.
    [x1c, 80, 87.5, 12.6, 12.6, [1070, 556]],
    [x1c, 119.4, 80.3, 12.6, 12.6, [1247, 522]],
    [x1c, 15, 217.8, 12.6, 12.6, [105, 529]],
    [x1c, 48, 217.8, 0.4, 12.6, [237, 576]],
    // Another X1C, 52 mm up: the brim's point nearest the camera.
    [x1c, 115.5, 118.5, 0.2, 52, [975, 823]],
    // The H2D: clips all over the bed, then the foot of a part 61 mm tall.
    [h2d, 60.5, 81.6, 0.1, 0.6, [890, 559]],
    [h2d, 54.8, 208.4, 0.1, 0.6, [397, 438]],
    [h2d, 293.5, 81.6, 0.1, 0.6, [1340, 417]],
    [h2d, 134.5, 112.5, 0.2, 61.3, [988, 739]],
    [h2d, 217.5, 118, 0.2, 61.3, [1135, 647]],
  ];
  for (const [camera, x, y, z, printed, pixel] of seen)
    test(`${camera === x1c ? "X1C" : "H2D"} ${x}, ${y} at ${z} of ${printed} mm`, () => {
      // Within 2% of the picture's width: units of a model aren't mounted identically.
      expect(off(pixelOf(camera, [x, y, z - printed]), pixel)).toBeLessThan(camera.width * 0.02);
    });
});

test("a pixel's ray goes back to the pixel", () => {
  for (const c of [x1c, h2d]) {
    const { right, up, forward } = axes(c);
    for (const [x, y] of [[c.width / 2, c.height / 2], [100, 300], [1500, 900], [900, 40]]) {
      const [a, b] = rayAt(c, x, y);
      const point = c.position.map((p, i) => p + 200 * (forward[i] + a * right[i] + b * up[i])) as Vec3;
      expect(off(pixelOf(c, point), [x, y])).toBeLessThan(0.01);
    }
  }
});

test("nothing behind the camera is seen", () => {
  expect(pixelOf(x1c, [-300, -200, 0])).toBeNull();
});

test("the lens mesh covers the picture, with finite rays", () => {
  for (const c of [x1c, h2d]) {
    const m = lensMesh(c, 8, 6);
    expect(m.picture.length).toBe(9 * 7 * 2);
    expect(m.index.length).toBe(8 * 6 * 6);
    expect([...m.picture.slice(0, 2)]).toEqual([-1, 1]);
    expect([...m.picture.slice(-2)]).toEqual([1, -1]);
    const furthest = Math.tan(WIDEST) + 1e-6;
    for (let i = 0; i < m.rays.length; i += 2) expect(Math.hypot(m.rays[i], m.rays[i + 1])).toBeLessThanOrEqual(furthest);
    // Rays keep their order across the picture: it isn't folded.
    for (let k = 1; k <= 8; k++) expect(m.rays[(27 + k) * 2]).toBeGreaterThan(m.rays[(27 + k - 1) * 2]);
  }
});
