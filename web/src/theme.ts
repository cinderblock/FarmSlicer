// Light, dark, or whatever the system uses, and whether the 3D views follow
// it or stay dark: remembered per browser. index.html applies the stored
// choices before the first paint (the same keys and attributes), so a page
// never flashes the other theme; this module changes them afterwards. What's
// showing is read back from the attributes, so the stylesheet and the 3D
// views' colours (components/viewer/palette.ts) can't disagree.
import { useSyncExternalStore } from "react";

export type ThemeChoice = "system" | "light" | "dark";
/** The 3D views: always dark, or the site's theme. */
export type ViewerChoice = "dark" | "site";

export const THEME_LABELS: Record<ThemeChoice, string> = {
  system: "System theme",
  light: "Light theme",
  dark: "Dark theme",
};

const KEY = "farmslicer.theme";
const VIEWER_KEY = "farmslicer.viewerTheme";
const CHANGED = "farmslicer:theme";

const root = () => document.documentElement;
const lightSystem = () => window.matchMedia?.("(prefers-color-scheme: light)");

export function themeChoice(): ThemeChoice {
  const t = root().dataset.theme;
  return t === "light" || t === "dark" ? t : "system";
}

export function viewerChoice(): ViewerChoice {
  return root().dataset.viewer === "site" ? "site" : "dark";
}

/** The theme actually showing. */
export function effectiveTheme(choice = themeChoice()): "light" | "dark" {
  if (choice !== "system") return choice;
  return lightSystem()?.matches ? "light" : "dark";
}

/** The theme the 3D views show. */
export function viewerTheme(): "light" | "dark" {
  return viewerChoice() === "site" ? effectiveTheme() : "dark";
}

function apply(theme: ThemeChoice, viewer: ViewerChoice) {
  if (theme === "system") delete root().dataset.theme;
  else root().dataset.theme = theme;
  if (viewer === "site") root().dataset.viewer = viewer;
  else delete root().dataset.viewer;
  // The browser's own chrome (the address bar on phones, the installed
  // app's title bar) follows: the sidebar's colour.
  const meta = document.querySelector('meta[name="theme-color"]');
  meta?.setAttribute("content", effectiveTheme(theme) === "light" ? "#ffffff" : "#131823");
  window.dispatchEvent(new Event(CHANGED));
}

/** Remember `value`, or forget the key when it's the default. */
function store(key: string, value: string, standard: string) {
  try {
    if (value === standard) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the choice lasts until the page reloads.
  }
}

export function setThemeChoice(choice: ThemeChoice) {
  store(KEY, choice, "system");
  apply(choice, viewerChoice());
}

export function setViewerChoice(choice: ViewerChoice) {
  store(VIEWER_KEY, choice, "dark");
  apply(themeChoice(), choice);
}

/** The next choice for a one-button toggle: system → light → dark → system. */
export function nextTheme(choice: ThemeChoice): ThemeChoice {
  return choice === "system" ? "light" : choice === "light" ? "dark" : "system";
}

/** Changed in another tab: show it here too. */
function onStorage(e: StorageEvent) {
  if (e.key !== KEY && e.key !== VIEWER_KEY && e.key !== null) return;
  const value = (key: string) => localStorage.getItem(key);
  const t = value(KEY);
  apply(t === "light" || t === "dark" ? t : "system", value(VIEWER_KEY) === "site" ? "site" : "dark");
}
const onSystem = () => apply(themeChoice(), viewerChoice());

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener(CHANGED, notify);
    window.addEventListener("storage", onStorage);
    lightSystem()?.addEventListener("change", onSystem);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.removeEventListener(CHANGED, notify);
    window.removeEventListener("storage", onStorage);
    lightSystem()?.removeEventListener("change", onSystem);
  };
}

export function useTheme(): [ThemeChoice, (c: ThemeChoice) => void] {
  return [useSyncExternalStore(subscribe, themeChoice), setThemeChoice];
}

export function useViewerChoice(): [ViewerChoice, (c: ViewerChoice) => void] {
  return [useSyncExternalStore(subscribe, viewerChoice), setViewerChoice];
}

/** The theme the 3D views show, as it changes. */
export function useViewerTheme(): "light" | "dark" {
  return useSyncExternalStore(subscribe, viewerTheme);
}
