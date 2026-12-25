// Feature edges are extracted only once Edges is on (components/viewer/part.ts).
import { expect, test } from "bun:test";
import * as THREE from "three";
import { Part, PartShape } from "../src/components/viewer/part";
import { makeObject, makeVolume } from "../src/model/document";
import { box } from "../src/model/primitives";

class CountingShape extends PartShape {
  asked = 0;
  override featureEdges(id: string) {
    this.asked++;
    return super.featureEdges(id);
  }
}

const shape = () =>
  new CountingShape(makeObject("test", [makeVolume(box(10, 10, 10)), makeVolume(box(4, 4, 4), { type: "negative" })]), null, []);

function lines(part: Part): THREE.LineSegments[] {
  const out: THREE.LineSegments[] = [];
  part.content.traverse((o) => {
    if (o.userData?.role === "feature-edges") out.push(o as THREE.LineSegments);
  });
  return out;
}

test("nothing is extracted while Edges is off", () => {
  const s = shape();
  const part = new Part(s);
  part.setEdgesVisible(false);
  part.setShape(shape());
  part.clone().setEdgesVisible(false);
  expect(lines(part)).toHaveLength(0);
  expect(s.asked).toBe(0);
  expect((part.shape as CountingShape).asked).toBe(0);
});

test("copies made before Edges is on share one extraction, and toggling adds no more lines", () => {
  const a = new Part(shape());
  const b = a.clone();
  for (const visible of [true, false, true])
    for (const p of [a, b]) {
      p.setEdgesVisible(visible);
      expect(lines(p).map((l) => l.visible)).toEqual([visible]);
    }
  expect(lines(a)[0].geometry).toBe(lines(b)[0].geometry);
  expect(lines(a)[0].geometry.getAttribute("position").count).toBe(24); // a box's 12 edges
});

test("a new shape, and an undo back to the old one, keep the edges as they were set", () => {
  const first = shape();
  const part = new Part(first);
  part.setEdgesVisible(true);
  part.setShape(shape());
  expect(lines(part).map((l) => l.visible)).toEqual([true]);
  part.setEdgesVisible(false);
  part.setShape(first);
  part.setEdgesVisible(true);
  expect(lines(part).map((l) => l.visible)).toEqual([true]);
});

test("the last part gone frees the edges", () => {
  const a = new Part(shape());
  const b = a.clone();
  a.setEdgesVisible(true);
  let freed = 0;
  lines(a)[0].geometry.addEventListener("dispose", () => freed++);
  a.dispose();
  expect(freed).toBe(0);
  b.dispose();
  expect(freed).toBe(1);
});
