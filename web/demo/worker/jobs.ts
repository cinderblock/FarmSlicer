// Jobs: the list, and slicing in the browser (src/server.rs `create_job` and
// what follows it).
import { ACTIVE, type Farm, type Job, type JobRow, type Model, packageOf } from "./farm";
import { type Ask, body, created, newId, Refusal, type Routes } from "./http";
import { CoreError } from "./core";
import { dropFiles, keepModel, keepResult } from "./files";
import { jobCost, layoutsOf, linesOf } from "./parts";
import { itemNamed } from "./projects";

/** What the demo can't do, and where it can be done. */
export const NOT_HERE = "This isn't available in the demo. Run your own FarmSlicer to use it.";

const jobOf = (farm: Farm, id: string): Job => {
  const job = farm.jobs.get(id);
  if (!job) throw new Refusal(404, "job not found");
  return job;
};

const inputsOf = (row: JobRow) => (row.inputs_json ? (JSON.parse(row.inputs_json) as { machine: string; [field: string]: unknown }) : null);

function view(farm: Farm, { row, models }: Job) {
  const first = row.retargeted_from ?? row.id;
  const plates = layoutsOf(row);
  return {
    ...row,
    estimated_cost: jobCost(farm, row),
    models,
    inputs: inputsOf(row),
    plate: plates.length > 1 ? null : plates[0],
    plates,
    nozzle_plan: null,
    // The same parts sliced for other printers.
    also_sliced_for: farm
      .jobList()
      .reverse()
      .filter((j) => j.row.id !== row.id && (j.row.id === first || j.row.retargeted_from === first))
      .map(({ row: j }) => ({
        id: j.id,
        status: j.status,
        printer_name: j.printer_name,
        machine: inputsOf(j)?.machine ?? "",
        created_at: j.created_at,
      })),
  };
}

// ---- slicing -----------------------------------------------------------------------

interface NewJob {
  inputs: Record<string, unknown>;
  plate_json: string;
  plates: unknown[];
  placement: unknown;
  package: boolean;
  printer_model_id: string | null;
  config_json: string;
}

const text = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
};

const jsonOf = <T>(form: FormData, name: string, empty: T): T => {
  const v = text(form, name);
  if (!v) return empty;
  try {
    return JSON.parse(v) as T;
  } catch {
    throw new Refusal(400, `${name}: not JSON`);
  }
};

