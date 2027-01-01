// Projects: to look at, with their counts following the prints and the queue
// (src/projects.rs). Changing them is left to a real FarmSlicer.
import { ACTIVE, type Farm, packageOf } from "./farm";
import { type Ask, Refusal, type Routes } from "./http";

interface JobPart {
  item_id: string;
  job_id: string;
  plate: number;
  part: string;
  copies: number;
}

interface Item {
  id: string;
  name: string;
  quantity: number;
  done_at: string | null;
  [field: string]: unknown;
}

interface Project {
  id: string;
  name: string;
  status: string;
  due_at: string | null;
  items: Item[];
  jobs: { job_id: string; parts: JobPart[]; [field: string]: unknown }[];
  [field: string]: unknown;
}

const projects = (farm: Farm): Project[] =>
  (farm.recorded<{ id: string }[]>("/api/projects") ?? []).map((p) => farm.recorded<Project>(`/api/projects/${p.id}`) as Project);

const partsOf = (p: Project) => p.jobs.flatMap((j) => j.parts);

/** The project item a part of a job's plate is for. */
export function itemOf(farm: Farm, job: string, plate: number, part: string): string | null {
  return (
    projects(farm)
      .flatMap(partsOf)
      .find((x) => x.job_id === job && x.plate === plate && x.part === part)?.item_id ?? null
  );
}

/** One of the projects' items, named with its project. */
export function itemNamed(farm: Farm, id: string | null) {
  for (const p of projects(farm)) {
    const item = p.items.find((i) => i.id === id);
    if (item) return { id: item.id, name: item.name, project_id: p.id, project_name: p.name };
  }
  return null;
}

/** The projects these lines are for. */
export function projectsOf(farm: Farm, lines: { item_id: string | null }[]) {
  return projects(farm)
    .filter((p) => p.items.some((i) => lines.some((l) => l.item_id === i.id)))
    .map(({ id, name, status, due_at }) => ({ id, name, status, due_at }));
}

/** Where an item's copies stand. */
function countOf(farm: Farm, project: Project, item: Item) {
  const n = { good: 0, failed: 0, unchecked: 0, printing: 0, queued: 0 };
  for (const print of farm.prints.all().map((p) => p.row)) {
    for (const l of print.lines.filter((x) => x.item_id === item.id)) {
      n.good += l.good ?? 0;
      n.failed += l.failed ?? 0;
      if (ACTIVE.includes(print.status)) n.printing += l.planned;
      else if (print.status === "finished" && !print.outcome) n.unchecked += l.planned;
    }
  }
  for (const part of partsOf(project).filter((x) => x.item_id === item.id)) {
    n.queued += part.copies * farm.queueList().filter((e) => e.job_id === part.job_id && e.plate === part.plate).length;
  }
  const missing = Math.max(0, item.quantity - n.good - n.unchecked - n.printing - n.queued);
  return { ...n, missing, done: n.good >= item.quantity };
}

function view(farm: Farm, project: Project, time: string) {
  const items = project.items.map((item) => {
    const count = countOf(farm, project, item);
    return { ...item, ...count, done_at: count.done ? (item.done_at ?? time) : null };
  });
  const sum = (of: (i: (typeof items)[number]) => number) => items.reduce((n, i) => n + of(i), 0);
  return {
    ...project,
    items,
    can_edit: false,
    status: items.every((i) => i.done) ? "printed" : "open",
    summary: {
      items: items.length,
      items_done: sum((i) => Number(i.done)),
      wanted: sum((i) => i.quantity),
      // One's surplus doesn't make up for another's shortfall.
      good: sum((i) => Math.min(i.good, i.quantity)),
      failed: sum((i) => i.failed),
      unchecked: sum((i) => i.unchecked),
      printing: sum((i) => i.printing),
      queued: sum((i) => i.queued),
      missing: sum((i) => i.missing),
    },
  };
}

function list({ farm, query, time }: Ask) {
  const statuses = query.get("status")?.split(",").filter(Boolean);
  const text = query.get("q")?.toLowerCase();
  return projects(farm)
    .map((p) => view(farm, p, time))
    .filter((p) => !statuses?.length || statuses.includes(p.status) || (statuses.includes("active") && p.status !== "archived"))
    .filter((p) => !text || p.name.toLowerCase().includes(text))
    .map((p) => {
      const { items: _, jobs: __, ...row } = p;
      return row;
    });
}

function get({ farm, path, time }: Ask) {
  const project = projects(farm).find((p) => p.id === path.id);
  if (!project) throw new Refusal(404, "project not found");
  return {
    ...view(farm, project, time),
    jobs: project.jobs
      .filter((j) => farm.jobs.get(j.job_id))
      .map((j) => {
        const { row } = farm.job(j.job_id);
        return {
          ...j,
          status: row.status,
          sendable: !!packageOf(row),
          prints: farm
            .printList()
            .filter((p) => p.job_id === j.job_id)
            // Oldest first.
            .reverse()
            .map(({ id, plate, printer_name, status, outcome, created_at, finished_at }) => ({
              id,
              plate,
              printer_name,
              status,
              outcome,
              created_at,
              finished_at,
            })),
        };
      }),
  };
}

export const projectRoutes: Routes = {
  "GET /api/projects": list,
  "GET /api/projects/:id": get,
};
