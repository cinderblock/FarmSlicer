// The simulated printers' cameras. A real one's pictures come over a
// WebSocket, the one thing a service worker can't answer, so the demo puts
// itself in front of `WebSocket`: for a printer's camera the app gets
// pictures drawn here instead (worker.ts), and doesn't know.
import type { Look, Said, Word } from "./worker";

const CAMERA = /^\/api\/printers\/([^/]+)\/camera$/;

let worker: Worker | undefined;

function artist(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    worker.onerror = (e) => console.error("The demo's cameras stopped", e.message);
  }
  return worker;
}

/** When somebody can see the page. */
const visible = () =>
  new Promise<void>((resolve) => {
    if (!document.hidden) return resolve();
    const look = () => {
      if (document.hidden) return;
      document.removeEventListener("visibilitychange", look);
      resolve();
    };
    document.addEventListener("visibilitychange", look);
  });

/** What components/CameraView.tsx uses of a WebSocket. */
class DrawnCamera {
  onmessage: ((e: { data: string | ArrayBuffer }) => void) | null = null;
  onclose: (() => void) | null = null;
  binaryType = "arraybuffer";
  readyState: number;
  private readonly port: MessagePort;

  constructor(printer: string, query: URLSearchParams) {
    this.readyState = WebSocket.OPEN;
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    port1.onmessage = ({ data }: MessageEvent<Said>) => void this.take(data);
    const look: Look = {
      printer,
      live: query.get("mode") !== "preview",
      active: query.get("priority") !== "idle",
      calm: matchMedia("(prefers-reduced-motion: reduce)").matches,
    };
    artist().postMessage(look, [port2]);
  }

  private say(word: Word) {
    this.port.postMessage(word);
  }

  private async take(data: Said) {
    if (this.readyState !== WebSocket.OPEN) return;
    if (data === null) {
      this.end();
      this.onclose?.();
      return;
    }
    this.onmessage?.({ data });
    if (typeof data === "string") return;
    await visible();
    this.say("next");
  }

  send(text: string) {
    const { type, priority } = JSON.parse(text) as { type: string; priority?: "active" | "idle" };
    if (type === "priority" && priority) this.say(priority);
  }

  close() {
    this.say("gone");
    this.end();
  }

  private end() {
    this.readyState = WebSocket.CLOSED;
    this.port.close();
  }
}

/** From now on, a WebSocket to a printer's camera is a drawn one. */
export function drawCameras() {
  window.WebSocket = new Proxy(window.WebSocket, {
    construct(real, [url, ...more]: [string | URL, ...unknown[]], made) {
      const { pathname, searchParams } = new URL(url, location.href);
      const printer = CAMERA.exec(pathname)?.[1];
      return printer ? new DrawnCamera(decodeURIComponent(printer), searchParams) : Reflect.construct(real, [url, ...more], made);
    },
  });
}