async function sha256(file: File): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function create({ farm, request, time }: Ask) {
  const form = await request.formData();
  if (text(form, "source") !== "browser") {
    throw new Refusal(501, "The demo has no server to slice on: choose “This browser” under More settings.");
  }
  if (text(form, "project")) throw new Refusal(501, "In the demo, slices can't be added to a project: choose “None” under Project.");
  const files = form.getAll("model").filter((f): f is File => f instanceof File);
  const local = jsonOf<{ name: string; bytes: number; sha256: string }[]>(form, "local_models", []);
  const models: Model[] = files.length
    ? await Promise.all(files.map(async (f, idx) => ({ idx, name: f.name, bytes: f.size, sha256: await sha256(f), stored: true })))
    : local.map((m, idx) => ({ idx, name: m.name, bytes: m.bytes, sha256: m.sha256, stored: false }));
  if (!models.length) throw new Refusal(400, "model_name is required for browser jobs");
  const retargeted = text(form, "retargeted_from");
  const made = await farm.core
    .ask<NewJob>({
      do: "new_job",
      inputs: {
        machine: text(form, "machine"),
        process: text(form, "process"),
        filaments: form.getAll("filament").filter((f) => typeof f === "string" && f),
        bed_type: text(form, "bed_type"),
        color: text(form, "color"),
        colours: jsonOf(form, "colours", []),
        routing: text(form, "routing") || "auto",
        printer_id: text(form, "printer_id") || null,
        group_id: null,
        source: "browser",
      },
      overrides: jsonOf(form, "overrides", {}),
      plates: text(form, "plates") || text(form, "plate"),
      height_changes: text(form, "height_changes"),
      models: models.length,
    })
    .catch((e: unknown) => {
      throw e instanceof CoreError ? new Refusal(400, e.message) : e;
    });

  const id = newId();
  const { me } = farm;
  const printer = farm.printers.get(text(form, "printer_id"))?.row;
  const more = models.length - 1;
  const row: JobRow = {
    id,
    model_name: more ? `${models[0].name} + ${more} more` : models[0].name,
    model_path: "",
    status: "slicing",
    progress: 0,
    progress_message: "Slicing in browser",
    printer_id: printer?.id ?? null,
    printer_name: printer?.name ?? null,
    routing: text(form, "routing") || "auto",
    gcode_path: null,
    print_time_sec: null,
    filament_used_g: null,
    error: null,
    warnings: null,
    config_json: made.config_json,
    overrides_json: text(form, "overrides") || null,
    package_json: null,
    placement_json: null,
    inputs_json: JSON.stringify(made.inputs),
    proposed_json: text(form, "proposed") || null,
    plate_json: made.plate_json,
    nozzle_plan_json: null,
    source: "browser",
    created_at: time,
    updated_at: time,
    user_id: me.id,
    username: me.username,
    group_id: null,
    group_name: null,
    stored_bytes: files.reduce((n, f) => n + f.size, 0),
    model_count: models.length,
    local_models: local.length,
    retargeted_from: retargeted ? (farm.jobs.get(retargeted)?.row.retargeted_from ?? retargeted) : null,
  };
  await Promise.all(files.map((f, i) => keepModel(farm, id, i, f)));
  farm.jobs.put(id, { order: farm.next(), row, models, timelines: {} });
  return created({
    ...row,
    project_id: null,
    slice_options: {
      package: made.package,
      printer_model_id: made.printer_model_id ?? "",
      model_name: row.model_name,
      plates: made.plates,
      plate: made.plates.length > 1 ? null : made.plates[0],
      models: models.map(({ name }) => ({ name })),
      label: "",
      logo_url: null,
      placement: made.placement,
      height_changes: made.inputs.height_changes ?? [],
    },
  });
}

/** The job, while its slicing goes on; else 409: the page stops. */
function slicing(farm: Farm, id: string): JobRow {
  const { row } = jobOf(farm, id);
  if (row.source !== "browser") throw new Refusal(400, "not a browser job");
  if (row.status !== "slicing") throw new Refusal(409, `job is ${row.status}`);
  return row;
}

const OK = () => new Response(null, { status: 200 });

async function result({ farm, request, path, time }: Ask) {
  const row = slicing(farm, path.id);
  const form = await request.formData();
  const bytesOf = async (name: string) => {
    const f = form.get(name);
    return f instanceof File && f.size ? new Uint8Array(await f.arrayBuffer()) : null;
  };
  const [gcode, project] = [await bytesOf("gcode"), await bytesOf("package")];
  if (!gcode) throw new Refusal(400, "no gcode field");
  const said = { print_time_sec: Number(text(form, "print_time_sec")) || 0, filament_used_g: Number(text(form, "filament_used_g")) || 0 };
  await keepResult(farm, row, gcode, project);
  // Read and check it as an upload would be: this is what makes it printable.
  const read = await farm.core.ask<{ package_json: string; print_time_sec: number | null; filament_used_g: number | null }>(
    { do: "inspect", path: "/work/sliced", own: project ? undefined : said },
    { sliced: project ?? gcode },
  );
  const warnings = jsonOf<string[]>(form, "warnings", []);
  slicing(farm, path.id);
  const done = farm.setJob(row.id, {
    status: "done",
    progress: 100,
    progress_message: null,
    package_json: read.package_json,
    print_time_sec: read.print_time_sec ?? said.print_time_sec,
    filament_used_g: read.filament_used_g ?? said.filament_used_g,
    warnings: warnings.length ? JSON.stringify(warnings) : null,
    gcode_path: `data/gcode/${row.id}.gcode`,
    stored_bytes: row.stored_bytes + gcode.length + (project?.length ?? 0),
    updated_at: time,
  });
  const slice = {
    id: newId(),
    job_id: row.id,
    model_name: row.model_name,
    print_time_sec: done.print_time_sec,
    filament_used_g: done.filament_used_g,
    file_size: (project ?? gcode).length,
    gcode_path: done.gcode_path,
    has_model: farm.job(row.id).models.some((m) => m.stored),
    created_at: time,
    user_id: row.user_id,
    username: row.username,
    group_id: null,
    group_name: null,
  };
  farm.slices.put(slice.id, slice);
  return done;
}

