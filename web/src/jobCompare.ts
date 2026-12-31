// Comparing a job with another one from its page (pages/Job.tsx,
// components/ComparePicker.tsx): which jobs to offer, and what tells two of
// them apart. Pure: web/test/job-compare.test.ts.

import { packagePlates, parseObject } from "./jobConfig";
import { changeSummary, inputsDiff, type Change, type SliceInputs } from "./sliceHistory";

/** What this reads of a job (a row of `GET /api/jobs`). */
export interface ComparableJob {
  id: string;
  model_name: string;
  status: string;
  created_at: string;
  package_json: string | null;
  overrides_json: string | null;
  inputs_json: string | null;
  plate_json: string | null;
}

/** What a job was made from, as slices are compared; null when it doesn't say (uploads). */
function inputsOf(job: ComparableJob): SliceInputs | null {
  const made = parseObject(job.inputs_json) as Partial<SliceInputs> | null;
  if (!made?.machine) return null;
  const layout = parseObject(job.plate_json) as { plates?: SliceInputs["plates"]; objects?: SliceInputs["plates"][number]["objects"] } | null;
  return {
    machine: made.machine,
    process: made.process ?? "",
    filaments: made.filaments ?? [],
    bed_type: made.bed_type ?? "",
    color: made.color ?? "",
    overrides: (parseObject(job.overrides_json) ?? {}) as Record<string, string>,
    // The machine's profile says it; whose job it was changes no toolpath.
    printer_id: "",
    routing: "",
    group_id: "",
    // One bare plate: jobs from before several (crates/core/src/placement.rs `PlatesJson`).
    plates: layout?.plates ?? (layout?.objects ? [{ objects: layout.objects }] : []),
    models: [{ name: job.model_name, sha256: "" }],
    profile: "",
    nozzle_plan: null,
  };
}

/** What job `b` changes from job `a`; null when one doesn't say what it was made from. */
export function jobChanges(a: ComparableJob, b: ComparableJob): Change[] | null {
  const [from, to] = [inputsOf(a), inputsOf(b)];
  return from && to ? inputsDiff(from, to) : null;
}

/** "Print quality 0.12mm Fine", "same settings"; "" when there's no telling. */
export function changesText(a: ComparableJob, b: ComparableJob): string {
  const changes = jobChanges(a, b);
  return changes ? changeSummary(changes) : "";
}

/** The sliced jobs that have plate `plate`: other slices of the same model, then the rest. Both keep their order. */
export function comparableJobs<T extends ComparableJob>(job: ComparableJob, jobs: T[], plate: number): { same: T[]; others: T[] } {
  const sliced = jobs.filter(
    (j) => j.id !== job.id && j.status === "done" && packagePlates(j.package_json).some((p) => p.index === plate),
  );
  return {
    same: sliced.filter((j) => j.model_name === job.model_name),
    others: sliced.filter((j) => j.model_name !== job.model_name),
  };
}

/** What to call two jobs next to each other: whatever tells them apart, else when they were sliced. */
export function compareNames(a: ComparableJob, b: ComparableJob, when: (job: ComparableJob) => string): [string, string] {
  if (a.model_name !== b.model_name) return [a.model_name, b.model_name];
  const change = jobChanges(a, b)?.[0];
  if (!change) return [when(a), when(b)];
  // Profiles name themselves; "15%" needs its setting.
  const named = change.key === "process" || change.key === "machine" || change.key === "filaments";
  const text = (value: string | null) => (named ? (value ?? "none") : `${change.label} ${value ?? "default"}`);
  return [text(change.a), text(change.b)];
}
