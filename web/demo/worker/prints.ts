// Printers, prints and the queue: what src/prints_api.rs, src/queue_api.rs,
// src/dispatch.rs and src/farm_api.rs do, on the simulated printers.
import type { PrinterStatus, Tray } from "../../src/printers";
import { changed, heatedTo, materialTemps, phaseAt, placeAt, sendAt } from "./clock";
import { sqlTime } from "./dates";
import {
  ACTIVE,
  type Farm,
  type Job,
  type JobRow,
  type Line,
  type OnFarm,
  type Package,
  packageOf,
  type Plate,
  type PrintRow,
  type QueueRow,
} from "./farm";
import { type Ask, body, created, newId, Refusal, type Routes } from "./http";
import { cost, linesOf } from "./parts";
import { timelineFor } from "./files";
import { projectsOf } from "./projects";

const BUSY = ["PREPARE", "RUNNING", "PAUSE"];

export const displayName = (file: string) => file.replace(/\.(gcode\.3mf|3mf|stl|step|stp|obj|amf|gcode)$/i, "");

export function printerOr404(farm: Farm, id: string): OnFarm {
  const printer = farm.printers.get(id);
  if (!printer) throw new Refusal(404, "no such printer");
  return printer;
}

function printOr404(farm: Farm, id: string): PrintRow {
  const print = farm.prints.get(id)?.row;
  if (!print) throw new Refusal(404, "print not found");
  return print;
}

export function jobOr404(farm: Farm, id: string): Job {
  const job = farm.jobs.get(id);
  if (!job) throw new Refusal(404, "job not found");
  return job;
}

// ---- printers ----------------------------------------------------------------------

/** Why it can't take a print right now, if it can't. */
function busyReason(farm: Farm, printer: OnFarm, now: number): string | null {
  const name = printer.row.name;
  const active = farm.printList().find((p) => p.printer_id === printer.row.id && ACTIVE.includes(p.status));
  if (active) return `${name} is ${active.status} ${active.name}${active.username ? ` for ${active.username}` : ""}`;
  const status = farm.status(printer, now);
  if (!status.online) return `${name} is offline${status.connection_error ? `: ${status.connection_error}` : ""}`;
  if (BUSY.includes(status.state ?? "")) return `${name} is busy with ${status.job_name ?? "a print"}`;
  return null;
}

/** Somebody has cleared its bed since its last print. */
export function bedCleared(farm: Farm, { row, dispatch }: OnFarm): boolean {
  const last = farm.printList().find((p) => p.printer_id === row.id);
  return !!dispatch.bed_clear_at && (!last?.finished_at || dispatch.bed_clear_at >= last.finished_at);
}

/** src/dispatch.rs `view`. */
function dispatchOf(farm: Farm, printer: OnFarm) {
  const { dispatch } = printer;
  return { ...dispatch, waiting_for: dispatch.send_mode === "confirm" && !bedCleared(farm, printer) ? "bed" : null };
}

/** The printer free to heat, or why it isn't. */
function idle(farm: Farm, id: string, now: number): PrinterStatus {
  const printer = printerOr404(farm, id);
  const status = farm.status(printer, now);
  if (!status.online) throw new Refusal(409, `${printer.row.name} is offline`);
  if (busyReason(farm, printer, now)) throw new Refusal(409, `${printer.row.name} has a print in progress`);
  return status;
}

const traysOf = (s: PrinterStatus): Tray[] => [...s.ams.flatMap((u) => u.trays), ...s.external];

/** Every printer's status, again and again for as long as a worker's answer
 *  safely lasts; the page then connects again by itself. */
const STREAM = 20_000;