// ---- deleting ----------------------------------------------------------------------

async function remove(farm: Farm, id: string) {
  const { row } = jobOf(farm, id);
  if (["queued", "slicing"].includes(row.status)) throw new Refusal(409, "the job is still slicing: cancel it first");
  if (farm.printList().some((p) => p.job_id === id && ACTIVE.includes(p.status))) {
    throw new Refusal(409, "a print of this job is waiting or in progress");
  }
  farm.jobs.delete(id);
  for (const s of farm.slices.all()) if (s.job_id === id) farm.slices.delete(s.id);
  for (const e of farm.queue.all()) if (e.row.job_id === id) farm.queue.delete(e.row.id);
  for (const p of farm.printList()) if (p.job_id === id) farm.setPrint(p.id, { job_id: null });
  await dropFiles(farm, id);
}

export const jobRoutes: Routes = {
  "GET /api/jobs": ({ farm, query }) =>
    farm
      .jobList()
      .filter((j) => !query.get("mine") || j.row.user_id === farm.me.id)
      .map(({ row }) => ({ ...row, estimated_cost: jobCost(farm, row) })),
  "GET /api/jobs/:id": ({ farm, path }) => view(farm, jobOf(farm, path.id)),
  "GET /api/jobs/:id/parts"({ farm, path }) {
    const job = jobOf(farm, path.id);
    const parts = new Map<string, { key: string; model_idx: number | null; name: string; plates: [number, number][]; copies: number; item: ReturnType<typeof itemNamed> }>();
    for (const { index } of packageOf(job.row)?.plates ?? []) {
      for (const l of linesOf(farm, job, index)) {
        const key = `model:${l.model_idx}`;
        const part = parts.get(key) ?? { key, model_idx: l.model_idx, name: l.name, plates: [], copies: 0, item: itemNamed(farm, l.item_id) };
        part.plates.push([index, l.planned]);
        part.copies += l.planned;
        parts.set(key, part);
      }
    }
    return [...parts.values()];
  },
  "POST /api/jobs": create,
  async "POST /api/jobs/:id/progress"({ farm, request, path }) {
    const row = slicing(farm, path.id);
    const { percent, message } = await body<{ percent: number; message: string }>(request);
    farm.setJob(row.id, { progress: Math.round(percent ?? 0), progress_message: message ?? "" });
    return OK();
  },
  "POST /api/jobs/:id/result": result,
  async "POST /api/jobs/:id/fail"({ farm, request, path, time }) {
    const row = slicing(farm, path.id);
    const { error } = await body<{ error: string }>(request);
    farm.setJob(row.id, { status: "failed", error: error ?? "", progress_message: null, updated_at: time });
    return OK();
  },
  "POST /api/jobs/:id/cancel"({ farm, path, time }) {
    const row = slicing(farm, path.id);
    farm.setJob(row.id, { status: "cancelled", progress_message: null, updated_at: time });
    return OK();
  },
  "DELETE /api/jobs/:id": ({ farm, path }) => remove(farm, path.id),
  async "POST /api/jobs/delete"({ farm, request }) {
    const { ids = [] } = await body<{ ids: string[] }>(request);
    const deleted: string[] = [];
    const refused: { id: string; error: string }[] = [];
    for (const id of ids) {
      try {
        await remove(farm, id);
        deleted.push(id);
      } catch (e) {
        if (!(e instanceof Refusal)) throw e;
        refused.push({ id, error: e.message });
      }
    }
    return { deleted, refused };
  },
  "GET /api/slices": ({ farm }) => farm.slices.all().sort((a, b) => b.created_at.localeCompare(a.created_at)),
};
