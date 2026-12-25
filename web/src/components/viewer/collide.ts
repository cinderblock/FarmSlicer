// Do two parts on the plate really run into each other? Their meshes decide,
// not their outlines: a part may stand in another's hole, in the bay of a C
// or under a bridge. Only model parts count, as for the footprint; a hole
// made by a negative volume is still solid here.

import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";
import { meshInfo, type Part, type PartShape } from "./part";

/**
 * The geometry's search tree, built on first use and kept with it. Always
 * `indirect`: a plain tree sorts the index in place, and that array is the
 * model's own triangles, which paint refers to by number.
 */
export function boundsTree(geometry: THREE.BufferGeometry): MeshBVH {
  // (drei brings its own three-mesh-bvh, whose types claim this property too.)
  const g = geometry as unknown as { boundsTree?: MeshBVH };
  return (g.boundsTree ??= new MeshBVH(geometry, { indirect: true }));
}

/** Is the mesh wound inside out (its signed volume negative)? */
const insideOut = new WeakMap<THREE.BufferGeometry, boolean>();
function isInsideOut(g: THREE.BufferGeometry): boolean {
  const known = insideOut.get(g);
  if (known !== undefined) return known;
  const pos = g.getAttribute("position");
  const index = g.index!;
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  // From a corner of the mesh: far from the origin the sum loses its digits.
  const origin = new THREE.Vector3().fromBufferAttribute(pos, 0);
  let volume = 0;
  for (let i = 0; i < index.count; i += 3) {
    a.fromBufferAttribute(pos, index.getX(i)).sub(origin);
    b.fromBufferAttribute(pos, index.getX(i + 1)).sub(origin);
    c.fromBufferAttribute(pos, index.getX(i + 2)).sub(origin);
    volume += a.dot(b.cross(c));
  }
  insideOut.set(g, volume < 0);
  return volume < 0;
}

// Any direction will do; one along no axis misses most models' edges.
const RAY = new THREE.Vector3(0.36, 0.48, 0.8).normalize();

/** Is a point (the geometry's own coordinates) inside the solid? The first face a ray from it meets shows its back. */
function inSolid(point: THREE.Vector3, g: THREE.BufferGeometry): boolean {
  const hit = boundsTree(g).raycastFirst(new THREE.Ray(point, RAY), THREE.DoubleSide);
  if (!hit?.face) return false;
  return hit.face.normal.dot(RAY) > 0 !== isInsideOut(g);
}

/** Do two solids share space? `toA` takes b's coordinates to a's. */
function solidsMeet(a: THREE.BufferGeometry, b: THREE.BufferGeometry, toA: THREE.Matrix4): boolean {
  if (!a.index?.count || !b.index?.count) return false;
  boundsTree(b);
  if (boundsTree(a).intersectsGeometry(b, toA)) return true;
  // No surfaces cross: apart, or one wholly inside the other.
  const corner = (g: THREE.BufferGeometry) =>
    new THREE.Vector3().fromBufferAttribute(g.getAttribute("position"), g.index!.getX(0));
  return inSolid(corner(b).applyMatrix4(toA), a) || inSolid(corner(a).applyMatrix4(toA.clone().invert()), b);
}

function solids(part: Part): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  part.content.traverse((o) => {
    const info = meshInfo(o);
    if (info?.role === "volume" && info.volumeType === "part") out.push(o as THREE.Mesh);
  });
  return out;
}

interface Known {
  shapeA: PartShape;
  shapeB: PartShape;
  /** Where b was relative to a. */
  toA: THREE.Matrix4;
  meet: boolean;
}
/** The last answer per pair: the page asks on every render, and most parts haven't moved. */
const known = new WeakMap<Part, WeakMap<Part, Known>>();

/** Do the two parts' solids share space where they stand? */
export function partsMeet(a: Part, b: Part): boolean {
  a.root.updateMatrixWorld(true);
  b.root.updateMatrixWorld(true);
  const toA = a.root.matrixWorld.clone().invert().multiply(b.root.matrixWorld);
  let row = known.get(a);
  if (!row) known.set(a, (row = new WeakMap()));
  const last = row.get(b);
  if (last && last.shapeA === a.shape && last.shapeB === b.shape && last.toA.equals(toA)) return last.meet;
  const theirs = solids(b);
  const meet = solids(a).some((ma) => {
    const inverse = ma.matrixWorld.clone().invert();
    return theirs.some((mb) => solidsMeet(ma.geometry, mb.geometry, inverse.clone().multiply(mb.matrixWorld)));
  });
  row.set(b, { shapeA: a.shape, shapeB: b.shape, toA, meet });
  return meet;
}
