import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { clampPan, formatFps, nextPreviewRetryMs, nextZoom } from "../camera";
import { sawPicture, usePicture } from "../cameraPicture";
import Icon from "./Icon";

export type CameraMode = "live" | "preview";
export type CameraPriority = "active" | "idle";
export type CameraStreamState = "connecting" | "live" | "error";

export interface CameraViewProps {
  printerId: string;
  /** "live" streams full-rate video; "preview" requests adaptive low-fps snapshots. */
  mode?: CameraMode;
  /** Preview scheduling priority ("active" for printing/attention, "idle" otherwise). */
  priority?: CameraPriority;
  /** Pause the connection (e.g. while scrolled off-screen or covered by the live modal). */
  paused?: boolean;
  /** Show live viewer controls (zoom, snapshot, enlarge, fullscreen). */
  controls?: boolean;
  /** Drawn over the picture, under the controls. */
  children?: ReactNode;
  /** Off while something lined up with the picture is over it. */
  zoomable?: boolean;
  /** Its own full screen button; off inside a player that has one. */
  ownFullscreen?: boolean;
  /** Whether the parent container is currently enlarged (theater / wide). */
  expanded?: boolean;
  /** Toggle parent enlarged size. */
  onToggleExpand?: () => void;
  /** Optional pop-out action (e.g. open inline Print page camera in a large modal). */
  onPopOut?: () => void;
  /** Printer name, used for snapshot filenames and accessible labels. */
  title?: string;
  /** Increment to force a reconnect after an error. */
  retryNonce?: number;
  /** Called when the server updates the adaptive preview frame rate. */
  onRate?: (fps: number) => void;
  /** Called when connection state changes. */
  onStateChange?: (state: CameraStreamState, message?: string) => void;
}

/** Live view or adaptive low-fps preview of a printer's camera
 * (`GET /api/printers/{id}/camera`, WebSocket). X1/H2-class printers send
 * H.264, decoded here with WebCodecs; A1/P1 and MJPEG webcams send JPEG
 * frames. Reconnects while open, pauses previews when hidden/off-screen, and
 * makes a new decoder when the browser reclaims the old one (iOS background). */
