// The G-code as a printer's own camera sees it: the same place, direction and
// lens (printerCameras.ts), to lay over its picture. The scene is drawn flat,
// wide enough for the whole picture, and then bent as the lens bends it: a
// second pass draws that picture over a mesh whose corners know which ray
// they are.

import { useEffect, useLayoutEffect, useMemo } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { axes, lensMesh, type PrinterCamera } from "../../printerCameras";
import { bedGrid } from "../viewer/bedGrid";
import { DEFAULT_BED, sceneBed, type Bed as BedShape, type SceneBed } from "../viewer/part";
import { toolColors, type FilamentColors } from "./colors";
import { Toolpaths, type ViewRange } from "./scene";
import type { ParsedGcode } from "./types";

const NONE: ReadonlySet<number> = new Set();
const BACKGROUND = "#0d1117";
/** The flat picture's longest side at most, px. */
const MAX_SIDE = 4096;
const NEAR = 1;
const FAR = 2000;

/** The toolpaths' shaders write screen colours as they are, so everything in
 *  the flat picture does, and the lens pass copies them. */
const raw = (hex: string) => new THREE.Color().setStyle(hex, THREE.LinearSRGBColorSpace);

const LENS_VERTEX = /* glsl */ `
in vec2 aRay;
uniform vec4 uCover; // left, bottom, width, height of the flat picture, in slopes
out vec2 vUv;
void main() {
  vUv = (aRay - uCover.xy) / uCover.zw;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;
const LENS_FRAGMENT = /* glsl */ `
uniform sampler2D uFlat;
in vec2 vUv;
out highp vec4 outColor;
void main() {
  outColor = vec4(texture(uFlat, vUv).rgb, 1.0);
}
`;

interface Props {
  parsed: ParsedGcode;
  view: PrinterCamera;
  bed?: BedShape | null;
  filamentColors?: FilamentColors;
  /** What's printed: up to this layer (0-based), and segment in it. The rest is drawn faintly. */
  layer: number;
  upTo: number;
  nozzle: [number, number, number] | null;
}

export default function CameraRender(props: Props) {
  return (
    <Canvas frameloop="demand" dpr={[1, 2]} gl={{ antialias: false }} aria-hidden>
      <Scene {...props} />
    </Canvas>
  );
}

function plate(bed: SceneBed): THREE.Group {
  const group = new THREE.Group();
  const face = new THREE.Mesh(
    new THREE.ShapeGeometry(new THREE.Shape(bed.polygon)),
    new THREE.MeshBasicMaterial({ color: raw("#1b222c"), polygonOffset: true, polygonOffsetFactor: 1 }),
  );
  face.position.z = -0.05;
  const lines = (points: THREE.Vector3[], color: string) =>
    new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: raw(color) }));
  const { minor, major } = bedGrid(bed);
  const outline = bed.polygon.flatMap((p, i) => {
    const q = bed.polygon[(i + 1) % bed.polygon.length];
    return [new THREE.Vector3(p.x, p.y, 0), new THREE.Vector3(q.x, q.y, 0)];
  });
  group.add(face, lines(minor, "#2a3442"), lines(major, "#3b4859"), lines(outline, "#5d6f88"));
  return group;
}

function disposeAll(object: THREE.Object3D) {
  object.traverse((o) => {
    if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  });
}

/** The second pass: the flat picture and the mesh that bends it. */
function makeLens(view: PrinterCamera) {
  const mesh = lensMesh(view);
  const flat = new THREE.WebGLRenderTarget(1, 1, { samples: 4, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  const geometry = new THREE.BufferGeometry();
  const corners = mesh.picture.length / 2;
  const position = new Float32Array(corners * 3);
  for (let i = 0; i < corners; i++) position.set([mesh.picture[i * 2], mesh.picture[i * 2 + 1], 0], i * 3);
  geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
  geometry.setAttribute("aRay", new THREE.BufferAttribute(mesh.rays, 2));
  geometry.setIndex(new THREE.BufferAttribute(mesh.index, 1));
  const [width, height] = [mesh.right - mesh.left, mesh.top - mesh.bottom];
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: LENS_VERTEX,
    fragmentShader: LENS_FRAGMENT,
    uniforms: { uFlat: { value: flat.texture }, uCover: { value: new THREE.Vector4(mesh.left, mesh.bottom, width, height) } },
    depthTest: false,
  });
  const quad = new THREE.Mesh(geometry, material);
  quad.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(quad);

  // The camera itself, off-centre so the flat picture covers just the rays needed.
  const eye = new THREE.PerspectiveCamera();
  eye.projectionMatrix.makePerspective(mesh.left * NEAR, mesh.right * NEAR, mesh.top * NEAR, mesh.bottom * NEAR, NEAR, FAR);
  eye.projectionMatrixInverse.copy(eye.projectionMatrix).invert();
  const { right, up, forward } = axes(view);
  const back = new THREE.Vector3(...forward).negate();
  eye.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(...right), new THREE.Vector3(...up), back));

  return {
    flat,
    scene,
    eye,
    /** Size the flat picture so its middle is as sharp as the canvas. */
    fit(canvasWidth: number) {
      const perSlope = view.focal * (canvasWidth / view.width);
      const scale = Math.min(perSlope, MAX_SIDE / Math.max(width, height));
      flat.setSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    },
    dispose() {
      flat.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}

function Scene({ parsed, view, bed, filamentColors, layer, upTo, nozzle }: Props) {
  const invalidate = useThree((s) => s.invalidate);
  const shape = useMemo(() => sceneBed(parsed.info.bed ?? bed ?? DEFAULT_BED), [parsed, bed]);
  const ground = useMemo(() => plate(shape), [shape]);
  useEffect(() => () => disposeAll(ground), [ground]);
  const lens = useMemo(() => makeLens(view), [view]);
  useEffect(() => () => lens.dispose(), [lens]);

  const toolpaths = useMemo(() => new Toolpaths(parsed), [parsed]);
  useEffect(() => () => toolpaths.dispose(), [toolpaths]);
  useEffect(() => {
    toolpaths.recolor("feature", toolColors(parsed, filamentColors));
    invalidate();
  }, [toolpaths, parsed, filamentColors, invalidate]);
  useEffect(() => toolpaths.drawnBy(invalidate), [toolpaths, invalidate]);

  // The layer being printed is at the nozzle, so the camera is that much
  // above the bed.
  const z = parsed.layers.z[layer] ?? 0;
  useLayoutEffect(() => {
    const [x, y, above] = view.position;
    lens.eye.position.set(x - shape.center.x, y - shape.center.y, above + z);
    const range: ViewRange = { bottom: 0, top: layer, upTo, nozzle, hidden: NONE, travel: false, retractions: false, dim: false, ghost: "flat" };
    toolpaths.setView(range);
    invalidate();
  }, [lens, toolpaths, view, shape, z, layer, upTo, nozzle, invalidate]);

  // A priority above 0 replaces the canvas's own drawing.
  useFrame(({ gl, scene, size }) => {
    lens.fit(size.width * gl.getPixelRatio());
    gl.setRenderTarget(lens.flat);
    gl.setClearColor(raw(BACKGROUND), 1);
    gl.clear();
    gl.render(scene, lens.eye);
    gl.setRenderTarget(null);
    gl.render(lens.scene, lens.eye);
  }, 1);

  return (
    <>
      <primitive object={ground} />
      <primitive object={toolpaths.group} position={[-shape.center.x, -shape.center.y, 0]} />
    </>
  );
}
