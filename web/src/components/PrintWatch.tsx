// A print's video and its layers on its page: either one, or both side by
// side (one above the other on a narrow screen). The model is never drawn
// twice: once the divider over the video is let go, the layers step aside, and
// they return when it goes back to the edge.

import { useState, type CSSProperties } from "react";
import { useSearchParams } from "react-router";
import { usePicture } from "../cameraPicture";
import { AT_REST, isComparing } from "../compare";
import { watchView, type WatchView } from "../links";
import type { PrinterCamera } from "../printerCameras";
import { ACTIVE_PRINT, type PrintRecord } from "../printers";
import Icon from "./Icon";
import PrintPlayer from "./PrintPlayer";
import GcodePreview from "./preview/GcodePreview";
import type { PrintLayers } from "./preview/usePrintLayers";
import WatchSwitch from "./WatchSwitch";

const VIEW_KEY = "farmslicer.print.view";

function rememberedView(): WatchView | null {
  try {
    return watchView(localStorage.getItem(VIEW_KEY));
  } catch {
    return null;
  }
}

export default function PrintWatch({
  print,
  camera,
  recordings,
  layers,
  lens,
}: {
  print: PrintRecord;
  /** There's a live view: the printer has a camera and is on this print. */
  camera: boolean;
  /** The printer keeps videos of its prints. */
  recordings: boolean;
  /** null: no G-code to show. */
  layers: PrintLayers | null;
  /** The printer's own camera, where its place is known. */
  lens: PrinterCamera | null;
}) {
  const [params, setParams] = useSearchParams();
  // What the link says, else the last choice; a print that's over opens on
  // its layers, so looking through old prints doesn't ask printers for videos.
  const [view, setView] = useState<WatchView>(
    () => watchView(params.get("view")) ?? (ACTIVE_PRINT.includes(print.status) ? rememberedView() : null) ?? "layers",
  );
  const [swipe, setSwipe] = useState(AT_REST);
  const comparing = !!layers && !!lens && isComparing(swipe);
  const picture = usePicture(print.printer_id);
  // Still there to watch when the print ends, even without a recording.
  const [hasVideo, setHasVideo] = useState(false);
  if (!hasVideo && (camera || recordings)) setHasVideo(true);
  /** Without layers: the video, once asked for. */
  const [videoOnly, setVideoOnly] = useState(false);

  const showing: WatchView = !hasVideo ? "layers" : view === "both" && comparing ? "video" : view;
  const showVideo = hasVideo && (layers ? showing !== "layers" : videoOnly);
  const showLayers = !!layers && showing !== "video";
  // Kept once opened, so it comes back as it was left.
  const [layersOpened, setLayersOpened] = useState(false);
  if (showLayers && !layersOpened) setLayersOpened(true);

  const choose = (next: WatchView) => {
    setView(next);
    if (next !== "video") setSwipe(AT_REST);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Private window or blocked storage: the choice lasts this page.
    }
    // The link's view was for opening the page.
    if (params.has("view")) {
      setParams(
        (prev) => {
          const rest = new URLSearchParams(prev);
          rest.delete("view");
          return rest;
        },
        { replace: true },
      );
    }
  };

  return (
    <div className="print-watch" style={{ "--picture": picture } as CSSProperties}>
      {hasVideo &&
        (layers ? (
          <WatchSwitch value={showing} onChange={choose} />
        ) : (
          <button className="btn-sm" onClick={() => setVideoOnly((v) => !v)} aria-expanded={videoOnly}>
            <Icon name="play" /> Video
          </button>
        ))}
      <div className={`print-watch-views${showVideo && showLayers ? " print-watch-both" : ""}`}>
        {showVideo && (
          <PrintPlayer
            print={print}
            camera={camera}
            recordings={recordings}
            file={layers}
            lens={lens}
            swipe={swipe}
            onSwipe={setSwipe}
            beside={showLayers}
          />
        )}
        {layers && layersOpened && (
          <div className="job-preview" hidden={!showLayers}>
            <GcodePreview
              source={layers.source}
              cacheKey={layers.cacheKey}
              bed={layers.bed}
              filamentColors={layers.filamentColors}
              live={layers.live}
              printerCamera={layers.view}
              folded={showVideo}
            />
          </div>
        )}
      </div>
      {!layers && <p className="hint">{print.name ? "This print has no G-code to show." : "You can't see this print's G-code."}</p>}
    </div>
  );
}
