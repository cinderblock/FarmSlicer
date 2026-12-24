// The 3D views' own colours in each theme: what three.js draws, which can't
// read the stylesheet's tokens. Colours that mean something on a part or a
// toolpath (filaments, features, supports, X/Y/Z) are the same in both.

import { useViewerTheme } from "../../theme";

export type ViewerTheme = "light" | "dark";

export interface ViewerColors {
  plate: string;
  gridMinor: string;
  gridMajor: string;
  plateEdge: string;
  /** The printable volume's edges. */
  volume: string;
  /** Stands out most from the background: handles pointed at, snapped points, the nozzle. */
  marker: string;
  ticks: string;
  /** Guides, the cut plane, what's being dragged or measured. */
  highlight: string;
  /** The selection's box, connectors, a face's normal. */
  accent: string;
}

export const VIEWER_COLORS: Record<ViewerTheme, ViewerColors> = {
  dark: {
    plate: "#1b222c",
    gridMinor: "#2a3442",
    gridMajor: "#3b4859",
    plateEdge: "#5d6f88",
    volume: "#2f3b4d",
    marker: "#ffffff",
    ticks: "#d8dee9",
    highlight: "#ffd23f",
    accent: "#58a6ff",
  },
  // The plate stays a mid grey, so white parts stand out on it.
  light: {
    plate: "#c2cad6",
    gridMinor: "#8593a8",
    gridMajor: "#5b6a82",
    plateEdge: "#3f4d64",
    volume: "#76859b",
    marker: "#182031",
    ticks: "#4a566a",
    highlight: "#b36b00",
    accent: "#1f74e0",
  },
};

export function useViewerColors(): ViewerColors {
  return VIEWER_COLORS[useViewerTheme()];
}
