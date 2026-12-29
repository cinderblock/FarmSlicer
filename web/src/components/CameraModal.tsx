import { useEffect, useState, type CSSProperties } from "react";
import { Link } from "react-router";
import { CAMERA_MODAL_LARGE_KEY, readBoolPref, writeBoolPref } from "../camera";
import { usePicture } from "../cameraPicture";
import { AT_REST, isComparing, noModel } from "../compare";
import { printPath, type WatchView } from "../links";
import { printerCamera } from "../printerCameras";
import { describeState, formatMinutes, isBusy, type PrinterStatus, type PrintRecord } from "../printers";
import CameraView from "./CameraView";
import Icon from "./Icon";
import PlayerCompare from "./PlayerCompare";
import GcodePreview from "./preview/GcodePreview";
import { usePrintLayers } from "./preview/usePrintLayers";
import WatchSwitch from "./WatchSwitch";

export default function CameraModal({
  printerId,
  printerName,
  status,
  print,
  machineProfile,
  initialLarge,
  onClose,
}: {
  printerId: string;
  printerName: string;
  status?: PrinterStatus;
  /** The print it's on: its layers can be shown too, and its page opened. */
  print?: PrintRecord;
  machineProfile?: string | null;
  initialLarge?: boolean;
  onClose: () => void;
}) {
  const [preferLarge, setLarge] = useState(() => initialLarge ?? readBoolPref(CAMERA_MODAL_LARGE_KEY, false));
  // Always opens on the video: the layers' file can be large.
  const [chosen, setChosen] = useState<WatchView>("video");
  const watchable = print?.job_id && print.name ? print : null;
  const busy = isBusy(status);
  const [swipe, setSwipe] = useState(AT_REST);
  // Nothing printing, nothing to compare: the next print starts with just the video.
  if (!busy && swipe !== AT_REST) setSwipe(AT_REST);
  const layers = usePrintLayers(watchable, machineProfile, status, chosen !== "video" || swipe.split < 1);
  const lens = printerCamera(machineProfile);
  const picked: WatchView = layers ? chosen : "video";
  // While the video is compared with the model, the layers step aside.
  const view: WatchView = picked === "both" && lens && isComparing(swipe) ? "video" : picked;
  // The layers need the room; back on the video it's the viewer's own size.
  const large = preferLarge || picked !== "video";
  const picture = usePicture(printerId);

  const choose = (next: WatchView) => {
    setChosen(next);
    if (next !== "video") setSwipe(AT_REST);
  };

  const toggleLarge = () => {
    setLarge((prev) => {
      const next = !prev;
      writeBoolPref(CAMERA_MODAL_LARGE_KEY, next);
      return next;
    });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.fullscreenElement) return;
        e.preventDefault();
        onClose();
      } else if (
        picked === "video" &&
        (e.key === "l" || e.key === "L") &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
      ) {
        e.preventDefault();
        setLarge((prev) => {
          const next = !prev;
          writeBoolPref(CAMERA_MODAL_LARGE_KEY, next);
          return next;
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, picked]);

  const { label, tone } = describeState(status);
  const nozzle = status?.nozzles[0];

  return (
    <div
      className={`modal-backdrop${large ? " modal-backdrop-theater" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={`${printerName} camera`}
      onClick={onClose}
    >
      <div
        className={`modal camera-modal${large ? " camera-modal-large" : ""}${view === "video" ? " camera-modal-video" : ""}`}
        style={{ "--picture": picture } as CSSProperties}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header camera-modal-header">
          <div className="camera-modal-title">
            <h3>{printerName}</h3>
            {status && (
              <span className={`printer-state tone-${tone}`}>
                <span className={`status-dot status-${tone}`} />
                {label}
              </span>
            )}
            {status?.online && (
              <span className="camera-modal-telemetry">
                {busy && status.percent != null && <strong>{status.percent}%</strong>}
                {busy && status.remaining_minutes != null && (
                  <span>{formatMinutes(status.remaining_minutes)} left</span>
                )}
                {nozzle && (
                  <span>
                    <Icon name="thermometer" size={13} /> {Math.round(nozzle.current)}°C
                  </span>
                )}
                {status.bed && (
                  <span>
                    <Icon name="bed" size={13} /> {Math.round(status.bed.current)}°C
                  </span>
                )}
              </span>
            )}
          </div>
          {layers && <WatchSwitch value={view} onChange={choose} />}
          <div className="camera-modal-actions">
            {watchable && (
              <Link className="btn-sm" to={printPath(watchable.id, view === "layers" ? "layers" : "both")}>
                Open print
              </Link>
            )}
            <button
              type="button"
              className="btn-sm btn-ghost btn-icon camera-modal-close"
              onClick={onClose}
              aria-label="Close"
            >
              <Icon name="x" />
            </button>
          </div>
        </div>
        <div className={`camera-modal-views${view === "both" ? " camera-modal-both" : ""}`}>
          {view !== "layers" && (
            <CameraView
              printerId={printerId}
              mode="live"
              controls
              expanded={large}
              onToggleExpand={picked === "video" ? toggleLarge : undefined}
              title={printerName}
              zoomable={!lens || !layers || swipe.split === 1}
            >
              {lens && busy && (
                <PlayerCompare view={lens} what={layers} missing={noModel(print)} swipe={swipe} onSwipe={setSwipe} />
              )}
            </CameraView>
          )}
          {layers && view !== "video" && (
            <GcodePreview
              key="layers"
              source={layers.source}
              cacheKey={layers.cacheKey}
              bed={layers.bed}
              filamentColors={layers.filamentColors}
              live={layers.live}
              printerCamera={layers.view}
              folded
            />
          )}
        </div>
      </div>
    </div>
  );
}
