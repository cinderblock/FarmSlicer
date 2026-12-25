// Which parts overlap on the plate (components/viewer/layout.ts, collide.ts).
import { describe, expect, test } from "bun:test";
import * as THREE from "three";
import { crowded, findFreeSpot, overlapping } from "../src/components/viewer/layout";
import { DEFAULT_BED, Part, PartShape, sceneBed } from "../src/components/viewer/part";
import { makeObject, makeVolume, type Volume } from "../src/model/document";
import type { Mesh } from "../src/model/mesh";
import { box, cylinder } from "../src/model/primitives";

function mesh(g: THREE.BufferGeometry): Mesh {
  return { positions: new Float32Array(g.getAttribute("position").array), indices: new Uint32Array(g.index!.array) };
}

const square = (r: number) => [[-r, -r], [r, -r], [r, r], [-r, r]].map(([x, y]) => new THREE.Vector2(x, y));

/** A square ring: 60 mm outside, a 40 mm hole, 10 mm tall. */
function ring(): Mesh {
  const shape = new THREE.Shape(square(30));
  shape.holes.push(new THREE.Path(square(20).reverse()));
  const g = new THREE.ExtrudeGeometry(shape, { depth: 10, bevelEnabled: false });
  return {
    positions: new Float32Array(g.getAttribute("position").array),
    indices: Uint32Array.from({ length: g.getAttribute("position").count }, (_, i) => i),
  };
}

const torus = () => mesh(new THREE.TorusGeometry(40, 10, 24, 48));

function flipped(m: Mesh): Mesh {
  return { positions: m.positions, indices: m.indices.map((_, i, all) => all[i - (i % 3) + (2 - (i % 3))]) };
}

function volumes(...vs: Volume[]): Part {
  return new Part(new PartShape(makeObject("test", vs), null, []));
}
const part = (m: Mesh) => volumes(makeVolume(m));
const shifted = (m: Mesh, x: number, z: number) =>
  makeVolume(m, { matrix: new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, z, 1]) });

function at(p: Part, x: number, y: number): Part {
  p.setCenter(x, y);
  return p;
}
const clash = (...parts: Part[]) => overlapping(parts).size > 0;

describe("overlapping", () => {
  test("a part in another's hole doesn't overlap it", () => {
    for (const outer of [ring(), torus(), flipped(ring())])
      for (const [x, y] of [[0, 0], [5, 0], [-7, 6]]) {
        expect(clash(part(outer), at(part(cylinder(10, 8)), x, y))).toBe(false);
        expect(clash(at(part(cylinder(10, 8)), x, y), part(outer))).toBe(false);
      }
  });

  test("running into the ring from inside or outside does", () => {
    for (const x of [11, 15, 25, 35]) {
      const both = [part(ring()), at(part(cylinder(10, 8)), x, 3)];
      expect(overlapping(both)).toEqual(new Set(both));
    }
    expect(clash(part(ring()), at(part(cylinder(10, 8)), 41, 0))).toBe(false);
  });

  test("turned and scaled parts are checked as they stand", () => {
    const insert = () => part(box(36, 4, 4));
    const turned = insert();
    turned.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 4));
    expect(clash(part(ring()), turned)).toBe(false);
    const scaled = insert();
    scaled.setScale(new THREE.Vector3(-1.2, 1, 1));
    expect(clash(part(ring()), scaled)).toBe(true);
    const shrunk = part(ring());
    shrunk.setScale(new THREE.Vector3(0.8, 1, 1));
    expect(clash(shrunk, insert())).toBe(true);
  });

  test("a part under another's bridge doesn't overlap it, one through it does", () => {
    const arch = () =>
      volumes(shifted(box(5, 20, 20), -20, 10), shifted(box(5, 20, 20), 20, 10), shifted(box(45, 20, 5), 0, 22));
    expect(clash(arch(), part(box(10, 10, 15)))).toBe(false);
    expect(clash(arch(), part(box(10, 10, 21)))).toBe(true);
  });

  test("a part wholly inside a solid overlaps it, either way round", () => {
    // Held off the plate by a foot outside the big box, so no faces touch.
    const inner = () => at(volumes(shifted(box(4, 4, 4), 0, 20), shifted(box(4, 4, 4), 60, 2)), 30, 0);
    for (const big of [box(40, 40, 40), flipped(box(40, 40, 40))]) {
      expect(clash(part(big), inner())).toBe(true);
      expect(clash(inner(), part(big))).toBe(true);
    }
  });

  test("modifiers may stick into another part", () => {
    const wide = volumes(makeVolume(box(4, 4, 4)), makeVolume(box(80, 80, 4), { type: "modifier" }));
    expect(clash(part(ring()), wide)).toBe(false);
  });

  test("copies on the same spot overlap, and the answer follows a move", () => {
    const a = part(ring());
    const b = a.clone();
    expect(clash(a, b)).toBe(true);
    b.setCenter(70, 0);
    expect(clash(a, b)).toBe(false);
    b.setCenter(55, 0);
    expect(clash(a, b)).toBe(true);
  });

  test("checking leaves the model's triangles in their order (paint counts them)", () => {
    const m = torus();
    const before = m.indices.slice();
    clash(part(m), part(cylinder(10, 8)));
    expect(m.indices).toEqual(before);
  });
});

test("free spots and new parts keep clear of holes", () => {
  const outer = part(ring());
  const pin = part(cylinder(3, 8));
  expect(crowded(pin, [outer])).toBe(true);
  const spot = findFreeSpot(pin, [outer], sceneBed(DEFAULT_BED))!;
  expect(Math.max(Math.abs(spot.x), Math.abs(spot.y))).toBeGreaterThan(30);
});
