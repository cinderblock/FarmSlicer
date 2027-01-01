// The first of two passes: what is where. Simple solids, and for each point
// of the picture the way its surface faces, how far it is, what it belongs
// to, and how dark it is. pencil.ts draws from that.
import * as THREE from "three";
import { axes, type LensMesh, lensMesh, type PrinterCamera, type Vec3 } from "../../../src/printerCameras";

/** What things belong to: each gets its own strokes, and a line where it
 *  meets another. pencil.ts knows `bed`, `shadow`, `print`, and the heads. */
export const Kind = {
  wall: 1,
  panel: 2,
  band: 3,
  rod: 4,
  sheet: 5,
  bed: 6,
  shadow: 7,
  print: 8,
  head: 9,
  darkHead: 10,
  deep: 11,
  tab: 12,
} as const;
type Belongs = (typeof Kind)[keyof typeof Kind];

const FRAGMENT = /* glsl */ `
precision highp float;
in vec3 vFaces; in vec3 vPlace; in vec2 vOn; in float vRing; flat in float vInk;
uniform float uTone, uKind, uSigned; uniform vec3 uLight, uEye, uForward; uniform sampler2D uSign;
layout(location = 0) out vec4 outShape;
layout(location = 1) out vec4 outLook;
/** A direction as two numbers: an octahedron, unfolded. */
vec2 folded(vec3 n) {
  n /= abs(n.x) + abs(n.y) + abs(n.z);
  return n.z >= 0.0 ? n.xy : (1.0 - abs(n.yx)) * vec2(n.x < 0.0 ? -1.0 : 1.0, n.y < 0.0 ? -1.0 : 1.0);
}
void main() {
  vec3 n = normalize(vFaces);
  if (dot(n, uEye - vPlace) < 0.0) n = -n;
  float lit = 0.5 + 0.5 * dot(n, uLight);
  float tone = uTone * (vInk > 0.5 ? mix(0.12, 1.12, smoothstep(0.3, 0.95, lit)) : mix(0.42, 1.08, lit * lit));
  if (uSigned > 0.5) tone *= texture(uSign, vOn).r;
  outShape = vec4(folded(n), dot(vPlace - uEye, uForward), uKind);
  outLook = vec4(clamp(tone, 0.0, 1.0), vInk / 255.0, vRing, 1.0);
}`;

const VERTEX = /* glsl */ `
out vec3 vFaces; out vec3 vPlace; out vec2 vOn; out float vRing; flat out float vInk;
void main() {
  vec4 at = modelMatrix * vec4(position, 1.0);
  vPlace = at.xyz; vFaces = mat3(modelMatrix) * normal; vOn = uv; vRing = 0.0; vInk = 0.0;
  gl_Position = projectionMatrix * viewMatrix * at;
}`;

const vector = (v: readonly number[]) => new THREE.Vector3(v[0], v[1], v[2]);

type Range = [from: number, to: number];

/** What one camera sees, and the solids to build it from. Millimetres, in
 *  the bed's X and Y. */
export class Solids {
  readonly camera: PrinterCamera;
  readonly lens: LensMesh;
  readonly scene = new THREE.Scene();
  readonly eye = new THREE.PerspectiveCamera();
  /** Towards the light: over the camera's left shoulder. */
  private readonly light: THREE.Vector3;
  private readonly forward: THREE.Vector3;

