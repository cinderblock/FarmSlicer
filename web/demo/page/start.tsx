// The demo's part of the page (src/main.tsx, in `--mode demo` only): waits
// until the service worker answers for the server, then says it's a demo.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CHANGELOG } from "../../src/changelog";
import { registerServiceWorker } from "../../src/serviceWorker";
import { markSeen } from "../../src/whatsNew";
import { drawCameras } from "./camera/socket";
import { Strip, Trouble } from "./Strip";
import "./demo.css";

/** Longer than a first install of the worker takes on a slow phone. */
const PATIENCE = 15_000;

/** Resolves once the worker answers this page's requests; false: it won't. */
async function controlled(): Promise<boolean> {
  if (!(await registerServiceWorker())) return false;
  const workers = navigator.serviceWorker;
  if (workers.controller) return true;
  return new Promise((resolve) => {
    workers.addEventListener("controllerchange", () => resolve(true), { once: true });
    setTimeout(() => resolve(!!workers.controller), PATIENCE);
    // After a hard reload the worker is there, but not this page's.
    void workers.ready.then((r) => r.active?.postMessage("claim"));
  });
}

export async function startDemo(): Promise<void> {
  const at = document.createElement("div");
  at.className = "demo-at";
  document.getElementById("root")?.before(at);
  const root = createRoot(at);
  // All of it is new to a visitor.
  markSeen(CHANGELOG[0].id);
  // There's no server to slice on.
  if (!localStorage.getItem("farmslicer.compute")) localStorage.setItem("farmslicer.compute", "browser");
  if (!(await controlled())) {
    root.render(<Trouble />);
    // Nothing would answer the app.
    return new Promise(() => {});
  }
  drawCameras();
  root.render(
    <StrictMode>
      <Strip />
    </StrictMode>,
  );
}