export default function CameraView({
  printerId,
  mode = "live",
  priority = "active",
  paused = false,
  controls = false,
  children,
  zoomable = true,
  ownFullscreen = true,
  expanded = false,
  onToggleExpand,
  onPopOut,
  title,
  retryNonce = 0,
  onRate,
  onStateChange,
}: CameraViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const priorityRef = useRef<CameraPriority>(priority);
  const onRateRef = useRef(onRate);
  const onStateRef = useRef(onStateChange);

  useEffect(() => {
    priorityRef.current = priority;
    onRateRef.current = onRate;
    onStateRef.current = onStateChange;
  });

  const [kind, setKind] = useState<"h264" | "jpeg" | null>(null);
  const [status, setStatus] = useState("Connecting…");
  const [hasFrame, setHasFrame] = useState(false);
  const [resolution, setResolution] = useState("");
  const [previewFps, setPreviewFps] = useState<number | null>(null);
  const [zoomed, setZoom] = useState(1);
  const zoom = zoomable ? zoomed : 1;
  const picture = usePicture(printerId);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const dragRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(null);

  const canFullscreen = typeof document !== "undefined" && !!document.fullscreenEnabled;

  // Dynamically update preview priority over the open socket without reconnecting.
  useEffect(() => {
    if (mode !== "preview") return;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "priority", priority }));
    }
  }, [mode, priority]);

  // Track native fullscreen state on our container.
  useEffect(() => {
    if (!controls) return;
    const onFs = () => {
      setFullscreen(document.fullscreenElement === containerRef.current);
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, [controls]);

  useEffect(() => {
    if (paused) return;

    let closed = false;
    let ws: WebSocket | null = null;
    let decoder: VideoDecoder | null = null;
    let flushing = false;
    let lastUrl = "";
    let retry: ReturnType<typeof setTimeout> | undefined;
    let waitingForKey = true;
    let config: VideoDecoderConfig | null = null;
    let rebuild: ReturnType<typeof setTimeout> | undefined;
    let errorAttempts = 0;
    let lastError = "";
    let reportedLive = false;

    const reportState = (next: CameraStreamState, msg?: string) => {
      onStateRef.current?.(next, msg);
    };

    const closeDecoder = () => {
      if (decoder && decoder.state !== "closed") decoder.close();
      decoder = null;
      flushing = false;
    };

    const draw = (frame: VideoFrame) => {
      const canvas = canvasRef.current;
      if (canvas) {
        if (canvas.width !== frame.displayWidth) canvas.width = frame.displayWidth;
        if (canvas.height !== frame.displayHeight) canvas.height = frame.displayHeight;
        canvas.getContext("2d")?.drawImage(frame, 0, 0);
      }
      if (frame.displayWidth > 0 && frame.displayHeight > 0) {
        setResolution(`${frame.displayWidth}×${frame.displayHeight}`);
        sawPicture(printerId, frame.displayWidth, frame.displayHeight);
      }
      frame.close();
      setHasFrame(true);
      setStatus("");
      if (!reportedLive) {
        reportedLive = true;
        errorAttempts = 0;
        reportState("live");
      }
    };

    const makeDecoder = () => {
      clearTimeout(rebuild);
      closeDecoder();
      if (closed || !config) return;
      const d = new VideoDecoder({
        output: draw,
        error: (e) => {
          if (closed || decoder !== d) return;
          decoder = null;
          flushing = false;
          const msg = `Video error: ${e.message}`;
          setStatus(msg);
          if (!document.hidden) rebuild = setTimeout(makeDecoder, 1000);
        },
      });
      d.configure(config);
      decoder = d;
      waitingForKey = true;
    };

    const disconnect = () => {
      clearTimeout(retry);
      clearTimeout(rebuild);
      if (ws) {
        ws.onclose = null;
        ws.onmessage = null;
        ws.close();
        ws = null;
      }
      wsRef.current = null;
      closeDecoder();
    };

    const connect = () => {
      if (closed) return;
      if (mode === "preview" && document.hidden) return;
      clearTimeout(retry);
      lastError = "";
      reportedLive = false;
      reportState("connecting");

      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const params =
        mode === "preview"
          ? `?mode=preview&priority=${encodeURIComponent(priorityRef.current)}`
          : "";
      const socket = new WebSocket(`${proto}//${location.host}/api/printers/${printerId}/camera${params}`);
      socket.binaryType = "arraybuffer";
      ws = socket;
      wsRef.current = socket;

      socket.onmessage = async (ev) => {
        if (closed || ws !== socket) return;
        if (typeof ev.data === "string") {
          let msg: {
            type?: string;
            kind?: "h264" | "jpeg";
            fps?: number;
            codec?: string;
            description?: string;
            width?: number;
            height?: number;
            message?: string;
          };
          try {
            msg = JSON.parse(ev.data);
          } catch {
            return;
          }
          if (msg.type === "hello" && msg.kind) {
            // Now, not on the next render: the first picture follows at once and needs its <img>.
            const next = msg.kind;
            flushSync(() => setKind(next));
            if (msg.kind === "h264" && typeof VideoDecoder === "undefined") {
              const err = "This browser can't decode the camera's video (no WebCodecs).";
              lastError = err;
              setStatus(err);
              reportState("error", err);
              socket.close();
            }
          } else if (msg.type === "rate" && typeof msg.fps === "number") {
            setPreviewFps(msg.fps);
            onRateRef.current?.(msg.fps);
          } else if (msg.type === "h264-init" && msg.codec && msg.description) {
            const description = Uint8Array.from(atob(msg.description), (c) => c.charCodeAt(0));
            const next: VideoDecoderConfig = {
              codec: msg.codec,
              description,
              codedWidth: msg.width,
              codedHeight: msg.height,
              optimizeForLatency: true,
            };
            const support = await VideoDecoder.isConfigSupported(next).catch(() => null);
            if (closed || ws !== socket) return;
            if (!support?.supported) {
              const err = `This browser can't decode ${msg.codec}.`;
              lastError = err;
              setStatus(err);
              reportState("error", err);
              return;
            }
            config = next;
            makeDecoder();
          } else if (msg.type === "error" && msg.message) {
            lastError = msg.message;
            setStatus(msg.message);
            reportState("error", msg.message);
          }
          return;
        }

        const bytes = new Uint8Array(ev.data as ArrayBuffer);
        if (bytes[0] === 0xff && bytes[1] === 0xd8) {
          const url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
          const img = imgRef.current;
          if (img) {
            const prev = lastUrl;
            lastUrl = url;
            img.onload = () => {
              if (prev) URL.revokeObjectURL(prev);
              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                setResolution(`${img.naturalWidth}×${img.naturalHeight}`);
                sawPicture(printerId, img.naturalWidth, img.naturalHeight);
              }
            };
            img.src = url;
          } else {
            URL.revokeObjectURL(url);
          }
          setHasFrame(true);
          setStatus("");
          if (!reportedLive) {
            reportedLive = true;
            errorAttempts = 0;
            reportState("live");
          }
          return;
        }

        if (!decoder || decoder.state !== "configured") return;
        const key = bytes[0] === 1;
        if (mode === "preview") {
          if (!key || flushing) return;
          const timestamp = Number(new DataView(bytes.buffer, 1, 8).getBigInt64(0, true));
          const d = decoder;
          flushing = true;
          try {
            d.decode(new EncodedVideoChunk({ type: "key", timestamp, data: bytes.subarray(9) }));
            d.flush()
              .catch(() => {})
              .finally(() => {
                if (decoder === d) flushing = false;
              });
          } catch {
            flushing = false;
          }
          return;
        }

        if (waitingForKey && !key) return;
        waitingForKey = false;
        const timestamp = Number(new DataView(bytes.buffer, 1, 8).getBigInt64(0, true));
        decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp, data: bytes.subarray(9) }));
        setStatus("");
      };

      socket.onclose = () => {
        if (closed || ws !== socket) return;
        ws = null;
        wsRef.current = null;
        if (mode === "preview") {
          if (document.hidden) return;
          const delay = nextPreviewRetryMs(errorAttempts, lastError || undefined);
          errorAttempts += 1;
          if (delay == null) {
            if (!lastError) {
              setStatus("Camera unavailable");
              reportState("error", "Camera unavailable");
            }
            return;
          }
          if (!lastError) {
            setStatus((s) => s || "Reconnecting…");
          }
          retry = setTimeout(connect, delay);
          return;
        }
        setStatus((s) => s || "Reconnecting…");
        retry = setTimeout(connect, 3000);
      };
    };

    const onVisibility = () => {
      if (mode === "preview") {
        if (document.hidden) {
          disconnect();
        } else if (!ws && !closed) {
          errorAttempts = 0;
          connect();
        }
        return;
      }
      if (!document.hidden && !decoder && config) makeDecoder();
    };
    document.addEventListener("visibilitychange", onVisibility);

    connect();

    return () => {
      closed = true;
      document.removeEventListener("visibilitychange", onVisibility);
      disconnect();
      if (lastUrl) URL.revokeObjectURL(lastUrl);
    };
  }, [printerId, mode, paused, retryNonce]);

  const applyZoom = (next: number) => {
    setZoom(next);
    if (next <= 1) {
      setPan({ x: 0, y: 0 });
    } else if (stageRef.current) {
      const rect = stageRef.current.getBoundingClientRect();
      setPan((p) => clampPan(p, next, rect.width, rect.height));
    }
  };

  const handleToggleFullscreen = () => {
    const el = containerRef.current;
    if (!el || !canFullscreen) return;
    if (document.fullscreenElement === el) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void el.requestFullscreen().catch(() => {});
    }
  };

  const handleSnapshot = () => {
    const slug = (title || printerId)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const filename = `${slug || "camera"}-${stamp}.png`;

    const downloadBlob = (blob: Blob | null) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    if (kind === "jpeg" && imgRef.current && imgRef.current.naturalWidth > 0) {
      const img = imgRef.current;
      const off = document.createElement("canvas");
      off.width = img.naturalWidth;
      off.height = img.naturalHeight;
      off.getContext("2d")?.drawImage(img, 0, 0);
      off.toBlob(downloadBlob, "image/png");
    } else if (canvasRef.current && hasFrame) {
      canvasRef.current.toBlob(downloadBlob, "image/png");
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!controls || zoom <= 1 || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startX: e.clientX, startY: e.clientY, originX: pan.x, originY: pan.y };
    setDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const next = {
      x: dragRef.current.originX + (e.clientX - dragRef.current.startX),
      y: dragRef.current.originY + (e.clientY - dragRef.current.startY),
    };
    setPan(clampPan(next, zoom, rect.width, rect.height));
  };

  const handlePointerEnd = () => {
    dragRef.current = null;
    setDragging(false);
  };

  const mediaStyle =
    controls && zoom > 1
      ? { transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})` }
      : undefined;

  return (
    <div
      ref={containerRef}
      className={`camera-view${mode === "preview" ? " camera-view-preview" : ""}${fullscreen ? " camera-view-fullscreen" : ""}${controls && zoom > 1 ? " camera-view-zoomed" : ""}${dragging ? " camera-view-dragging" : ""}`}
      style={{ "--picture": picture } as CSSProperties}
    >
      <div
        ref={stageRef}
        className="camera-stage"
        onDoubleClick={controls && zoomable ? () => applyZoom(zoom > 1 ? 1 : 2) : undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
      >
        <div className="camera-media" style={mediaStyle}>
          {kind === "jpeg" ? (
            <img ref={imgRef} alt={title ? `${title} camera` : "Camera"} draggable={false} />
          ) : (
            <canvas ref={canvasRef} width={1280} height={720} />
          )}
        </div>
      </div>

      {children}

      {(!hasFrame || mode === "preview") && status && (
        <div className={`camera-status${status.endsWith("…") ? " camera-status-loading" : ""}`}>
          {status}
        </div>
      )}

      {controls && (
        <>
          <div className="camera-hud camera-hud-top">
            <span className="camera-pill camera-pill-live">
              <span className={`camera-live-dot${hasFrame && !status ? " active" : ""}`} />
              {hasFrame && !status ? "Live" : status || "Connecting…"}
              {resolution && hasFrame && !status && <span className="camera-pill-meta">{resolution}</span>}
              {zoom > 1 && <span className="camera-pill-meta">{zoom}×</span>}
            </span>
          </div>
          <div className="camera-hud camera-hud-bottom" onClick={(e) => e.stopPropagation()}>
            <div className="camera-toolbar" role="toolbar" aria-label="Video controls">
              {zoomable && (
                <button
                  type="button"
                  className={`camera-ctrl-btn${zoom > 1 ? " active" : ""}`}
                  onClick={() => applyZoom(nextZoom(zoom))}
                  aria-label={`Zoom (${zoom}×)`}
                >
                  <Icon name={zoom >= 3 ? "zoomOut" : "zoomIn"} size={15} />
                  <span className="camera-ctrl-label">{zoom}×</span>
                </button>
              )}
              {hasFrame && (
                <button
                  type="button"
                  className="camera-ctrl-btn"
                  onClick={handleSnapshot}
                  aria-label="Save snapshot"
                >
                  <Icon name="camera" size={15} />
                </button>
              )}
              {onToggleExpand && !fullscreen && (
                <button
                  type="button"
                  className={`camera-ctrl-btn camera-ctrl-size${expanded ? " active" : ""}`}
                  onClick={onToggleExpand}
                  aria-label={expanded ? "Standard size" : "Make video larger"}
                  aria-pressed={expanded}
                >
                  <Icon name={expanded ? "shrink" : "expand"} size={15} />
                  <span className="camera-ctrl-label">{expanded ? "Smaller" : "Larger"}</span>
                </button>
              )}
              {onPopOut && !fullscreen && (
                <button
                  type="button"
                  className="camera-ctrl-btn"
                  onClick={onPopOut}
                  aria-label="Open larger view"
                >
                  <Icon name="external" size={15} />
                </button>
              )}
              {canFullscreen && ownFullscreen && (
                <button
                  type="button"
                  className={`camera-ctrl-btn${fullscreen ? " active" : ""}`}
                  onClick={handleToggleFullscreen}
                  aria-label={fullscreen ? "Exit full screen" : "Full screen"}
                  aria-pressed={fullscreen}
                >
                  <Icon name={fullscreen ? "minimize" : "maximize"} size={15} />
                </button>
              )}
            </div>
          </div>
        </>
      )}

      {mode === "preview" && hasFrame && !status && previewFps != null && (
        <span className="camera-preview-rate">
          <span className="camera-live-dot active" />
          {formatFps(previewFps)}
        </span>
      )}
    </div>
  );
}
