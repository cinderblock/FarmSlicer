// A job's files: the recorded jobs' are on the site, the visitor's in this
// browser.
import type { Timeline } from "../recording";
import { timelineOf } from "../timeline";
import { CoreError } from "./core";
import { type Kept } from "./disk";
import { type Farm, type Job, type JobRow, packageOf } from "./farm";
import { type Ask, Refusal, type Routes } from "./http";

/** Where the recording's files are on the site. */
export const RECORDED = "/demo-data/files";

const own = (job: string, name: string) => `jobs/${job}/${name}`;

const PACKAGE = "sliced.gcode.3mf";
const GCODE = "plate-1.gcode";

/** A name safe in a Content-Disposition header. */
const safe = (name: string) => name.replace(/["\\\r\n]/g, "").replace(/[^\x20-\x7e]/g, "_");

function answer(body: BodyInit, type: string, disposition: string | null, more: Record<string, string> = {}): Response {
  return new Response(body, { headers: { "content-type": type, ...(disposition && { "content-disposition": disposition }), ...more } });
}

const kept = (file: Kept, how: "inline" | "attachment") =>
  answer(new Blob([file.bytes as Uint8Array<ArrayBuffer>]), file.type, `${how}; filename="${safe(file.name)}"`, {
    "content-length": String(file.bytes.length),
  });

/** A recorded download, or null when it isn't one. */
async function recorded(farm: Farm, path: string, as = path): Promise<Response | null> {
  const file = farm.recordedFile(path);
  if (!file) return null;
  const res = await fetch(`${RECORDED}/${file.file}`);
  if (!res.ok || !res.body) throw new Error(`${as}: the site doesn't have its file (HTTP ${res.status})`);
  const body = file.gzip ? res.body.pipeThrough(new DecompressionStream("gzip")) : res.body;
  return answer(body, file.type, file.disposition, { "content-length": String(file.bytes) });
}

/** The job's models, G-code and package, kept when they come. */
export async function keepModel(farm: Farm, job: string, idx: number, file: File): Promise<void> {
  await farm.disk.putFile(own(job, `model-${idx}`), { bytes: new Uint8Array(await file.arrayBuffer()), type: "application/octet-stream", name: file.name });
}

export async function keepResult(farm: Farm, row: JobRow, gcode: Uint8Array, project: Uint8Array | null): Promise<void> {
  const name = stemOf(row);
  await farm.disk.putFile(own(row.id, GCODE), { bytes: gcode, type: "text/plain; charset=utf-8", name: `${name}.gcode` });
  if (project) await farm.disk.putFile(own(row.id, PACKAGE), { bytes: project, type: "application/octet-stream", name: `${name}.gcode.3mf` });
}

export const dropFiles = (farm: Farm, job: string) => farm.disk.removeFiles(own(job, ""));

const stemOf = (row: JobRow) => row.model_name.replace(/\.(gcode\.3mf|3mf|stl|step|stp|obj|gcode)$/i, "") || "job";

/** Something of a plate only the package holds, taken out of it once. */
async function fromPackage(farm: Farm, row: JobRow, ask: "plate_gcode" | "thumbnail", plate: number, path: string, name: string): Promise<Kept | null> {
  const had = await farm.disk.file(path);
  if (had) return had;
  const pkg = packageOf(row);
  const file = await farm.disk.file(own(row.id, pkg?.format === "bambu3mf" ? PACKAGE : GCODE));
  if (!pkg || !file) return null;
  const { answer: type, bytes } = await farm.core.askFile(
    { do: ask, path: "/work/package", format: pkg.format, plate },
    { package: file.bytes },
  );
  const made: Kept = { bytes, type: typeof type === "string" ? type : "text/plain; charset=utf-8", name };
  await farm.disk.putFile(path, made);
  return made;
}

async function ownGcode(farm: Farm, row: JobRow, plate: number): Promise<Kept | null> {
  const plates = packageOf(row)?.plates ?? [];
  if (plates.length > 1) return fromPackage(farm, row, "plate_gcode", plate, own(row.id, `plate-${plate}.gcode`), `${stemOf(row)}-plate${plate}.gcode`);
  return (await farm.disk.file(own(row.id, GCODE))) ?? null;
}

/** When the plate's layers start: worked out the first time it's needed. */
export async function timelineFor(farm: Farm, job: Job, plate: number): Promise<Timeline> {
  const known = job.timelines[plate];
  if (known) return known;
  const file = await ownGcode(farm, job.row, plate);
  if (!file) throw new Refusal(409, "the job's G-code is gone");
  const timeline = timelineOf(file.bytes);
  if (!timeline.start.length) throw new Refusal(409, "the plate prints nothing");
  farm.jobs.set(job.row.id, { timelines: { ...job.timelines, [plate]: timeline } });
  return timeline;
}

function jobOf(farm: Farm, id: string): Job {
  const job = farm.jobs.get(id);
  if (!job) throw new Refusal(404, "job not found");
  return job;
}

async function gcode({ farm, path, query }: Ask) {
  const { row } = jobOf(farm, path.id);
  const plates = packageOf(row)?.plates ?? [];
  const plate = Number(query.get("plate")) || plates[0]?.index || 1;
  if (plates.length && !plates.some((p) => p.index === plate)) throw new Refusal(404, `this job has no plate ${plate}`);
  const site = await recorded(farm, `/api/jobs/${row.id}/gcode`);
  if (site) {
    site.headers.set("x-gcode-bytes", site.headers.get("content-length") ?? "");
    return site;
  }
  const file = await ownGcode(farm, row, plate);
  if (!file) throw new Refusal(404, ["queued", "slicing"].includes(row.status) ? "the job is still slicing" : "the job has no G-code");
  const res = kept(file, "inline");
  res.headers.set("x-gcode-bytes", String(file.bytes.length));
  return res;
}

async function thumbnail(farm: Farm, job: string, asked: number) {
  const { row } = jobOf(farm, job);
  const site = await recorded(farm, `/api/jobs/${row.id}/thumbnail`);
  if (site) return site;
  const plate = asked || packageOf(row)?.plates[0]?.index || 1;
  const file = await fromPackage(farm, row, "thumbnail", plate, own(row.id, `picture-${plate}`), "thumbnail").catch((e: unknown) => {
    if (e instanceof CoreError) return null;
    throw e;
  });
  if (!file) throw new Refusal(404, "no thumbnail");
  return kept(file, "inline");
}

/** The plate a printer has, or had last. */
function printing({ farm, path, now }: Ask) {
  const printer = farm.printers.get(path.id);
  const key = printer && farm.status(printer, now).job_key;
  const print = key && farm.printList().find((p) => p.printer_id === path.id && String(p.file_name).startsWith(`${key}.`));
  if (!print || !print.job_id) throw new Refusal(404, "no picture");
  return thumbnail(farm, print.job_id, print.plate);
}

async function model(farm: Farm, id: string, idx: string) {
  const { row } = jobOf(farm, id);
  const site = await recorded(farm, `/api/jobs/${row.id}/models/${idx}`);
  if (site) return site;
  const file = await farm.disk.file(own(row.id, `model-${idx}`));
  if (!file) throw new Refusal(404, "the job keeps no such model here");
  return kept(file, "attachment");
}

/** What a slice downloads as: the sliced project, else its G-code. */
async function download({ farm, path }: Ask) {
  const slice = farm.slices.get(path.id);
  if (!slice) throw new Refusal(404, "no such slice");
  const site = await recorded(farm, `/api/slices/${slice.id}/download`);
  if (site) return site;
  const file = (await farm.disk.file(own(slice.job_id, PACKAGE))) ?? (await farm.disk.file(own(slice.job_id, GCODE)));
  if (!file) throw new Refusal(404, "its file is gone");
  return kept(file, "attachment");
}

export const fileRoutes: Routes = {
  "GET /api/jobs/:id/gcode": gcode,
  "GET /api/jobs/:id/thumbnail": ({ farm, path, query }) => thumbnail(farm, path.id, Number(query.get("plate"))),
  "GET /api/printers/:id/thumbnail": printing,
  "GET /api/jobs/:id/model": ({ farm, path }) => model(farm, path.id, "0"),
  "GET /api/jobs/:id/models/:idx": ({ farm, path }) => model(farm, path.id, path.idx),
  "GET /api/slices/:id/download": download,
};
