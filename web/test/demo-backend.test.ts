// The demo's backend (web/demo/worker) against what the real server
// answered when it was recorded. Needs the recording and the WebAssembly
// backend (web/demo/README.md): skipped without them, as in a plain
// checkout; CI's demo job has both.
import { beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "fs";
import { join } from "path";
import { gunzipSync } from "zlib";
import type { Recording } from "../demo/recording";
import { answer } from "../demo/worker/api";
import { core, type Profiles } from "../demo/worker/core";
import { type Disk, memoryDisk } from "../demo/worker/disk";
import { Farm } from "../demo/worker/farm";

const FOLDER = join(import.meta.dir, "../demo/recording");
const WASM = join(import.meta.dir, "../../target/wasm32-wasip1/demo/farmslicer_demo.wasm");
const ready = existsSync(join(FOLDER, "recording.json")) && existsSync(WASM);

function profiles(): Profiles {
  const root = join(FOLDER, "resources/profiles");
  return Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => [join(e.parentPath, e.name).slice(root.length + 1).replace(/\\/g, "/"), readFileSync(join(e.parentPath, e.name), "utf8")]),
  );
}

// The answers are as many shapes as there are routes.
// oxlint-disable-next-line typescript/no-explicit-any
type Any = any;

describe.skipIf(!ready)("the demo's backend", () => {
  const recording = ready ? (JSON.parse(readFileSync(join(FOLDER, "recording.json"), "utf8")) as Recording) : ({} as Recording);
  const wasm = core(async () => ({ module: await WebAssembly.compile(readFileSync(WASM)), profiles: profiles() }));
  const at = Date.parse(recording.recorded_at ?? "2026-01-01");
  let now = at;
  let farm: Farm;
  let disk: Disk;

  beforeEach(async () => {
    now = at;
    setSystemTime();
    disk = memoryDisk();
    farm = await Farm.open(recording, disk, wasm, now);
  });

  const ask = (method: string, path: string, body?: unknown) =>
    answer(
      farm,
      new Request(`http://demo.example${path}`, {
        method,
        body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
      }),
      now,
    );
  const get = async (path: string): Promise<Any> => (await ask("GET", path)).json();
  const post = async (path: string, body: unknown = {}): Promise<Any> => (await ask("POST", path, body)).json();
  const was = (path: string): Any => recording.answers[path].body;
  const printer = (name: string): Any => was("/api/printers").find((p: Any) => p.name === name);
  const job = (key: string) => recording.job_keys[key];
  const later = (sec: number) => {
    now += sec * 1000;
  };

  // What the demo decides for itself: how far the running prints are, and
  // the printer that waits for its bed.
  const ITS_OWN = ["progress", "created_at", "started_at", "uploaded_at", "updated_at", "layer_age", "dispatch", "send_mode", "capabilities", "done_at"];
  const same = (v: unknown, running: string[]): unknown => {
    if (Array.isArray(v)) return v.map((x) => same(x, running));
    if (!v || typeof v !== "object") return v;
    return Object.fromEntries(
      Object.entries(v)
        .filter(([k]) => !ITS_OWN.includes(k) && k !== "status_note")
        // Whether it's busy names the print, which is at another point.
        .map(([k, x]) => [k, k === "busy" ? !!x : same(x, running)]),
    );
  };

  describe("answers as the server did", () => {
    const paths = Object.keys(recording.answers ?? {}).filter(
      (p) => !["/api/printers/status", "/api/status", "/api/inventory/usage"].includes(p),
    );
    test.each(paths)("%s", async (path) => {
      const running = recording.running.map((r) => r.print);
      const [ours, theirs] = [await get(path), was(path)];
      if (path.startsWith("/api/projects")) for (const p of [ours, theirs].flat()) delete p.can_edit;
      expect(same(ours, running)).toEqual(same(theirs, running) as Any);
    });
  });

  test("two prints are under way, a third of the way along", async () => {
    const active = await get("/api/prints?active=1");
    expect(active.map((p: Any) => [p.printer_name, p.status, p.progress]).sort()).toEqual([
      ["Voron", "printing", 35],
      ["X1C Left", "printing", 35],
    ]);
    const statuses: Any[] = await get("/api/printers/status");
    expect(statuses.filter((s) => s.state === "RUNNING")).toHaveLength(2);
    expect(statuses.filter((s) => !s.online)).toHaveLength(1);
  });

  test("a plate sent to a free printer prints, and waits for a verdict", async () => {
    const targets = await get(`/api/jobs/${job("benchyStandard")}/targets`);
    const free = targets.targets.filter((t: Any) => !t.incompatible && !t.busy);
    expect(free.map((t: Any) => t.name)).toEqual(["X1C Right"]);
    const print = await post(`/api/jobs/${job("benchyStandard")}/print`, { printer_id: free[0].printer_id, plate: 1, ignore_mapping_problems: true });
    expect(print).toMatchObject({ status: "uploading", name: "3DBenchy", username: farm.me.username });
    expect(print.file_name).toEndWith(".gcode.3mf");

    // It's taken now.
    const again = await ask("POST", `/api/jobs/${job("gear")}/print`, { printer_id: free[0].printer_id, ignore_mapping_problems: true });
    expect(again.status).toBe(409);

    later(40);
    const half = await get(`/api/prints/${print.id}`);
    expect(half.status).toBe("printing");
    expect(half.progress).toBeGreaterThan(20);
    expect(half.layer_age[0]).toBeGreaterThan(1);
    later(60);
    const over = await get(`/api/prints/${print.id}`);
    expect(over).toMatchObject({ status: "finished", progress: 100, can_record_outcome: true, outcome: null });
    expect(await post(`/api/prints/${print.id}/outcome`, { all: "good" })).toMatchObject({ outcome: "good", outcome_by: farm.me.username });
  });

  test("a print can be paused, resumed and stopped", async () => {
    const { print, printer: id } = recording.running[0];
    await post(`/api/prints/${print}/control`, { action: "pause" });
    expect((await get(`/api/prints/${print}`)).status).toBe("paused");
    await post(`/api/prints/${print}/control`, { action: "resume" });
    expect((await get(`/api/prints/${print}`)).status).toBe("printing");
    await post(`/api/prints/${print}/control`, { action: "stop" });
    const stopped = await get(`/api/prints/${print}`);
    expect(stopped).toMatchObject({ status: "cancelled", outcome: "failed", outcome_by: "printer" });
    expect(stopped.lines[0].reason).toBe("cancelled");
    expect((await get("/api/queue")).printers.find((p: Any) => p.printer_id === id).busy).toBeNull();
  });

  test("the cameras see what's on the beds", async () => {
    const see = (name: string) => get(`/api/demo/cameras/${printer(name).id}`);
    const left = await see("X1C Left");
    const { job_id, filament_colors } = was(`/api/prints/${recording.running[0].print}`);
    expect(left).toMatchObject({ name: "X1C Left", model: "Bambu Lab X1 Carbon", print: { id: recording.running[0].print, phase: "printing" } });
    expect(left.print.gcode).toContain(job_id);
    expect(left.print.colors[0]).toBe(JSON.parse(filament_colors)[0].slice(0, 7).toLowerCase());
    const { seconds } = recording.timelines[job_id];
    expect(left.print.seconds / seconds).toBeCloseTo(0.35);
    later(10);
    expect((await see("X1C Left")).print.seconds).toBeCloseTo(left.print.seconds + 10 * left.print.pace);
    expect((await see("X1C Right")).print).toBeNull();

    await post(`/api/prints/${recording.running[0].print}/control`, { action: "stop" });
    // It's still there until somebody takes it off.
    expect((await see("X1C Left")).print).toMatchObject({ phase: "cancelled", pace: 0 });
    later(5);
    await post(`/api/printers/${printer("X1C Left").id}/bed-clear`);
    expect((await see("X1C Left")).print).toBeNull();
  });

  test("printers have a camera if they had one, unless they're off", async () => {
    const has = (await get("/api/printers")).filter((p: Any) => p.capabilities.camera).map((p: Any) => p.name);
    expect(has).toEqual(["Voron", "X1C Left", "X1C Right"]);
  });

  test("clearing the bed sends the next plate from the queue", async () => {
    const mk4s = printer("MK4S").id;
    const row = async () => (await get("/api/queue")).printers.find((p: Any) => p.printer_id === mk4s);
    expect(await row()).toMatchObject({ busy: null, send_mode: "confirm", dispatch: { waiting_for: "bed" } });
    const next = (await row()).next;
    later(5);
    await post(`/api/printers/${mk4s}/bed-clear`);
    expect((await row()).busy).toContain("uploading Shelf bracket");
    expect((await get("/api/queue?status=sent")).entries.map((e: Any) => e.id)).toEqual([next]);
    later(100);
    const [last] = await get(`/api/prints?printer=${mk4s}&limit=1`);
    expect(last).toMatchObject({ status: "finished", outcome: null });
    // It waits for the bed again.
    expect((await row()).dispatch.waiting_for).toBe("bed");
  });

  test("the queue takes plates, puts one first, and lets one go", async () => {
    const [added] = await post("/api/queue", { job_id: job("gear"), plate: 1 });
    const ids = async () => (await get("/api/queue")).entries.map((e: Any) => e.id);
    expect((await ids()).at(-1)).toBe(added.id);
    await ask("PATCH", `/api/queue/${added.id}`, { position: "top" });
    expect((await ids())[0]).toBe(added.id);
    expect((await ask("DELETE", `/api/queue/${added.id}`)).status).toBe(204);
    expect(await ids()).not.toContain(added.id);
  });

  const saved = (path: string) => {
    const { file, gzip } = recording.files[path];
    const bytes = readFileSync(join(FOLDER, "files", file));
    return gzip ? gunzipSync(bytes) : bytes;
  };

  test("a slice made in the browser becomes a job that prints", async () => {
    const { inputs, plates } = was(`/api/jobs/${job("clips")}`);
    const form = new FormData();
    form.append("source", "browser");
    form.append("machine", inputs.machine);
    form.append("process", inputs.process);
    for (const f of inputs.filaments) form.append("filament", f);
    form.append("colours", JSON.stringify(inputs.colours));
    form.append("bed_type", inputs.bed_type);
    form.append("overrides", "{}");
    form.append("plates", JSON.stringify({ plates }));
    form.append("model", new File(["solid clip"], "Clip.stl"));
    const res = await ask("POST", "/api/jobs", form);
    const made = (await res.json()) as Any;
    expect(made.error ?? null).toBeNull();
    expect(res.status).toBe(201);
    expect(made).toMatchObject({ status: "slicing", slice_options: { package: true, printer_model_id: "N1", model_name: "Clip.stl" } });
    // The settings the server came to.
    expect(JSON.parse(made.config_json)).toEqual(JSON.parse(was(`/api/jobs/${job("clips")}`).config_json));

    expect((await ask("POST", `/api/jobs/${made.id}/progress`, { percent: 40, message: "Generating perimeters" })).status).toBe(200);
    expect(await get(`/api/jobs/${made.id}`)).toMatchObject({ progress: 40, progress_message: "Generating perimeters" });

    const result = new FormData();
    result.append("gcode", new File([saved(`/api/jobs/${job("clips")}/gcode`)], "x.gcode"));
    // The file itself says.
    result.append("print_time_sec", "1");
    result.append("filament_used_g", "1");
    result.append("warnings", "[]");
    const done = await post(`/api/jobs/${made.id}/result`, result);
    expect(done.status).toBe("done");
    // To the second: the header rounds what the server's slicer counted.
    expect(Math.abs(done.print_time_sec - was(`/api/jobs/${job("clips")}`).print_time_sec)).toBeLessThanOrEqual(1);
    expect((await ask("GET", `/api/jobs/${made.id}/gcode?plate=1`)).status).toBe(200);
    expect((await get("/api/slices"))[0].job_id).toBe(made.id);

    // It's still there for another tab, or tomorrow's.
    farm = await Farm.open(recording, disk, wasm, now + 1000);
    expect((await get("/api/jobs"))[0].id).toBe(made.id);

    expect((await ask("DELETE", `/api/jobs/${made.id}`)).status).toBe(204);
    expect((await ask("GET", `/api/jobs/${made.id}`)).status).toBe(404);
  });

  test("labels go on and off", async () => {
    const { labels } = await get("/api/labels");
    const put = (on: boolean) => ask("PUT", `/api/labels/${labels[1].id}/items`, { kind: "job", target_id: job("planter"), on });
    expect((await put(true)).status).toBe(204);
    expect((await get("/api/labels")).links.job[job("planter")]).toEqual([labels[1].id]);
    await put(false);
    expect((await get("/api/labels")).links.job[job("planter")]).toEqual([]);
  });

  test("what it doesn't do is refused in words", async () => {
    const res = await ask("POST", "/api/projects", { name: "x" });
    expect(res.status).toBe(501);
    expect(((await res.json()) as Any).error).toStartWith("This isn't available in the demo.");
  });

  test("it starts over a day later, or when asked", async () => {
    await ask("POST", "/api/queue", { job_id: job("gear") });
    await ask("POST", "/api/demo/reset");
    expect((await get("/api/queue")).entries).toHaveLength(was("/api/queue").entries.length);
    await ask("POST", "/api/queue", { job_id: job("gear") });
    now += 25 * 3_600_000;
    farm = await Farm.open(recording, disk, wasm, now);
    expect((await get("/api/queue")).entries).toHaveLength(was("/api/queue").entries.length);
    // Its times are today's.
    expect(Date.parse(`${(await get("/api/jobs"))[0].created_at.replace(" ", "T")}Z`)).toBeGreaterThan(now - 24 * 3_600_000);
  });
});
