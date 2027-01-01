// The demo farm's models: 3DBenchy from its makers' repository (CC0 since
// April 2025, https://www.3dbenchy.com/license/), and a few parts of our
// own, made here so nobody else's licence applies. Run by record.sh:
//
//   bun web/demo/record/models.ts <folder to write to>
import { createHash } from "crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { ShapeUtils, Vector2 } from "three";

type Point = [number, number];
type Triangle = [number[], number[], number[]];

const BENCHY = {
  // Pinned to a commit, and checked: a moved file must not change the demo.
  url: "https://raw.githubusercontent.com/CreativeTools/3DBenchy/b542785f9642ab39db8a778a0ccc934b3ebd829a/Single-part/3DBenchy.3mf",
  sha256: "74ec6ee3dba54a4973bad319c13e4d7df20a860ef82209912adceedeb8e8e643",
};

const circle = (cx: number, cy: number, r: number, n = 48): Point[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  });

/** A closed solid: `outline` (counter-clockwise) with `holes`, `height` tall from z0. */
function extrude(outline: Point[], holes: Point[][], height: number, z0 = 0): Triangle[] {
  const vec = (p: Point) => new Vector2(p[0], p[1]);
  const all = [outline, ...holes].flat();
  const faces = ShapeUtils.triangulateShape(
    outline.map(vec),
    holes.map((h) => [...h].reverse().map(vec)),
  );
  // triangulateShape numbers the points in the order it was given them.
  const points = [...outline, ...holes.flatMap((h) => [...h].reverse())];
  if (points.length !== all.length) throw new Error("a point got lost");
  const at = (i: number, z: number) => [points[i][0], points[i][1], z];
  const out: Triangle[] = [];
  for (const [a, b, c] of faces) {
    out.push([at(a, z0 + height), at(b, z0 + height), at(c, z0 + height)]);
    out.push([at(c, z0), at(b, z0), at(a, z0)]);
  }
  const wall = (ring: Point[], inwards: boolean) => {
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % ring.length];
      const [a, b] = inwards ? [q, p] : [p, q];
      const [lo, hi] = [z0, z0 + height];
      out.push([[...a, lo], [...b, lo], [...b, hi]], [[...a, lo], [...b, hi], [...a, hi]]);
    }
  };
  wall(outline, false);
  for (const h of holes) wall(h, true);
  return out;
}

/** The same solid with its axes moved: (x, y, z) → f(x, y, z), keeping handedness. */
const move = (tris: Triangle[], f: (p: number[]) => number[]): Triangle[] =>
  tris.map((t) => t.map(f) as Triangle);

function stl(name: string, tris: Triangle[]): Uint8Array {
  const out = new DataView(new ArrayBuffer(84 + tris.length * 50));
  [...`FarmSlicer demo: ${name}`].forEach((c, i) => out.setUint8(i, c.charCodeAt(0)));
  out.setUint32(80, tris.length, true);
  tris.forEach(([a, b, c], i) => {
    const u = b.map((v, k) => v - a[k]);
    const v = c.map((w, k) => w - a[k]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const len = Math.hypot(...n) || 1;
    [...n.map((x) => x / len), ...a, ...b, ...c].forEach((x, k) => out.setFloat32(84 + i * 50 + k * 4, x, true));
  });
  return new Uint8Array(out.buffer);
}

/** A planter whose scalloped wall turns as it rises. */
function planter(): Triangle[] {
  const [height, wall, floor, lobes, n, rings] = [95, 2.6, 3, 9, 126, 48];
  const radius = (z: number) => 34 + 13 * (z / height) ** 1.4;
  const point = (i: number, z: number, inset: number) => {
    const a = (i / n) * Math.PI * 2;
    const r = radius(z) + 2.4 * Math.cos(lobes * a) - inset;
    const turned = a + (z / height) * 0.9;
    return [r * Math.cos(turned), r * Math.sin(turned), z];
  };
  const out: Triangle[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[]) => out.push([a, b, c], [a, c, d]);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    for (let k = 0; k < rings; k++) {
      const [z0, z1] = [(k / rings) * height, ((k + 1) / rings) * height];
      quad(point(i, z0, 0), point(j, z0, 0), point(j, z1, 0), point(i, z1, 0));
      const [y0, y1] = [floor + (k / rings) * (height - floor), floor + ((k + 1) / rings) * (height - floor)];
      quad(point(j, y0, wall), point(i, y0, wall), point(i, y1, wall), point(j, y1, wall));
    }
    quad(point(i, height, 0), point(j, height, 0), point(j, height, wall), point(i, height, wall));
    out.push([[0, 0, 0], point(j, 0, 0), point(i, 0, 0)]);
    out.push([[0, 0, floor], point(i, floor, wall), point(j, floor, wall)]);
  }
  return out;
}

