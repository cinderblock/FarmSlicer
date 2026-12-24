import { useThree } from "@react-three/fiber";
import { useEffect } from "react";
import { useViewerTheme } from "../../theme";
import type { Toolpaths } from "./scene";

/** Inside a canvas: draw `toolpaths` for the 3D views' theme, and again when it changes. */
export function useToolpathTheme(toolpaths: Toolpaths | null): void {
  const theme = useViewerTheme();
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    toolpaths?.setTheme(theme);
    invalidate();
  }, [toolpaths, theme, invalidate]);
}
