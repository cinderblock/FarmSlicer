// What a plate holds, and what it costs (src/outcomes.rs, src/cost.rs).
import type { Prices } from "../../src/printers";
import { type Farm, type Job, type JobRow, type Line, packageOf, type Plate } from "./farm";
import { itemOf } from "./projects";

const partName = (file: string) =>
  (file.split(/[/\\]/).pop() ?? file).replace(/(.)(\.gcode\.3mf|\.3mf|\.stl|\.step|\.stp|\.obj|\.amf)$/i, "$1");

interface Layout {
  objects: { model: number; placement?: unknown }[];
}

/** Every plate's parts, as the job was made. */
export const layoutsOf = (row: JobRow): Layout[] =>
  row.plate_json ? (JSON.parse(row.plate_json) as { plates: Layout[] }).plates : [{ objects: [{ model: 0 }] }];

/** One line per kind of part on the plate, its outcome still open. */
export function linesOf(farm: Farm, job: Job, plate: number): Line[] {
  const lines: Line[] = [];
  for (const { model } of layoutsOf(job.row)[plate - 1]?.objects ?? []) {
    const line = lines.find((l) => l.model_idx === model);
    if (line) line.planned++;
    else {
      lines.push({
        line: lines.length,
        item_id: itemOf(farm, job.row.id, plate, `model:${model}`),
        model_idx: model,
        name: partName(job.models[model]?.name ?? `Model ${model + 1}`),
        planned: 1,
        good: null,
        failed: null,
        reason: null,
      });
    }
  }
  return lines;
}

const cents = (v: number) => Math.round(v * 100) / 100;

/** What the plates' filament costs. */
export function cost(farm: Farm, plates: Plate[]): number | null {
  const prices = farm.recorded<Prices>("/api/prices");
  if (!prices || !plates.length) return null;
  const perKg = (material: string) => {
    const find = (name: string) => Object.entries(prices.per_kg).find(([m]) => m.toLowerCase() === name.toLowerCase())?.[1];
    return find(material.trim()) ?? find(material.trim().split(/[ -]/)[0]) ?? prices.default_per_kg;
  };
  const grams = (p: Plate, f: Plate["filaments"][number]) => p.check?.filament_g?.[f.id] ?? f.used_g;
  return cents(plates.flatMap((p) => p.filaments.map((f) => (grams(p, f) * perKg(f.material)) / 1000)).reduce((a, b) => a + b, 0));
}

export const jobCost = (farm: Farm, row: JobRow) => cost(farm, packageOf(row)?.plates ?? []);