/** An L-shaped shelf bracket, printed on its side: the strong way round. */
function bracket(): Triangle[] {
  const profile: Point[] = [
    [0, 0],
    [70, 0],
    [70, 6],
    [26, 6],
    [6, 26],
    [6, 60],
    [0, 60],
  ];
  // Screw holes would run across the layers; slots through the profile don't
  // need support: a cable slot in the gusset.
  return extrude(profile, [circle(12, 12, 3.2, 32)], 24);
}

/** A spur gear: 24 teeth, module 2, 20° pressure angle, a keyed 8 mm bore. */
function gear(): Triangle[] {
  const [teeth, m, pressure] = [24, 2, (20 * Math.PI) / 180];
  const pitch = (teeth * m) / 2;
  const base = pitch * Math.cos(pressure);
  const [tip, root] = [pitch + m, pitch - 1.25 * m];
  const inv = (r: number) => {
    const a = Math.acos(Math.min(1, base / r));
    return Math.tan(a) - a;
  };
  const half = Math.PI / (2 * teeth) + Math.tan(pressure) - pressure;
  const outline: Point[] = [];
  for (let t = 0; t < teeth; t++) {
    const mid = (t / teeth) * Math.PI * 2;
    const flank = Array.from({ length: 9 }, (_, i) => {
      const r = Math.max(base, root) + (i / 8) * (tip - Math.max(base, root));
      return { r, a: half - inv(r) };
    });
    const at = (r: number, a: number) => outline.push([r * Math.cos(mid + a), r * Math.sin(mid + a)]);
    at(root, -half);
    for (const f of flank) at(f.r, -f.a);
    for (const f of [...flank].reverse()) at(f.r, f.a);
    at(root, half);
  }
  const bore: Point[] = circle(0, 0, 4, 64).map(([x, y]) => (x > 3.2 ? [3.2, y] : [x, y]));
  const windows = Array.from({ length: 6 }, (_, i) => {
    const a = ((i + 0.5) / 6) * Math.PI * 2;
    return circle(13 * Math.cos(a), 13 * Math.sin(a), 4.2, 36);
  });
  return extrude(outline, [bore, ...windows], 9);
}

/** A clip that holds a cable to a shelf edge, lying flat. */
function clip(): Triangle[] {
  const ring: Point[] = [];
  const [cx, cy, inner, outer, open] = [0, 0, 4, 6.4, 0.7];
  for (let i = 0; i <= 40; i++) {
    const a = open + (i / 40) * (Math.PI * 2 - 2 * open);
    ring.push([cx + outer * Math.cos(a), cy + outer * Math.sin(a)]);
  }
  for (let i = 40; i >= 0; i--) {
    const a = open + (i / 40) * (Math.PI * 2 - 2 * open);
    ring.push([cx + inner * Math.cos(a), cy + inner * Math.sin(a)]);
  }
  const foot: Point[] = [
    [-24, -7.6],
    [3, -7.6],
    [3, -5],
    [-24, -5],
  ];
  return [...extrude(ring, [], 8), ...extrude(foot, [circle(-17, -6.3, 0.4, 12)], 8)];
}

const out = process.argv[2];
if (!out) throw new Error("say where to write the models");
mkdirSync(out, { recursive: true });

const benchy = join(out, "3DBenchy.3mf");
if (!existsSync(benchy)) {
  const res = await fetch(BENCHY.url);
  if (!res.ok) throw new Error(`3DBenchy: HTTP ${res.status}`);
  writeFileSync(benchy, new Uint8Array(await res.arrayBuffer()));
}
const got = createHash("sha256").update(readFileSync(benchy)).digest("hex");
if (got !== BENCHY.sha256) throw new Error(`3DBenchy.3mf isn't the file this was written for (sha256 ${got})`);

for (const [name, tris] of Object.entries({
  "Twisted planter": planter(),
  "Shelf bracket": move(bracket(), ([x, y, z]) => [x - 35, y - 30, z]),
  "Spur gear 24T": gear(),
  "Cable clip": clip(),
})) {
  writeFileSync(join(out, `${name}.stl`), stl(name, tris));
  console.log(`${name}: ${tris.length} triangles`);
}