  constructor(camera: PrinterCamera) {
    this.camera = camera;
    this.lens = lensMesh(camera);
    const view = axes(camera);
    const [right, up, forward] = [view.right, view.up, view.forward].map(vector);
    this.forward = forward;
    this.light = right.clone().multiplyScalar(-0.75).addScaledVector(forward, -0.55).add(new THREE.Vector3(0, 0, 0.95)).normalize();
    const { left, right: to, bottom, top } = this.lens;
    this.eye.projectionMatrix.makePerspective(left * 2, to * 2, top * 2, bottom * 2, 2, 1500);
    this.eye.projectionMatrixInverse.copy(this.eye.projectionMatrix).invert();
    this.eye.position.copy(vector(camera.position));
    this.eye.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, forward.clone().negate()));
  }

  group(): THREE.Group {
    const made = new THREE.Group();
    this.scene.add(made);
    return made;
  }

  /** `tone`: how light it is, 0 to 1. */
  material(kind: Belongs, tone: number, vertex = VERTEX, uniforms: Record<string, THREE.IUniform> = {}): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: vertex,
      fragmentShader: FRAGMENT,
      side: THREE.DoubleSide,
      uniforms: {
        uTone: { value: tone },
        uKind: { value: kind },
        uLight: { value: this.light },
        uEye: { value: this.eye.position },
        uForward: { value: this.forward },
        uSign: { value: null },
        uSigned: { value: 0 },
        ...uniforms,
      },
    });
  }

  private put(into: THREE.Object3D, geometry: THREE.BufferGeometry, kind: Belongs, tone: number): THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> {
    const mesh = new THREE.Mesh(geometry, this.material(kind, tone));
    into.add(mesh);
    return mesh;
  }

  box(into: THREE.Object3D, kind: Belongs, tone: number, x: Range, y: Range, z: Range): void {
    const mesh = this.put(into, new THREE.BoxGeometry(x[1] - x[0], y[1] - y[0], z[1] - z[0]), kind, tone);
    mesh.position.set((x[0] + x[1]) / 2, (y[0] + y[1]) / 2, (z[0] + z[1]) / 2);
  }

  /** `tip`: its radius at `to`, when it's a cone. */
  rod(into: THREE.Object3D, kind: Belongs, tone: number, from: Vec3, to: Vec3, radius: number, sides = 20, tip = radius): void {
    const [a, b] = [vector(from), vector(to)];
    const mesh = this.put(into, new THREE.CylinderGeometry(tip, radius, a.distanceTo(b), sides), kind, tone);
    mesh.position.copy(a).add(b).multiplyScalar(0.5);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.sub(a).normalize());
  }

  /** An outline seen from above, `height` tall from `at` up; `round`: its edges' radius. */
  slab(into: THREE.Object3D, kind: Belongs, tone: number, shape: THREE.Shape, at: Vec3, height: number, round = 0): void {
    this.put(into, extruded(shape, height, round), kind, tone).position.set(at[0], at[1], at[2] + round);
  }

  /** An outline seen from the front (X and Z), `depth` deep from `at` back. */
  front(into: THREE.Object3D, kind: Belongs, tone: number, shape: THREE.Shape, at: Vec3, depth: number, round = 0): void {
    const mesh = this.put(into, extruded(shape, depth, round), kind, tone);
    mesh.rotation.x = Math.PI / 2;
    mesh.position.set(at[0], at[1] + depth - round, at[2]);
  }

  /** A fan facing the front, its middle at `at`. */
  fan(into: THREE.Object3D, [x, y, z]: Vec3, radius: number): void {
    const disc = (r: number, out: number, kind: Belongs, tone: number) => this.rod(into, kind, tone, [x, y + 2, z], [x, y - out, z], r, 48);
    disc(radius, 0.7, Kind.head, 0.9);
    disc(radius * 0.84, 1.3, Kind.darkHead, 0.34);
    disc(radius * 0.28, 2, Kind.head, 0.62);
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      const at = (turn: number, r: number): Vec3 => [x + Math.cos(a + turn) * radius * r, y - 1.6, z + Math.sin(a + turn) * radius * r];
      this.rod(into, Kind.tab, 0.6, at(0, 0.28), at(0.6, 0.76), 0.5, 6);
    }
  }

  /** A sticker facing the front, its middle at `at`. What it says: `handwriting`. */
  sticker(into: THREE.Object3D, at: Vec3, width: number, height: number): (says: THREE.Texture) => void {
    const mesh = this.put(into, new THREE.PlaneGeometry(width, height), Kind.tab, 1.2);
    mesh.rotation.x = Math.PI / 2;
    mesh.position.set(...at);
    return (says) => {
      mesh.material.uniforms.uSign.value = says;
      mesh.material.uniforms.uSigned.value = 1;
    };
  }
}

function extruded(shape: THREE.Shape, depth: number, round: number) {
  return new THREE.ExtrudeGeometry(shape, {
    depth: depth - round * 2,
    bevelEnabled: round > 0,
    bevelSize: round,
    bevelThickness: round,
    bevelOffset: -round,
    bevelSegments: 5,
    curveSegments: 10,
  });
}

/** A rectangle with round corners, its middle at 0, 0. */
export function rounded(width: number, height: number, r: number): THREE.Shape {
  const shape = new THREE.Shape();
  const [x, y] = [width / 2 - r, height / 2 - r];
  shape.absarc(x, -y, r, -Math.PI / 2, 0, false);
  shape.absarc(x, y, r, 0, Math.PI / 2, false);
  shape.absarc(-x, y, r, Math.PI / 2, Math.PI, false);
  shape.absarc(-x, -y, r, Math.PI, Math.PI * 1.5, false);
  shape.closePath();
  return shape;
}

export const outline = (...points: [x: number, y: number][]) => new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));

/** Words by hand, black on white. */
export function handwriting(words: string, width: number, height: number, size: number): THREE.Texture {
  const canvas = new OffscreenCanvas(width, height);
  const g = canvas.getContext("2d");
  if (!g) throw new Error("no canvas to write on");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, width, height);
  g.fillStyle = "#000";
  g.font = `600 ${size}px "Segoe Print", "Bradley Hand", "Comic Sans MS", "Comic Neue", cursive`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(words, width / 2, height / 2, width * 0.92);
  return new THREE.CanvasTexture(canvas);
}
