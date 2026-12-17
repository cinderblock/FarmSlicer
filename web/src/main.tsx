import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AuthProvider } from "./AuthProvider";
import App from "./App";
import { installErrorReporting } from "./errorReporting";
import { installUpdateWatch } from "./appUpdate";
import { registerServiceWorker } from "./serviceWorker";
import { installAppPrompt } from "./installApp";
import "./index.css";

// First, so errors while the app starts are caught too.
installErrorReporting();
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
