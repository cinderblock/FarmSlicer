// The demo's backend: every request the web app makes, answered here. What
// has no handler gets the recorded answer, if there is one, for reading;
// changes the demo doesn't do are refused in words.
import { cameraRoutes } from "./cameras";
import type { Farm, Labels } from "./farm";
import { CoreError } from "./core";
import { fileRoutes } from "./files";
import { type Ask, body, created, newId, Refusal, refused, router, type Routes } from "./http";
import { jobRoutes, NOT_HERE } from "./jobs";
import { printRoutes } from "./prints";
import { projectRoutes } from "./projects";

function labelsOf(farm: Farm): Labels {
  const labels = farm.labels.get("labels");
  if (!labels) throw new Error("the demo has no labels");
  return labels;
}

function labelOr404(labels: Labels, id: string) {
  const label = labels.labels.find((l) => l.id === id);
  if (!label) throw new Refusal(404, "no such label");
  return label;
}

const labelName = (name: string | undefined) => {
  const n = name?.trim() ?? "";
  if (!n || n.length > 40) throw new Refusal(400, "name: 1-40 characters");
  return n;
};

const labelRoutes: Routes = {
  "GET /api/labels": ({ farm }) => labelsOf(farm),
  async "POST /api/labels"({ farm, request, time }) {
    const labels = labelsOf(farm);
    const ask = await body<{ name: string; color: string; scope: string }>(request);
    const label = {
      id: newId(),
      name: labelName(ask.name),
      color: ask.color ?? "gray",
      scope: ask.scope ?? "user",
      owner_id: "",
      owner_name: null,
      can_manage: true,
      created_at: time,
      created_by: farm.me.id,
    };
    farm.labels.put("labels", { ...labels, labels: [...labels.labels, label] });
    return created(label);
  },
  async "PUT /api/labels/:id"({ farm, request, path }) {
    const labels = labelsOf(farm);
    const ask = await body<{ name: string; color: string }>(request);
    const label = { ...labelOr404(labels, path.id), name: labelName(ask.name) };
    if (ask.color) label.color = ask.color;
    farm.labels.put("labels", { ...labels, labels: labels.labels.map((l) => (l.id === label.id ? label : l)) });
    return label;
  },
  "DELETE /api/labels/:id"({ farm, path }) {
    const labels = labelsOf(farm);
    labelOr404(labels, path.id);
    const links = Object.fromEntries(
      Object.entries(labels.links).map(([kind, items]) => [
        kind,
        Object.fromEntries(Object.entries(items).map(([item, ids]) => [item, ids.filter((l) => l !== path.id)])),
      ]),
    );
    farm.labels.put("labels", { ...labels, labels: labels.labels.filter((l) => l.id !== path.id), links });
  },
  async "PUT /api/labels/:id/items"({ farm, request, path }) {
    const labels = labelsOf(farm);
    labelOr404(labels, path.id);
    const { kind = "job", target_id = "", on } = await body<{ kind: string; target_id: string; on: boolean }>(request);
    const others = (labels.links[kind]?.[target_id] ?? []).filter((l) => l !== path.id);
    const links = { ...labels.links, [kind]: { ...labels.links[kind], [target_id]: on ? [...others, path.id] : others } };
    farm.labels.put("labels", { ...labels, links });
  },
};

/** A recorded list, narrowed as the server would. */
const narrowed =
  <T>(path: string, keep: (row: T, ask: Ask) => boolean) =>
  (ask: Ask) =>
    (ask.farm.recorded<T[]>(path) ?? []).filter((row) => keep(row, ask));

const profileRoutes: Routes = {
  async "GET /api/profiles/resolve"({ farm, query }) {
    const [machine, process, filament] = ["machine", "process", "filament"].map((q) => query.get(q) ?? "");
    return farm.core.ask({ do: "resolve", machine, process, filament });
  },
  "GET /api/profiles/resolve-single": ({ farm, query }) => farm.core.ask({ do: "resolve_single", name: query.get("name") ?? "" }),
};

const otherRoutes: Routes = {
  // Always this browser: there's no server to slice on.
  "GET /api/status": ({ farm }) => ({ ...farm.recorded<object>("/api/status"), browser_engine_available: true, slicer_busy: true }),
  "GET /api/inventory/spools": narrowed<{ state: string }>("/api/inventory/spools", (s, { query }) => !query.get("state") || s.state === query.get("state")),
  "GET /api/inventory/usage"({ farm, query, now }) {
    const usage = farm.recorded<{ days: number; entries: { at: string }[] }>("/api/inventory/usage");
    const days = Number(query.get("days")) || 30;
    const from = now - days * 86_400_000;
    return { days, entries: usage?.entries.filter((e) => Date.parse(`${e.at.replace(" ", "T")}Z`) >= from) ?? [] };
  },
  // Nobody to share with; the page then has no "Share".
  "GET /api/shares"() {
    throw new Refusal(403, NOT_HERE);
  },
  // None on this network, which it never looks at.
  "GET /api/discovery": () => [],
  // Errors in the demo go to the console, not to anyone's farm.
  "POST /api/feedback/errors": () => undefined,
  // The demo's own.
  "GET /api/demo": ({ farm }) => ({ since: farm.since }),
  async "POST /api/demo/reset"({ farm, now }) {
    await farm.reset(now);
  },
};

const route = router(jobRoutes, fileRoutes, printRoutes, projectRoutes, labelRoutes, profileRoutes, cameraRoutes, otherRoutes);

export async function answer(farm: Farm, request: Request, now: number): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  try {
    farm.settle(now);
    const answered = await route(farm, request, now);
    if (answered) return answered;
    if (request.method !== "GET") throw new Refusal(501, NOT_HERE);
    const recorded = farm.recorded(pathname + search);
    if (recorded !== undefined) return Response.json(recorded);
    console.error(`The demo has no answer for ${pathname}${search}`);
    throw new Refusal(501, NOT_HERE);
  } catch (e) {
    if (e instanceof Refusal) return refused(e);
    if (e instanceof CoreError) return refused(new Refusal(400, e.message));
    console.error(`The demo failed at ${request.method} ${pathname}`, e);
    return refused(new Refusal(500, e instanceof Error ? e.message : String(e)));
  }
}
