import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AuthProvider } from "./AuthProvider";
import App from "./App";
import { DEMO } from "./demo";
import { installErrorReporting } from "./errorReporting";
import { installUpdateWatch } from "./appUpdate";
import { registerServiceWorker } from "./serviceWorker";
import { installAppPrompt } from "./installApp";
import "./index.css";

// The demo's backend is in the page's own service worker (web/demo).
if (import.meta.env.MODE === "demo") await (await import("../demo/page/start")).startDemo();

// First, so errors while the app starts are caught too. The demo has nobody
// to report them to.
if (!DEMO) installErrorReporting();
installUpdateWatch();
installAppPrompt();
void registerServiceWorker();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AuthProvider>
      <App />
    </AuthProvider>
  </StrictMode>,
);
