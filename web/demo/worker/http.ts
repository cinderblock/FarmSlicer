// Requests to the demo's backend, and which handler takes each.
import { sqlTime } from "./dates";
import type { Farm } from "./farm";

/** A refusal, answered as the server's are: `{error, …}`. */
export class Refusal extends Error {
  readonly status: number;
  readonly more: Record<string, unknown>;

  constructor(status: number, error: string, more: Record<string, unknown> = {}) {
    super(error);
    this.status = status;
    this.more = more;
  }
}

export interface Ask {
  farm: Farm;
  request: Request;
  query: URLSearchParams;
  /** The path's `:parts`. */
  path: Record<string, string>;
  now: number;
  /** `now`, as the server writes times. */
  time: string;
}

type Handler = (ask: Ask) => unknown;

interface Route {
  method: string;
  pattern: RegExp;
  parts: string[];
  handler: Handler;
}

/** `"GET /api/jobs/:id"` → its handler. What it returns goes out as JSON,
 *  unless it's a `Response`; nothing at all is a 204. */
export type Routes = Record<string, Handler>;

export function router(...groups: Routes[]): (farm: Farm, request: Request, now: number) => Promise<Response | null> {
  const routes: Route[] = groups.flatMap((g) =>
    Object.entries(g).map(([key, handler]) => {
      const [method, path] = key.split(" ");
      const parts = [...path.matchAll(/:(\w+)/g)].map((m) => m[1]);
      return { method, pattern: new RegExp(`^${path.replace(/:\w+/g, "([^/]+)")}$`), parts, handler };
    }),
  );
  return async (farm, request, now) => {
    const url = new URL(request.url);
    for (const { method, pattern, parts, handler } of routes) {
      const found = method === request.method && pattern.exec(url.pathname);
      if (!found) continue;
      const path = Object.fromEntries(parts.map((p, i) => [p, decodeURIComponent(found[i + 1])]));
      const answer = await handler({ farm, request, query: url.searchParams, path, now, time: sqlTime(now) });
      if (answer instanceof Response) return answer;
      return answer === undefined ? new Response(null, { status: 204 }) : Response.json(answer);
    }
    return null;
  };
}

export const created = (body: unknown) => Response.json(body, { status: 201 });

export const refused = (e: Refusal) => Response.json({ error: e.message, ...e.more }, { status: e.status });

/** The request's JSON body; an empty one is `{}`. */
export async function body<T extends object>(request: Request): Promise<Partial<T>> {
  const text = await request.text();
  try {
    return (text ? JSON.parse(text) : {}) as Partial<T>;
  } catch {
    throw new Refusal(400, "the request's body isn't JSON");
  }
}

export const newId = () => crypto.randomUUID();
