import { expect, test } from "bun:test";
import { AT_REST, dragged, isComparing, keyed, noModel, released } from "../src/compare";

test("nothing is compared at rest, or while the divider is still held", () => {
  expect(isComparing(AT_REST)).toBe(false);
  expect(isComparing(dragged(0.5))).toBe(false);
  expect(isComparing(released(dragged(0.5)))).toBe(true);
});

test("dragging stays in the picture", () => {
  expect(dragged(1.3).split).toBe(1);
  expect(dragged(-0.2).split).toBe(0);
  expect(dragged(0.995).split).toBe(0.995);
});

test("let go at the right edge, it goes back to rest", () => {
  expect(released(dragged(0.99))).toEqual(AT_REST);
  expect(released(dragged(0.9))).toEqual({ split: 0.9, held: false });
});

test("keys move it, out of rest and back", () => {
  const one = keyed(AT_REST, "ArrowLeft", false)!;
  expect(one).toEqual({ split: 0.98, held: false });
  expect(keyed(one, "ArrowRight", false)).toEqual(AT_REST);
  expect(keyed(AT_REST, "ArrowLeft", true)!.split).toBe(0.9);
  expect(keyed(AT_REST, "ArrowRight", false)).toEqual(AT_REST);
  expect(keyed(AT_REST, "Home", false)!.split).toBe(0);
  expect(keyed(one, "End", false)).toEqual(AT_REST);
  expect(keyed(one, "a", false)).toBeNull();
});

test("why there's no model", () => {
  expect(noModel(undefined, false)).toContain("nothing is printing");
  expect(noModel(null, true)).toContain("didn't send");
  expect(noModel({ name: "part" }, true)).toContain("no G-code");
  expect(noModel({ name: null }, true)).toContain("permission");
});