function events({ farm }: Ask): Response {
  const encoder = new TextEncoder();
  const until = Date.now() + STREAM;
  const told = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gone = false;
  const stream = new ReadableStream<Uint8Array>({
    start(to) {
      to.enqueue(encoder.encode("retry: 300\n\n"));
      const tell = async () => {
        const now = Date.now();
        farm.settle(now);
        await dispatch(farm, now);
        // The page went away meanwhile.
        if (gone) return;
        for (const printer of farm.printerList()) {
          const status = farm.status(printer, now);
          const text = JSON.stringify(status);
          // Its time alone is no news.
          const news = JSON.stringify({ ...status, updated_at: null });
          if (told.get(status.printer_id) === news) continue;
          told.set(status.printer_id, news);
          to.enqueue(encoder.encode(`event: status\ndata: ${text}\n\n`));
        }
        if (now >= until) return to.close();
        timer = setTimeout(() => tell().catch(stop), 1000);
      };
      const stop = (e: unknown) => {
        console.error("The demo's printers stopped reporting", e);
        to.error(e);
      };
      tell().catch(stop);
    },
    cancel() {
      gone = true;
      clearTimeout(timer);
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
}

// ---- how a plate suits a printer ---------------------------------------------------

interface Fit {
  printer_id: string;
  capabilities: unknown;
  incompatible: string | null;
  ams_mapping: number[];
  ams_mapping_why: unknown;
  problems: string[];
  specialty_error: string | null;
  specialty_slots: unknown[];
}

interface Fits {
  format: Package["format"];
  plates: Plate[];
  plate: Plate;
  fits: Fit[];
}

/** The printer as the Rust side has it: every field, whatever the page is told. */
const forCore = ({ row }: OnFarm) => ({
  ...{ status: "", current_job: null, area: "", nozzle_priority: "" },
  ...row,
  ...{ serial_number: "", access_code: "" },
});

const fitCache = new Map<string, Promise<Fits>>();

/** Asked for again and again while the queue is open, and the same until a
 *  tray or a nozzle changes. */
function fits(farm: Farm, job: JobRow, plate: number, printers: OnFarm[], mapping?: number[]): Promise<Fits> {
  const key = JSON.stringify([
    job.id,
    plate,
    mapping,
    printers.map((p) => [p.row.id, p.row.nozzle_diameter, p.row.plate_type, p.idle.ams, p.idle.external, p.idle.online]),
  ]);
  let found = fitCache.get(key);
  if (!found) {
    if (fitCache.size > 200) fitCache.clear();
    found = farm.core.ask<Fits>({
      do: "fit",
      job,
      plate,
      mapping,
      printers: printers.map((p) => ({ printer: forCore(p), status: p.idle })),
    });
    fitCache.set(key, found);
    found.catch(() => fitCache.delete(key));
  }
  return found;
}

/** What the G-code check says against a plate: `Block` stops it, `Review` waits for an admin. */
const findings = (plate: Plate, severity: string) =>
  (plate.check?.findings ?? []).filter((f) => f.severity.toLowerCase() === severity).map((f) => f.message);

function plateOr404(job: JobRow, asked: number | undefined): Plate {
  const plates = packageOf(job)?.plates;
  if (!plates) throw new Refusal(409, "the job has nothing printable yet");
  const plate = plates.find((p) => p.index === (asked ?? plates[0]?.index));
  if (!plate) throw new Refusal(400, "no such plate");
  return plate;
}

async function targets({ farm, path, query, now }: Ask) {
  const { row } = jobOr404(farm, path.id);
  const plate = plateOr404(row, Number(query.get("plate")) || undefined);
  const printers = farm.printerList();
  const fit = await fits(farm, row, plate.index, printers);
  return {
    format: fit.format,
    plates: fit.plates,
    targets: printers.map((p, i) => {
      const f = fit.fits[i];
      return {
        printer_id: p.row.id,
        name: p.row.name,
        machine_profile: p.row.machine_profile,
        nozzle_diameter: p.row.nozzle_diameter,
        capabilities: f.capabilities,
        incompatible: f.incompatible,
        busy: busyReason(farm, p, now),
        access: { effect: "allow", why: null, note: null },
        ams_mapping: f.ams_mapping,
        ams_mapping_why: f.ams_mapping_why,
        problems: f.problems,
        status: farm.status(p, now),
      };
    }),
    needs_approval: [],
    blocked: findings(plate, "block"),
    needs_review: findings(plate, "review"),
    uploads_denied: null,
    gcode_check: plate.check ?? null,
    estimated_cost: cost(farm, [plate]),
    currency: farm.recorded<{ currency: string }>("/api/prices")?.currency,
  };
}

// ---- sending -----------------------------------------------------------------------

interface SendRequest {
  printer_id: string;
  plate: number;
  ams_mapping: number[];
  options: Record<string, boolean>;
  ignore_mapping_problems: boolean;
  allow_specialty: boolean;
}

interface Sender {
  id: string | null;
  username: string | null;
}

/** Put a plate on a printer, as src/prints_api.rs `send_plate_now` does. */
async function send(farm: Farm, by: Sender, job: Job, ask: Partial<SendRequest>, now: number, entry?: QueueRow): Promise<PrintRow> {
  const plate = plateOr404(job.row, ask.plate);
  const printer = printerOr404(farm, ask.printer_id ?? "");
  const fit = (await fits(farm, job.row, plate.index, [printer], ask.ams_mapping)).fits[0];
  if (fit.incompatible) throw new Refusal(409, `can't print here: ${fit.incompatible}`);
  const blocked = findings(plate, "block");
  if (blocked.length) throw new Refusal(409, `this plate can't be sent: ${blocked.join("; ")}`, { blocked });
  if (fit.specialty_error && !ask.allow_specialty) {
    throw new Refusal(409, fit.specialty_error, { specialty_slots: fit.specialty_slots });
  }
  const timeline = await timelineFor(farm, job, plate.index);
  const id = newId();
  const names = await farm.core.ask<{ name: string; file_name: string }>({
    do: "names",
    model: job.row.model_name,
    print_id: id,
    printer: forCore(printer),
    format: packageOf(job.row)?.format,
  });
  // Nothing waits from here on, so nobody else can take the printer meanwhile.
  const busy = busyReason(farm, printerOr404(farm, printer.row.id), now);
  if (busy) throw new Refusal(409, busy);
  if (fit.problems.length && !ask.ignore_mapping_problems) {
    throw new Refusal(409, `filament mapping: ${fit.problems.join("; ")}`, { problems: fit.problems });
  }
  const trays = traysOf(printer.idle);
  const time = sqlTime(now);
  const row: PrintRow = {
    id,
    job_id: job.row.id,
    plate: plate.index,
    printer_id: printer.row.id,
    printer_name: printer.row.name,
    user_id: by.id,
    username: by.username,
    group_id: null,
    file_name: names.file_name,
    name: names.name,
    ams_mapping: JSON.stringify(fit.ams_mapping),
    filament_colors: fit.ams_mapping.length
      ? JSON.stringify(fit.ams_mapping.map((slot) => trays.find((t) => t.slot === slot)?.color ?? null))
      : null,
    options: JSON.stringify(ask.options ?? {}),
    approval_reason: null,
    decided_by: null,
    safety_review: false,
    allow_specialty: !!fit.specialty_slots.length,
    status: "uploading",
    progress: 0,
    error: null,
    created_at: time,
    uploaded_at: null,
    started_at: null,
    finished_at: null,
    updated_at: time,
    outcome: null,
    outcome_by: null,
    outcome_at: null,
    outcome_note: null,
    lines: linesOf(farm, job, plate.index),
  };
  farm.prints.put(id, { order: farm.next(), row });
  farm.printers.set(printer.row.id, {
    run: sendAt(now, {
      print: id,
      file: names.file_name,
      total: plate.print_time_sec ?? job.row.print_time_sec ?? timeline.seconds,
      material: plate.filaments[0]?.material ?? "",
      timeline,
    }),
    // What it prints from.
    idle: { ...printer.idle, active_slot: fit.ams_mapping.find((slot) => slot >= 0) ?? null },
  });
  // The plate's oldest place in the queue is this print's.
  const taken =
    entry ?? farm.queueList().find((e) => e.job_id === job.row.id && e.plate === plate.index && (!e.printer_id || e.printer_id === printer.row.id));
  if (taken) farm.setEntry(taken.id, { status: "sent", print_id: id, sent_at: time, updated_at: time });
  return row;
}

// ---- the queue ---------------------------------------------------------------------

interface QueueFit {
  printer_id: string;
  refused: string | null;
  busy: string | null;
  needs_approval: null;
  problems: string[];
}

async function fitsOf(farm: Farm, e: QueueRow, printers: OnFarm[], now: number): Promise<QueueFit[]> {
  const job = farm.jobs.get(e.job_id);
  const refuse = (p: OnFarm, refused: string) => ({ printer_id: p.row.id, refused, busy: null, needs_approval: null, problems: [] });
  if (!job) return printers.map((p) => refuse(p, "the job is gone"));
  const { fits: found } = await fits(farm, job.row, e.plate, printers);
  return printers.map((p, i) => {
    if (e.printer_id && e.printer_id !== p.row.id) return refuse(p, "pinned to another printer");
    const { incompatible, problems } = found[i];
    if (incompatible) return refuse(p, incompatible);
    return { printer_id: p.row.id, refused: null, busy: busyReason(farm, p, now), needs_approval: null, problems };
  });
}

function entryView(farm: Farm, e: QueueRow, fit?: QueueFit[]) {
  const job = farm.jobs.get(e.job_id);
  const plate = job && packageOf(job.row)?.plates.find((p) => p.index === e.plate);
  const lines = job ? linesOf(farm, job, e.plate).map(({ line, item_id, model_idx, name, planned }) => ({ line, item_id, model_idx, name, planned })) : [];
  return {
    ...e,
    visible: true,
    can_manage: true,
    lines,
    projects: projectsOf(farm, lines),
    print_time_sec: plate?.print_time_sec ?? null,
    weight_g: plate?.weight_g ?? null,
    filaments: plate?.filaments ?? null,
    has_thumbnail: plate?.has_thumbnail ?? false,
    ...(fit && { fits: fit }),
  };
}

const QUEUE_STATUSES: Record<string, string[]> = {
  sent: ["sent"],
  done: ["printed", "failed", "cancelled"],
  all: ["queued", "sent", "printed", "failed", "cancelled"],
};

async function queue({ farm, query, now }: Ask) {
  const asked = QUEUE_STATUSES[query.get("status") ?? ""];
  const only = query.get("printer");
  const printers = farm.printerList().filter((p) => !only || p.row.id === only);
  const entries = farm.queueList(asked ?? ["queued"]).slice(0, Number(query.get("limit")) || 500);
  const fit = asked ? [] : await Promise.all(entries.map((e) => fitsOf(farm, e, printers, now)));
  const counts: Record<string, number> = {};
  for (const e of farm.queue.all()) counts[e.row.status] = (counts[e.row.status] ?? 0) + 1;
  return {
    entries: entries
      .map((e, i) => ({ e, fit: fit[i] }))
      .filter(({ fit: f }) => !only || asked || f.some((x) => x.refused === null))
      .map(({ e, fit: f }) => entryView(farm, e, f)),
    printers: printers.map((p, i) => ({
      printer_id: p.row.id,
      name: p.row.name,
      busy: busyReason(farm, p, now),
      next: entries.find((e, j) => !e.held && fit[j]?.[i].refused === null)?.id ?? null,
      operates: true,
      send_mode: p.dispatch.send_mode,
      dispatch: dispatchOf(farm, p),
    })),
    counts,
  };
}

/** The first queued plate that fits the printer. */
async function nextFor(farm: Farm, printer: OnFarm, now: number): Promise<{ entry: QueueRow; fit: QueueFit } | null> {
  for (const entry of farm.queueList().filter((e) => !e.held)) {
    const [fit] = await fitsOf(farm, entry, [printer], now);
    if (fit.refused === null) return { entry, fit };
  }
  return null;
}

let dispatching: Promise<void> | undefined;

/** Printers that take the queue by themselves, and may, do (src/dispatch.rs `tick`). */
export function dispatch(farm: Farm, now: number): Promise<void> {
  dispatching ??= (async () => {
    for (const printer of farm.printerList()) {
      if (printer.dispatch.send_mode === "manual" || busyReason(farm, printer, now) || dispatchOf(farm, printer).waiting_for) continue;
      const next = await nextFor(farm, printer, now);
      if (!next || next.fit.problems.length) continue;
      const by = { id: next.entry.created_by, username: next.entry.created_by_name };
      await send(farm, by, farm.job(next.entry.job_id), { printer_id: printer.row.id, plate: next.entry.plate }, now, next.entry);
    }
  })().finally(() => {
    dispatching = undefined;
  });
  return dispatching;
}

function entryOr404(farm: Farm, id: string): QueueRow {
  const entry = farm.queue.get(id)?.row;
  if (!entry) throw new Refusal(404, "no such queue entry");
  if (entry.status !== "queued") throw new Refusal(409, `the entry is ${entry.status}`);
  return entry;
}

interface AddToQueue {
  job_id: string;
  plate: number;
  plates: number[];
  count: number;
  priority: number;
  printer_id: string;
  note: string;
}

const checkPriority = (p: number) => {
  if (!(p >= -100 && p <= 100)) throw new Refusal(400, "priority: -100 to 100");
  return p;
};

async function addToQueue({ farm, request, now, time }: Ask) {
  const ask = await body<AddToQueue>(request);
  const { row } = jobOr404(farm, ask.job_id ?? "");
  const all = packageOf(row)?.plates;
  if (!all) throw new Refusal(409, "the job has nothing printable yet");
  const plates = ask.plate ? [ask.plate] : (ask.plates ?? all.map((p) => p.index));
  const bad = plates.find((n) => !all.some((p) => p.index === n));
  if (bad !== undefined) throw new Refusal(400, `the job has no plate ${bad}`);
  const count = ask.count ?? 1;
  if (!(count >= 1 && count * plates.length <= 200)) throw new Refusal(400, "count: 1 to 200 entries at a time");
  if (ask.printer_id) printerOr404(farm, ask.printer_id);
  const { me } = farm;
  const added = plates.flatMap((plate) =>
    Array.from({ length: count }, () => {
      const entry: QueueRow = {
        id: newId(),
        job_id: row.id,
        job_name: row.model_name,
        job_user_id: row.user_id,
        job_group_id: null,
        name: displayName(row.model_name),
        plate,
        status: "queued",
        priority: checkPriority(ask.priority ?? 0),
        project_priority: 0,
        due_at: null,
        held: false,
        printer_id: ask.printer_id || null,
        pool_id: null,
        print_id: null,
        note: ask.note?.trim().slice(0, 500) || null,
        created_at: time,
        created_by: me.id,
        created_by_name: me.username,
        sent_at: null,
        updated_at: time,
      };
      return farm.queue.put(entry.id, { order: farm.next(), row: entry }).row;
    }),
  );
  await dispatch(farm, now);
  return created(added.map((e) => entryView(farm, e)));
}

async function changeEntry({ farm, request, path, now, time }: Ask) {
  const entry = entryOr404(farm, path.id);
  const ask = await body<{ priority: number; position: string; printer_id: string | null; note: string | null }>(request);
  const [top] = farm.queueList();
  const priority = ask.position === "top" && top.id !== entry.id ? Math.min(100, top.priority + 1) : (ask.priority ?? entry.priority);
  if (ask.printer_id) printerOr404(farm, ask.printer_id);
  const row = farm.setEntry(entry.id, {
    priority: checkPriority(priority),
    printer_id: ask.printer_id === undefined ? entry.printer_id : ask.printer_id || null,
    note: ask.note === undefined ? entry.note : ask.note?.trim().slice(0, 500) || null,
    updated_at: time,
  });
  await dispatch(farm, now);
  return entryView(farm, row);
}

async function sendEntry(farm: Farm, entry: QueueRow, printerId: string, ask: Partial<SendRequest>, now: number) {
  const printer = printerOr404(farm, printerId);
  const [fit] = await fitsOf(farm, entry, [printer], now);
  if (fit.refused) throw new Refusal(409, `can't print here: ${fit.refused}`);
  const print = await send(farm, farm.me, farm.job(entry.job_id), { ...ask, printer_id: printerId, plate: entry.plate }, now, entry);
  return created({ entry: farm.queue.get(entry.id)?.row, print });
}

// ---- prints ------------------------------------------------------------------------

function printView(farm: Farm, print: PrintRow, now: number) {
  return {
    ...print,
    progress: farm.progress(print, now),
    can_control: true,
    can_approve: false,
    can_record_outcome: print.status === "finished" || (!!print.started_at && ["failed", "cancelled"].includes(print.status)),
  };
}

function listPrints({ farm, query, now }: Ask) {
  const flag = (name: string) => ["1", "true"].includes(query.get(name) ?? "");
  let list = farm.printList();
  if (flag("pending")) list = [];
  else if (flag("unchecked")) {
    list = list.filter((p) => p.status === "finished" && !p.outcome).sort((a, b) => (a.finished_at ?? "").localeCompare(b.finished_at ?? ""));
  } else {
    const printer = query.get("printer");
    list = list.filter((p) => (!printer || p.printer_id === printer) && (!flag("active") || ACTIVE.includes(p.status)));
  }
  return list.slice(0, Number(query.get("limit")) || 100).map((p) => {
    const job = p.job_id ? farm.jobs.get(p.job_id) : undefined;
    const plate = job && packageOf(job.row)?.plates.find((x) => x.index === p.plate);
    return { ...printView(farm, p, now), estimated_cost: plate ? cost(farm, [plate]) : null };
  });
}

function getPrint({ farm, path, now }: Ask) {
  const print = printOr404(farm, path.id);
  const run = farm.printers.get(print.printer_id)?.run;
  const place = print.status === "printing" && run?.print === print.id ? placeAt(run, now) : null;
  return { ...printView(farm, print, now), ...(place && { layer_age: [place.layer + 1, Math.floor(place.layerAge)] }) };
}

interface Control {
  action: string;
  level: number;
  percent: number;
}

function control(farm: Farm, printerId: string, ask: Partial<Control>, now: number) {
  const { run, row } = printerOr404(farm, printerId);
  const phase = run && phaseAt(run, now);
  if (!run || !phase || !["starting", "printing", "paused"].includes(phase)) throw new Refusal(409, `${row.name} isn't printing`);
  const change = (() => {
    switch (ask.action) {
      case "pause":
        return { paused: true };
      case "resume":
        return { paused: false };
      case "stop":
        return { stopped: true };
      case "speed":
        if (ask.level && ask.level >= 1 && ask.level <= 4) return { level: ask.level };
        if (ask.percent && ask.percent >= 10 && ask.percent <= 500) return { percent: ask.percent };
        throw new Refusal(400, "speed needs a level (1 to 4) or a percent (10 to 500)");
      default:
        throw new Refusal(400, `unknown action ${JSON.stringify(ask.action)}`);
    }
  })();
  farm.printers.set(printerId, { run: changed(run, now, change) });
  farm.settle(now);
  return { ok: true, response: {} };
}

interface Outcome {
  all: string;
  lines: { line: number; good: number; failed: number; reason?: string | null }[];
  reason: string;
  note: string;
}

/** src/outcomes.rs `resolve`. */
function outcomeOf(lines: Line[], ask: Partial<Outcome>): Line[] {
  return lines.map((l) => {
    const said = ask.lines?.find((x) => x.line === l.line);
    if (!said && ask.all !== "good" && ask.all !== "failed") throw new Refusal(400, `say how ${l.name} came out`);
    const good = said ? said.good : ask.all === "good" ? l.planned : 0;
    const failed = said ? said.failed : l.planned - good;
    if (good < 0 || failed < 0 || good + failed !== l.planned) {
      throw new Refusal(400, `${l.name}: ${good} good and ${failed} failed, but the plate has ${l.planned} cop${l.planned === 1 ? "y" : "ies"}`);
    }
    const reason = failed ? said?.reason || ask.reason : null;
    if (failed && !reason) throw new Refusal(400, `${l.name}: why did ${failed} fail?`);
    return { ...l, good, failed, reason: reason ?? null };
  });
}

async function recordOutcome({ farm, request, path, now, time }: Ask) {
  const print = printOr404(farm, path.id);
  if (!printView(farm, print, now).can_record_outcome) {
    throw new Refusal(409, `the print is ${print.status}: say how it came out once it has ended`);
  }
  const ask = await body<Outcome>(request);
  const lines = outcomeOf(print.lines, ask);
  const planned = lines.reduce((n, l) => n + l.planned, 0);
  const good = lines.reduce((n, l) => n + (l.good ?? 0), 0);
  const row = farm.setPrint(print.id, {
    lines,
    outcome: good >= planned ? "good" : good === 0 ? "failed" : "partial",
    outcome_by: farm.me.username,
    outcome_at: time,
    outcome_note: ask.note?.trim().slice(0, 1000) || null,
  });
  return printView(farm, row, now);
}

// ---- routes ------------------------------------------------------------------------

export const printRoutes: Routes = {
  "GET /api/printers": ({ farm }) => farm.printerList().map((p) => ({ ...p.row, dispatch: dispatchOf(farm, p) })),
  "GET /api/printers/status": ({ farm, now }) => farm.printerList().map((p) => farm.status(p, now)),
  "GET /api/printers/events": events,

  async "POST /api/printers/:id/control"({ farm, request, path, now }) {
    return control(farm, path.id, await body<Control>(request), now);
  },
  async "POST /api/printers/:id/preheat"({ farm, request, path, now }) {
    const status = idle(farm, path.id, now);
    const { slot, material } = await body<{ slot: number; material: string }>(request);
    const tray = traysOf(status).find((t) => t.slot === slot && t.material);
    if (slot !== undefined && !tray) throw new Refusal(400, "that slot holds no filament");
    const name = tray?.material ?? material?.trim();
    if (!name) throw new Refusal(400, "say which slot or material to heat for");
    const [nozzle, bed] = materialTemps(name);
    farm.printers.set(path.id, { heat: heatedTo(farm.printer(path.id).heat, now, nozzle, bed) });
    return { ok: true, nozzle, bed };
  },
  "POST /api/printers/:id/cooldown"({ farm, path, now }) {
    idle(farm, path.id, now);
    farm.printers.set(path.id, { heat: heatedTo(farm.printer(path.id).heat, now, 0, 0) });
    return { ok: true };
  },
  async "POST /api/printers/:id/equipment"({ farm, request, path }) {
    const { row } = printerOr404(farm, path.id);
    const ask = await body<{ plate_type: string; nozzle_diameter: string }>(request);
    const set = farm.printers.set(path.id, {
      row: { ...row, plate_type: ask.plate_type?.trim() || row.plate_type, nozzle_diameter: ask.nozzle_diameter?.trim() || row.nozzle_diameter },
    });
    return { ...set.row, dispatch: dispatchOf(farm, set) };
  },
  async "POST /api/printers/:id/send-mode"({ farm, request, path, now, time }) {
    const printer = printerOr404(farm, path.id);
    const { mode, acknowledge } = await body<{ mode: "manual" | "confirm" | "yolo"; acknowledge: boolean }>(request);
    if (!mode || !["manual", "confirm", "yolo"].includes(mode)) throw new Refusal(400, "mode: one of manual, confirm, yolo");
    if (mode === "yolo" && !acknowledge) {
      throw new Refusal(400, "YOLO sends plates with nobody checking the bed: send acknowledge: true to mean it");
    }
    farm.printers.set(path.id, { dispatch: { ...printer.dispatch, send_mode: mode, set_by: farm.me.username, set_at: time } });
    await dispatch(farm, now);
    return dispatchOf(farm, farm.printer(path.id));
  },
  async "POST /api/printers/:id/bed-clear"({ farm, path, now, time }) {
    const printer = printerOr404(farm, path.id);
    const run = printer.run && phaseAt(printer.run, now) !== "finished" && !printer.run.stopped ? printer.run : null;
    farm.printers.set(path.id, { run, dispatch: { ...printer.dispatch, bed_clear_at: time } });
    await dispatch(farm, now);
    return dispatchOf(farm, farm.printer(path.id));
  },
  async "POST /api/printers/:id/send-next"({ farm, request, path, now }) {
    const printer = printerOr404(farm, path.id);
    const busy = busyReason(farm, printer, now);
    if (busy) throw new Refusal(409, busy);
    const next = await nextFor(farm, printer, now);
    if (!next) throw new Refusal(404, `nothing in the queue fits ${printer.row.name}`);
    return sendEntry(farm, next.entry, path.id, await body<SendRequest>(request), now);
  },

  "GET /api/jobs/:id/targets": targets,
  async "POST /api/jobs/:id/print"({ farm, request, path, now }) {
    return created(await send(farm, farm.me, jobOr404(farm, path.id), await body<SendRequest>(request), now));
  },

  "GET /api/prints": listPrints,
  "GET /api/prints/:id": getPrint,
  async "POST /api/prints/:id/control"({ farm, request, path, now }) {
    const print = printOr404(farm, path.id);
    if (!["printing", "paused", "starting"].includes(print.status)) throw new Refusal(409, `the print is ${print.status}`);
    return control(farm, print.printer_id, await body<Control>(request), now);
  },
  "POST /api/prints/:id/outcome": recordOutcome,

  "GET /api/queue": queue,
  "POST /api/queue": addToQueue,
  "PATCH /api/queue/:id": changeEntry,
  "DELETE /api/queue/:id"({ farm, path, time }) {
    farm.setEntry(entryOr404(farm, path.id).id, { status: "cancelled", note: `removed by ${farm.me.username}`, updated_at: time });
  },
  async "POST /api/queue/:id/send"({ farm, request, path, now }) {
    const entry = entryOr404(farm, path.id);
    const ask = await body<SendRequest>(request);
    const printer = ask.printer_id ?? entry.printer_id;
    if (!printer) throw new Refusal(400, "which printer? (printer_id)");
    return sendEntry(farm, entry, printer, ask, now);
  },
};
