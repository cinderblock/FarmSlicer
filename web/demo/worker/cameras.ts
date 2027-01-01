// What the simulated printers' cameras see. The pictures are drawn in the
// page (page/camera): a service worker can't answer a WebSocket, nor draw in 3D.
import { type ColoredJob, jobColors, packagePlates, printColors } from "../../src/jobConfig";
import type { OnBed, Sight } from "../sight";
import { doneAt, phaseAt, type Run, speed } from "./clock";
import type { Farm, OnFarm } from "./farm";
import type { Routes } from "./http";
import { bedCleared, printerOr404 } from "./prints";

function onBed(farm: Farm, printer: OnFarm, run: Run, now: number): OnBed | null {
  const phase = phaseAt(run, now);
  const print = farm.prints.get(run.print)?.row;
  if (phase === "uploading" || !print?.job_id) return null;
  const over = phase === "finished" || phase === "cancelled";
  if (over && bedCleared(farm, printer)) return null;
  const job = farm.jobs.get(print.job_id)?.row;
  if (!job) return null;
  const plate = packagePlates(job.package_json).find((p) => p.index === print.plate);
  const sliced = { ...job, inputs: JSON.parse(job.inputs_json ?? "null") } as unknown as ColoredJob;
  // The slicer's total and the G-code's own clock differ a little.
  const scale = run.timeline.seconds / run.total;
  return {
    id: print.id,
    gcode: `/api/jobs/${job.id}/gcode?plate=${print.plate}`,
    colors: printColors(print.filament_colors as string | null, jobColors(sliced, plate)),
    phase,
    seconds: doneAt(run, now) * scale,
    pace: phase === "printing" ? speed(run) * scale : 0,
  };
}

export function sightOf(farm: Farm, printer: OnFarm, now: number): Sight {
  const { row, run } = printer;
  return { name: row.name, model: String(row.machine_profile), at: now, print: run && onBed(farm, printer, run, now) };
}

export const cameraRoutes: Routes = {
  "GET /api/demo/cameras/:id": ({ farm, path, now }) => sightOf(farm, printerOr404(farm, path.id), now),
};
