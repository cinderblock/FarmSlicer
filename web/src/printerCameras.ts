// Where printers' built-in cameras are and what their lenses do to a
// straight line, so a G-code render can be drawn exactly as the camera sees
// the print. Pure maths, no DOM or three.js: web/test/printerCameras.test.ts.
//
// These cameras are fixed to the frame, and on these printers the bed drops
// as the print grows, so the layer being printed is always at the nozzle's
// height. A camera is therefore described once, in the bed's X and Y and
// with Z above the nozzle's tip, and a print's own Z shifts with the layer.
//
// Measured from the printers' own recordings: points of finished prints
// (clips all over the bed, corners of tall parts) whose place in the G-code
// is known, fitted by least squares (plans/print-videos.md). Units of one
// model aren't mounted identically: expect 1-2% of the picture's width.

export type Vec3 = [number, number, number];

export interface PrinterCamera {
  /** The picture, px. */
  width: number;
  height: number;
  /** Bed X and Y, and Z above the nozzle's tip, mm. */
  position: Vec3;
  /** Degrees. Yaw 0 looks along +Y, negative turns towards +X. */
  yaw: number;
  /** Negative looks down. */
  pitch: number;
  roll: number;
  /** Pixels per radian at the centre. */
  focal: number;
  /** How the lens bends: a ray `a` radians off its axis lands
   *  `focal * a * (1 + curve * a²)` px from its centre. */
  curve: number;
  /** The lens's centre off the picture's, px (right, down). */
  centre: [number, number];
}

const CAMERAS: Record<string, PrinterCamera> = {
  // The middle of three printers' cameras.
  "Bambu Lab X1 Carbon": {
    width: 1760,
    height: 1080,
    position: [-41.6, 24.3, 22.3],
    yaw: -54.3,
    pitch: -8.9,
    roll: -0.1,
    focal: 1326,
    curve: -0.196,
    centre: [0, 0],
  },
  "Bambu Lab H2D": {
    width: 1680,
    height: 1080,
    position: [-39.1, 2.2, 34.9],
    yaw: -45.3,
    pitch: -14.5,
    roll: 0.8,
    focal: 1088,
    curve: -0.164,
    centre: [-62, -7],
  },
};

/** The camera of a printer model (`machine_profile`), when we know it. */
export function printerCamera(model: string | null | undefined): PrinterCamera | null {
  return model && Object.hasOwn(CAMERAS, model) ? CAMERAS[model] : null;
}

/** This very printer's camera: null too when it has none, whatever its model usually has. */
export function cameraOf(
  printer: { machine_profile: string; configured: boolean; capabilities: { camera: boolean } | null } | null | undefined,
): PrinterCamera | null {
  return printer?.configured && printer.capabilities?.camera ? printerCamera(printer.machine_profile) : null;
}

/** Which way the camera's right, up and forward point. */
export function axes(c: PrinterCamera): { right: Vec3; up: Vec3; forward: Vec3 } {
  const rad = Math.PI / 180;
  const [sy, cy] = [Math.sin(c.yaw * rad), Math.cos(c.yaw * rad)];
  const [sp, cp] = [Math.sin(c.pitch * rad), Math.cos(c.pitch * rad)];
  const [sr, cr] = [Math.sin(c.roll * rad), Math.cos(c.roll * rad)];
  // Level, then rolled about the view.
  const right: Vec3 = [cy, sy, 0];
  const up: Vec3 = [sy * sp, -cy * sp, cp];
  const mix = (a: Vec3, b: Vec3, s: number, t: number): Vec3 => [a[0] * s + b[0] * t, a[1] * s + b[1] * t, a[2] * s + b[2] * t];
  return { right: mix(right, up, cr, sr), up: mix(up, right, cr, -sr), forward: [-sy * cp, cy * cp, sp] };
}

/** Rays further off the axis than this aren't drawn: a flat projection
 *  (what 3D graphics make) stretches without end towards 90°. */
export const WIDEST = 1.2;

/** How far off the axis (radians) the ray through a point `r` px from the
 *  lens's centre is. */
function angleAt(c: PrinterCamera, r: number): number {
  let [lo, hi] = [0, WIDEST];
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (c.focal * mid * (1 + c.curve * mid * mid) < r) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** The ray through a pixel, as its slopes right and up per unit forward. */
export function rayAt(c: PrinterCamera, x: number, y: number): [number, number] {
  const dx = x - (c.width / 2 + c.centre[0]);
  const dy = c.height / 2 + c.centre[1] - y;
  const r = Math.hypot(dx, dy);
  if (r < 1e-9) return [0, 0];
  const slope = Math.tan(angleAt(c, r)) / r;
  return [dx * slope, dy * slope];
}

/** The pixel a point (bed X and Y, Z above the nozzle's tip) is seen at;
 *  null behind the camera. */
export function pixelOf(c: PrinterCamera, point: Vec3): [number, number] | null {
  const { right, up, forward } = axes(c);
  const d = [point[0] - c.position[0], point[1] - c.position[1], point[2] - c.position[2]];
  const dot = (v: Vec3) => v[0] * d[0] + v[1] * d[1] + v[2] * d[2];
  const [x, y, z] = [dot(right), dot(up), dot(forward)];
  if (z <= 0) return null;
  const side = Math.hypot(x, y);
  const a = Math.atan2(side, z);
  const r = side > 0 ? (c.focal * a * (1 + c.curve * a * a)) / side : 0;
  return [c.width / 2 + c.centre[0] + x * r, c.height / 2 + c.centre[1] - y * r];
}

export interface LensMesh {
  /** x, y per corner: the picture from -1 to 1, up. */
  picture: Float32Array;
  /** The ray's slopes per corner. */
  rays: Float32Array;
  index: Uint32Array;
  /** The slopes' ranges: what a flat picture must cover to be bent into this one. */
  left: number;
  right: number;
  bottom: number;
  top: number;
}

/** The picture cut in small cells, to bend a flat render as the lens does. */
export function lensMesh(c: PrinterCamera, columns = 64, rows = 40): LensMesh {
  const picture = new Float32Array((columns + 1) * (rows + 1) * 2);
  const rays = new Float32Array(picture.length);
  const index: number[] = [];
  let [left, right, bottom, top] = [0, 0, 0, 0];
  for (let j = 0, i = 0; j <= rows; j++)
    for (let k = 0; k <= columns; k++, i += 2) {
      const [u, v] = [k / columns, j / rows];
      picture[i] = u * 2 - 1;
      picture[i + 1] = 1 - v * 2;
      const [x, y] = rayAt(c, u * c.width, v * c.height);
      rays[i] = x;
      rays[i + 1] = y;
      left = Math.min(left, x);
      right = Math.max(right, x);
      bottom = Math.min(bottom, y);
      top = Math.max(top, y);
      if (j < rows && k < columns) {
        const a = i / 2;
        const below = a + columns + 1;
        index.push(a, below, a + 1, a + 1, below, below + 1);
      }
    }
  return { picture, rays, index: new Uint32Array(index), left, right, bottom, top };
}
