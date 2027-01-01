// The print on the bed, as far as it has come: the G-code's own beads. What
// a camera sees of them is the sides of the outer walls, and the tops where
// nothing came after, so that's all there is of them here.
import * as THREE from "three";
import { toolColors } from "../../../src/components/preview/colors";
import { GAP, type ParsedGcode } from "../../../src/components/preview/types";
import { Kind, type Solids } from "./solids";

/** The most filaments a print is drawn with (pencil.ts has a pencil for each). */
export const INKS = 16;

const OUTSIDE = ["Outer wall", "Overhang wall", "Support", "Support interface", "Support transition", "Prime tower", "Skirt", "Brim"];
const ON_TOP = ["Top surface", "Ironing", "Bridge", "Overhang wall", "Brim", "Skirt"];

/** `uAs`: 0, a bead's side; 1, its top; 2, the shadow of its side on the bed. */
const VERTEX = /* glsl */ `
in vec3 aFrom, aTo; in vec3 aSize;
uniform float uAs, uBed;
uniform vec3 uLight;
out vec3 vFaces; out vec3 vPlace; out vec2 vOn; out float vRing; flat out float vInk;
void main() {
  vec3 at = mix(aFrom, aTo, position.x);
  vec2 run = aTo.xy - aFrom.xy; run /= max(length(run), 1e-5);
  vec2 across = vec2(-run.y, run.x);
  vOn = vec2(0.0); vRing = 0.0; vInk = aSize.z;
  vFaces = vec3(0.0, 0.0, 1.0);
  if (uAs == 1.0) {
    at.xy += across * position.y * aSize.x * 0.52 + run * (position.x - 0.5) * aSize.x * 0.5;
  } else {
    at.z -= (0.5 - position.y * 0.5) * aSize.y * 1.05;
    vFaces = vec3(across, 0.0);
    // Every few layers a line shows, as they do on a real print.
    vRing = 1.0 - smoothstep(0.0, 0.22, abs(mod(aFrom.z, 2.4) - 0.4));
  }
  if (uAs == 2.0) {
    at.xy -= uLight.xy / uLight.z * at.z;
    at.z = 0.06; vFaces = vec3(0.0, 0.0, 1.0); vRing = 0.0; vInk = 0.0;
  }
  at.z += uBed;
  vPlace = at;
  gl_Position = projectionMatrix * viewMatrix * vec4(at, 1.0);
}`;

/** Some of the G-code's segments, each drawn as one quad. */
class Beads {
  readonly geometry = new THREE.InstancedBufferGeometry();
  private readonly at: Uint32Array;
  private readonly from: THREE.InstancedBufferAttribute;
  private readonly to: THREE.InstancedBufferAttribute;
  private readonly size: THREE.InstancedBufferAttribute;
  private count = 0;

  /** Room for `room` segments. */
  constructor(room: number) {
    this.at = new Uint32Array(room);
    [this.from, this.to, this.size] = [0, 1, 2].map(() => new THREE.InstancedBufferAttribute(new Float32Array(room * 3), 3));
    this.geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
    this.geometry.setIndex([0, 1, 2, 0, 2, 3]);
    this.geometry.setAttribute("aFrom", this.from);
    this.geometry.setAttribute("aTo", this.to);
    this.geometry.setAttribute("aSize", this.size);
  }

  /** Hold these segments instead, in file order. */
  hold({ extrusions: e }: ParsedGcode, segments: Iterable<number>) {
    let k = 0;
    for (const i of segments) {
      this.at[k] = i;
      for (let c = 0; c < 3; c++) {
        this.from.array[k * 3 + c] = e.points[i * 3 + c];
        this.to.array[k * 3 + c] = e.points[i * 3 + 3 + c];
      }
      this.size.array[k * 3] = e.size[i * 2] / 1000;
      this.size.array[k * 3 + 1] = e.size[i * 2 + 1] / 1000;
      this.size.array[k * 3 + 2] = (e.tool[i] % (INKS - 1)) + 1;
      k++;
    }
    this.count = k;
    for (const a of [this.from, this.to, this.size]) a.needsUpdate = true;
  }

  /** Draw those before segment `end` only. */
  upTo(end: number) {
    let [lo, hi] = [0, this.count];
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.at[mid] < end) lo = mid + 1;
      else hi = mid;
    }
    this.geometry.instanceCount = lo;
  }
}

export class Print {
  readonly parsed: ParsedGcode;
  /** Each pencil's colour, 0 to 1. */
  readonly inks: THREE.Color[];
  readonly group = new THREE.Group();
  private readonly walls: Beads;
  private readonly tops: Beads;
  /** The layer under way and the one it's on: their tops are still open. */
  private readonly fresh: Beads;
  private freshAt = -1;
  private readonly bed = { value: 0 };

  constructor(parsed: ParsedGcode, colors: (string | null)[], solids: Solids) {
    this.parsed = parsed;
    // As the layer view has them (`#rrggbb`), not worked out again in linear light.
    this.inks = toolColors(parsed, colors).slice(0, INKS - 1).map((c) => new THREE.Color().setStyle(c, THREE.LinearSRGBColorSpace));
    const { extrusions: e, info, layers } = parsed;
    const custom = info.features.indexOf("Custom");
    const made = (names: string[]) => {
      const among = new Set(names.map((n) => info.features.indexOf(n)));
      const found: number[] = [];
      for (let i = 0; i < e.count; i++) if (e.feature[i] !== GAP && e.feature[i] !== custom && among.has(e.feature[i])) found.push(i);
      const beads = new Beads(found.length);
      beads.hold(parsed, found);
      return beads;
    };
    this.walls = made(OUTSIDE);
    this.tops = made(ON_TOP);
    let most = 0;
    for (let l = 0; l < layers.count; l++) most = Math.max(most, layers.extrusionStart[l + 1] - layers.extrusionStart[Math.max(0, l - 1)]);
    this.fresh = new Beads(most);

    for (const [beads, as, kind, tone] of [
      [this.walls, 0, Kind.print, 1],
      [this.tops, 1, Kind.print, 1],
      [this.fresh, 1, Kind.print, 1],
      [this.walls, 2, Kind.shadow, 0.3],
    ] as const) {
      const mesh = new THREE.Mesh(beads.geometry, solids.material(kind, tone, VERTEX, { uAs: { value: as }, uBed: this.bed }));
      mesh.frustumCulled = false;
      this.group.add(mesh);
    }
  }

  /** Show it up to segment `upTo`, in layer `layer`, on a bed this high. */
  show(layer: number, upTo: number, bed: number) {
    const { parsed, fresh } = this;
    if (this.freshAt !== layer) {
      this.freshAt = layer;
      fresh.hold(parsed, this.segments(layer));
    }
    for (const b of [this.walls, this.tops, fresh]) b.upTo(upTo);
    this.bed.value = bed;
  }

  private *segments(layer: number): Generator<number> {
    const { extrusions: e, info, layers } = this.parsed;
    const custom = info.features.indexOf("Custom");
    const end = layers.extrusionStart[layer + 1];
    for (let i = layers.extrusionStart[Math.max(0, layer - 1)]; i < end; i++) if (e.feature[i] !== GAP && e.feature[i] !== custom) yield i;
  }

  dispose() {
    for (const mesh of this.group.children as THREE.Mesh<THREE.BufferGeometry, THREE.Material>[]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }
}
