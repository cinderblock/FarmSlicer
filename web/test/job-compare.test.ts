import { describe, expect, test } from "bun:test";
import { changesText, comparableJobs, compareNames, jobChanges, type ComparableJob } from "../src/jobCompare";

const job = (id: string, over: Partial<Record<"process" | "model" | "status" | "plates", unknown>> & { overrides?: object; upload?: boolean } = {}): ComparableJob => ({
  id,
  model_name: (over.model as string) ?? "bracket.stl",
  status: (over.status as string) ?? "done",
  created_at: `2026-12-0${id} 10:00:00`,
  package_json: JSON.stringify({ plates: ((over.plates as number[]) ?? [1]).map((index) => ({ index })) }),
  overrides_json: over.overrides ? JSON.stringify(over.overrides) : null,
  inputs_json: over.upload
    ? null
    : JSON.stringify({ machine: "X1C 0.4 nozzle", process: over.process ?? "0.20mm Standard @BBL X1C", filaments: ["PLA @X1C"], bed_type: "" }),
  plate_json: JSON.stringify({ plates: [{ objects: [{ model: 0 }] }] }),
});
const when = (j: ComparableJob) => j.created_at;

describe("comparableJobs", () => {
  test("other slices of the same model first; not itself, nor what isn't sliced", () => {
    const me = job("1");
    const { same, others } = comparableJobs(me, [me, job("2"), job("3", { model: "gear.stl" }), job("4", { status: "failed" })], 1);
    expect(same.map((j) => j.id)).toEqual(["2"]);
    expect(others.map((j) => j.id)).toEqual(["3"]);
  });

  test("only jobs with the plate on screen", () => {
    const { same } = comparableJobs(job("1", { plates: [1, 2] }), [job("2"), job("3", { plates: [1, 2] })], 2);
    expect(same.map((j) => j.id)).toEqual(["3"]);
  });
});

describe("what two jobs differ by", () => {
  test("the quality profile, without its printer", () => {
    const fine = job("2", { process: "0.12mm Fine @BBL X1C" });
    expect(changesText(job("1"), fine)).toBe("Print quality 0.12mm Fine");
    expect(compareNames(job("1"), fine, when)).toEqual(["0.20mm Standard", "0.12mm Fine"]);
  });

  test("a setting names itself", () => {
    const [a, b] = compareNames(job("1"), job("2", { overrides: { wall_loops: "6" } }), when);
    expect(a).toEndWith("default");
    expect(b).toEndWith("6");
    expect(b.length).toBeGreaterThan(2);
  });

  test("the same settings: when they were sliced", () => {
    expect(changesText(job("1"), job("2"))).toBe("same settings");
    expect(compareNames(job("1"), job("2"), when)).toEqual(["2026-12-01 10:00:00", "2026-12-02 10:00:00"]);
  });

  test("different models go by name", () => {
    expect(compareNames(job("1"), job("2", { model: "gear.stl" }), when)).toEqual(["bracket.stl", "gear.stl"]);
  });

  test("an uploaded file doesn't say", () => {
    expect(jobChanges(job("1"), job("2", { upload: true }))).toBeNull();
    expect(changesText(job("1"), job("2", { upload: true }))).toBe("");
    expect(compareNames(job("1"), job("2", { upload: true }), when)).toEqual(["2026-12-01 10:00:00", "2026-12-02 10:00:00"]);
  });
});
