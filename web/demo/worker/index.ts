// The demo's service worker. It takes the place of the app's own (/sw.js),
// and is the backend: requests for /api/ never leave the browser. Every
// tab of the demo talks to this one worker, so they agree with each other.
import type { Recording } from "../recording";
import { answer } from "./api";
import { core } from "./core";
import { browserDisk } from "./disk";
import { Farm } from "./farm";
import { scope } from "./scope";

const DATA = "/demo-data";

async function data(name: string): Promise<Response> {
  const res = await fetch(`${DATA}/${name}`);
  if (!res.ok) throw new Error(`the demo's ${name} is missing (HTTP ${res.status})`);
  return res;
}

const wasm = core(async () => {
  const [module, profiles] = await Promise.all([
    WebAssembly.compileStreaming(data("farmslicer-demo.wasm")),
    data("profiles.json").then((r) => r.json()),
  ]);
  return { module, profiles };
});

let opened: Promise<Farm> | undefined;

function farm(): Promise<Farm> {
  opened ??= (async () => {
    const [recording, disk] = await Promise.all([data("recording.json").then((r) => r.json() as Promise<Recording>), browserDisk()]);
    return Farm.open(recording, disk, wasm, Date.now());
  })().catch((e: unknown) => {
    // The next request tries again.
    opened = undefined;
    throw e;
  });
  return opened;
}

// A new version takes over at once: its state is in IndexedDB.
scope.addEventListener("install", () => void scope.skipWaiting());
scope.addEventListener("activate", (e) => e.waitUntil(scope.clients.claim()));

// A page loaded past this worker (a hard reload) asks for it.
scope.addEventListener("message", (e) => {
  if (e.data === "claim") e.waitUntil(scope.clients.claim());
});

scope.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== scope.location.origin) return;
  if (e.request.mode === "navigate" && !url.pathname.startsWith("/api/")) {
    // A page opened again the next day starts over; one left open doesn't.
    if (opened) e.waitUntil(opened.then((f) => (f.stale(Date.now()) ? f.reset(Date.now()) : undefined)));
    return;
  }
  if (!url.pathname.startsWith("/api/")) return;
  e.respondWith(
    farm()
      .then((f) => answer(f, e.request, Date.now()))
      .catch((err: unknown) => {
        console.error("The demo can't start", err);
        return Response.json({ error: `The demo can't start. Try reloading the page. (${err instanceof Error ? err.message : String(err)})` }, { status: 503 });
      }),
  );
});
