// G-code preview, like the desktop slicers' Preview tab: the toolpaths in
// 3D on the printer's bed, a layer range slider, a move scrubber for the top
// layer, colours by feature / filament / speed / layer time with a legend
// that hides feature types, travel and retraction toggles, and a summary.
//
//   <GcodePreview source={{ url: `/api/jobs/${id}/gcode?plate=1` }} />
//   <GcodePreview source={{ data: slicedBytes }} bed={bed} />  // in memory
//
// The file is downloaded and parsed in a worker (load.ts, parser.ts); the
// scene objects are in scene.ts. Coordinates: the scene is the slicer's,
// Z up, origin at the bed centre, like the Slice page's viewer; the
// toolpaths (absolute G-code coordinates) are shifted by the bed centre.

import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import Bed from "../viewer/Bed";
import { DEFAULT_BED, sceneBed, type Bed as BedShape, type SceneBed } from "../viewer/part";
import { axes, type PrinterCamera } from "../../printerCameras";
import Icon from "../Icon";
import FalseColorsToggle from "./FalseColorsToggle";
import { HandoverContext } from "./handover";
import LayerSlider from "./LayerSlider";
import type { GcodeSource } from "./load";
import { useFalseColors } from "./useFalseColors";
import { useGcode, type GcodeLoad } from "./useGcode";
import { useLivePosition } from "./useLivePosition";
import { useToolpathTheme } from "./useToolpathTheme";
import { BEAD_BUDGET, Toolpaths, type RenderMode, type ViewRange } from "./scene";
import { COLOR_MODES, RANGE_COLORS, gradientRange, realColors, toolColors, type ColorMode, type FilamentColors } from "./colors";
import { featureColors, featureOrder } from "./features";
import { formatMegabytes as mb, formatSeconds } from "./format";
import type { PrintProgress } from "./live";
import { GAP, type CameraPose, type GcodeInfo, type ParsedGcode } from "./types";
import { CheckField, Chips } from "../Choice";
import { SliderField } from "../Fields";
import { InfoTip } from "../Tip";

export type { GcodeSource } from "./load";
export type { GcodeInfo } from "./types";
export type { GcodeLoad } from "./useGcode";
export type { PrintProgress } from "./live";

export interface GcodePreviewProps {
  /**
   * The G-code: a URL (`/api/jobs/{id}/gcode?plate=N`), or text / bytes /
   * a Blob the page already holds (a browser slice). A different URL or
   * data object loads again; the same one doesn't.
   */
  source: GcodeSource;
  /**
   * Names the file: kept parsed in memory under it (load.ts), and a new
   * `source` under the same key (the bytes kept after a download) doesn't
   * load again.
   */
  cacheKey?: string;
  /** A URL's bytes, once read (for the page to keep). */
  onBytes?: (bytes: Blob) => void;
  /** The printer's bed, when the G-code's header doesn't carry `printable_area`. */
  bed?: BedShape | null;
  /** The filaments' real colours by slot, null where not known (drawn in a false colour); without it, the header's. */
  filamentColors?: FilamentColors;
  /** Called once the file is read, with what the summary shows. */
  onLoaded?: (info: GcodeInfo) => void;
  /** Show the frame rate (renders continuously while shown). */
  showStats?: boolean;
  className?: string;
  /** The top layer to open at (0-based; clamped), instead of the whole print. */
  initialLayer?: number | null;
  /** Called when the top layer changes (0-based), e.g. to keep it in the URL. */
  onLayer?: (layer: number) => void;
  /**
   * A print of this file in progress: the view follows it (what's printed so
   * far, up to the move) until the viewer moves the layers themselves.
   */
  live?: PrintProgress | null;
  /** The printer's own camera: offers the view from there. */
  printerCamera?: PrinterCamera | null;
  /** Little room (next to a video): the side panel opens over the view, from
   *  a Legend button, and the view fills the box it's in. */
  folded?: boolean;
}

export default function GcodePreview({
  source,
  cacheKey,
  onBytes,
  bed,
  filamentColors,
  onLoaded,
  showStats,
  className,
  initialLayer,
  onLayer,
  live,
  printerCamera,
  folded,
}: GcodePreviewProps) {
  // Taking over from the live view (SliceView): start at its camera, and
  // say when drawn.
  const handover = useContext(HandoverContext);
  const initialCamera = handover?.initialCamera ?? null;
  const onReady = handover?.onReady;
  const load = useGcode(source, { cacheKey, onBytes });
  const parsed = load.status === "ready" ? load.parsed : null;
  useEffect(() => {
    if (parsed) onLoaded?.(parsed.info);
  }, [parsed, onLoaded]);
  // A file that can't be shown: nothing more to wait for.
  const failed = load.status === "error";
  useEffect(() => {
    if (failed) onReady?.();
  }, [failed, onReady]);

  if (load.status === "ready") {
    return (
      <PreviewView
        key={load.id}
        parsed={load.parsed}
        parseMs={load.ms}
        bed={bed}
        filamentColors={filamentColors}
        showStats={showStats}
        className={className}
        initialLayer={initialLayer}
        onLayer={onLayer}
        live={live}
        printerCamera={printerCamera}
        folded={folded}
        initialCamera={initialCamera}
        onReady={onReady}
      />
    );
  }
  return <GcodeLoading load={load} className={folded ? `gp-folded ${className ?? ""}` : className} />;
}

/** What shows while a file loads, or why it can't. */
export function GcodeLoading({ load, className }: { load: GcodeLoad; className?: string }) {
  return (
    <div className={`gcode-preview ${className ?? ""}`}>
      <div className="gp-viewport gp-status">
        {load.status === "loading" ? (
          <div className="gp-loading">
            <p>Reading the G-code…</p>
            <div className="progress-bar">
              <div
                className="progress-fill"
                style={{
                  width: load.progress?.total ? `${Math.min(100, (load.progress.done / load.progress.total) * 100)}%` : "0%",
                }}
              />
            </div>
            <p className="hint">
              {load.progress
                ? load.progress.total
                  ? `${mb(load.progress.done)} of ${mb(load.progress.total)}`
                  : mb(load.progress.done)
                : "Starting…"}
            </p>
          </div>
        ) : load.status === "error" ? (
          <p className="login-error">Can't show the G-code: {load.message}</p>
        ) : null}
      </div>
    </div>
  );
}

// ---- the loaded preview ---------------------------------------------------------

interface ViewProps {
  parsed: ParsedGcode;
  parseMs: number;
  bed?: BedShape | null;
  filamentColors?: FilamentColors;
  showStats?: boolean;
  className?: string;
  initialLayer?: number | null;
  onLayer?: (layer: number) => void;
  live?: PrintProgress | null;
  printerCamera?: PrinterCamera | null;
  folded?: boolean;
  initialCamera?: RefObject<CameraPose | null> | null;
  onReady?: () => void;
}

function PreviewView({ parsed, parseMs, bed, filamentColors, showStats, className, initialLayer, onLayer, live, printerCamera, folded, initialCamera, onReady }: ViewProps) {
  const { info, layers, extrusions } = parsed;
  const last = Math.max(0, layers.count - 1);
  const [ownRange, setRange] = useState(() => ({
    bottom: 0,
    top: initialLayer == null || !Number.isFinite(initialLayer) ? last : Math.max(0, Math.min(last, Math.round(initialLayer))),
  }));
  /** Scrubbed position in the top layer (segment index, exclusive); null = all of it. */
  const [ownUpTo, setUpTo] = useState<number | null>(null);
  const [colorMode, setColorMode] = useState<ColorMode>("feature");
  const [hidden, setHidden] = useState<ReadonlySet<number>>(() => new Set());
  const [travel, setTravel] = useState(false);
  const [retractions, setRetractions] = useState(false);
  const [dim, setDim] = useState(true);
  // What's still to print, faintly: this viewer's choice, else on while following a print.
  const [ghostChoice, setGhostChoice] = useState<boolean | null>(readGhostChoice);
  const ghost = ghostChoice ?? !!live;
  const chooseGhost = (v: boolean) => {
    setGhostChoice(v);
    try {
      localStorage.setItem(GHOST_KEY, v ? "1" : "0");
    } catch {
      // Private window or blocked storage: the choice lasts this page.
    }
  };
  const [forceLines, setForceLines] = useState(false);
  /** Seen from the printer's camera, until the viewer turns the view. */
  const [fromCamera, setFromCamera] = useState(false);
  /** Folded: the side panel is open over the view. */
  const [panel, setPanel] = useState(false);

  // While following a print, the layers and the move shown are the print's;
  // moving either hands them back to the viewer, from where the print was.
  const [following, setFollowing] = useState(true);
  const livePos = useLivePosition(parsed, live, following);
  const followingNow = following && !!livePos;
  const range = followingNow ? { bottom: Math.min(ownRange.bottom, livePos.layer), top: livePos.layer } : ownRange;
  const upTo = followingNow ? livePos.upTo : ownUpTo;
  const nozzle = followingNow ? livePos.nozzle : null;

  // Tell the page about the top layer (not on the first render: that's where it opened).
  const reported = useRef(range.top);
  useEffect(() => {
    if (reported.current === range.top) return;
    reported.current = range.top;
    onLayer?.(range.top);
  }, [range.top, onLayer]);

  const toolpaths = useMemo(() => new Toolpaths(parsed), [parsed]);
  useEffect(() => () => toolpaths.dispose(), [toolpaths]);
  const mode: RenderMode = forceLines ? "lines" : toolpaths.auto;
  const tooBig = toolpaths.auto === "lines";

  const shape = useMemo(() => sceneBed(info.bed ?? bed ?? DEFAULT_BED), [info.bed, bed]);
  const [falseColors, setFalseColors] = useFalseColors();
  // By value: the same colours in a new array don't colour millions of moves again.
  const toolKey = toolColors(parsed, filamentColors, falseColors && colorMode === "tool").join();
  const tools = useMemo(() => toolKey.split(","), [toolKey]);

  const topStart = layers.extrusionStart[range.top] ?? 0;
  const topEnd = layers.extrusionStart[range.top + 1] ?? 0;
  const scrub = upTo === null ? topEnd : Math.max(topStart, Math.min(upTo, topEnd));
  const { bottom, top } = range;
  const view: ViewRange = useMemo(
    () => ({ bottom, top, upTo: scrub, nozzle, hidden, travel, retractions, dim, ghost }),
    [bottom, top, scrub, nozzle, hidden, travel, retractions, dim, ghost],
  );
  // Applied in the commit, here rather than in the canvas's own React tree:
  // a layer drag renders synchronously (LayerSlider) and the canvas draws it
  // in that frame (Toolpaths.drawnBy), not a few frames behind the pointer.
  useLayoutEffect(() => toolpaths.setView(view), [toolpaths, view]);

  const setLayers = (b0: number, t0: number) => {
    const b = Math.max(0, Math.min(last, b0));
    const t = Math.max(b, Math.min(last, t0));
    if (b === range.bottom && t === range.top) return;
    setFollowing(false);
    setRange({ bottom: b, top: t });
    setUpTo(t !== range.top ? null : upTo);
  };
  const setScrub = (v: number) => {
    setFollowing(false);
    setRange(range);
    setUpTo(v >= topEnd ? null : Math.max(topStart, v));
  };

  const key = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 10 : 1;
    if (e.key === "ArrowUp") setLayers(range.bottom, range.top + step);
    else if (e.key === "ArrowDown") setLayers(range.bottom, range.top - step);
    else if (e.key === "ArrowRight") setScrub(scrub + step);
    else if (e.key === "ArrowLeft") setScrub(scrub - step);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const at = scrub > topStart ? toolpaths.segmentAt(scrub - 1, topStart) : null;
  const zLabel = (l: number) => `${layers.z[l]?.toFixed(2) ?? "?"} mm`;

  return (
    <div className={`gcode-preview ${folded ? "gp-folded " : ""}${className ?? ""}`}>
      <div className="gp-viewport" tabIndex={0} onKeyDown={key} aria-label="G-code preview: arrow keys change the layer and the move">
        <Canvas frameloop="demand" camera={{ position: [0, -330, 260], up: [0, 0, 1], fov: FOV, near: 0.5, far: 5000 }} dpr={[1, 2]}>
          <PreviewScene
            toolpaths={toolpaths}
            parsed={parsed}
            bed={shape}
            colorMode={colorMode}
            tools={tools}
            mode={mode}
            initialCamera={initialCamera}
            onReady={onReady}
            from={fromCamera && printerCamera ? printerCamera : null}
            topZ={layers.z[range.top] ?? 0}
            onTurned={() => setFromCamera(false)}
          />
          {showStats && <Stats />}
        </Canvas>

        {livePos && (
          <div className="gp-live">
            {followingNow ? (
              <InfoTip
                className={`gp-live-badge${live?.ended || live?.paused || livePos.source === "done" ? " gp-live-still" : ""}`}
                text={liveTitle(livePos.source, live)}
              >
                <span className="gp-live-dot" aria-hidden />{" "}
                {livePos.source === "done" ? "Printed" : live?.ended ? "About where it stopped" : live?.paused ? "Paused here" : "Live"}
              </InfoTip>
            ) : (
              <button className="btn-sm btn-accent" onClick={() => setFollowing(true)}>
                Follow the printer
              </button>
            )}
            {livePos.layerMismatch && live?.totalLayers && (
              <InfoTip className="hint" text="The layer shown is the printer's layer number in this file.">
                Printer counts {live.totalLayers} layers, the file {layers.count}
              </InfoTip>
            )}
          </div>
        )}
        <div className="gp-top">
          <div className="gp-readout">
            <strong>
              Layer {range.top + 1} / {layers.count}
            </strong>
            <span>Z {zLabel(range.top)}</span>
            {!folded && <span>{layers.height[range.top]?.toFixed(2)} mm thick</span>}
            {!folded && <span>{formatSeconds(layers.time[range.top])}</span>}
            {range.bottom > 0 && <span className="hint">from layer {range.bottom + 1}</span>}
          </div>
          {folded && (
            <button className="btn-sm" aria-expanded={panel} onClick={() => setPanel((v) => !v)}>
              <Icon name="layers" /> Legend
            </button>
          )}
          {printerCamera && (
            <button className="btn-sm gp-from-camera" aria-pressed={fromCamera} onClick={() => setFromCamera((v) => !v)}>
              <Icon name="camera" /> Camera angle
            </button>
          )}
          {mode === "lines" && (
            <div className="gp-notice">
              {tooBig
                ? `Drawn as lines: ${(extrusions.count / 1e6).toFixed(1)} million moves is more than the 3D view's budget (${BEAD_BUDGET / 1e6} million).`
                : "Drawn as lines."}
            </div>
          )}
        </div>
        {showStats && <div className="gp-stats" id="gp-stats" />}

        {layers.count > 0 && (
          <LayerSlider count={layers.count} bottom={range.bottom} top={range.top} onChange={setLayers} label={zLabel} />
        )}
        {topEnd > topStart && (
          // The view's own arrow keys here too (up and down change the layer),
          // before the slider takes all four.
          <div className="gp-scrub" onKeyDownCapture={key}>
            <SliderField
              label="Moves within the top layer"
              min={0}
              max={topEnd - topStart}
              value={scrub - topStart}
              // Drawn in the pointer's frame, as LayerSlider does.
              onChange={(v) => flushSync(() => setScrub(topStart + v))}
            />
            <span className="gp-scrub-label">
              {scrub - topStart} / {topEnd - topStart}
              {at && (
                <>
                  {" · "}
                  {info.features[at.feature]} · {Math.round(at.speed)} mm/s · {at.width.toFixed(2)} × {at.height.toFixed(2)} mm
                  {info.toolCount > 1 && ` · T${at.tool}`}
                </>
              )}
            </span>
          </div>
        )}
      </div>

      <aside className="gp-side" hidden={folded && !panel}>
        <Legend
          parsed={parsed}
          colorMode={colorMode}
          onColorMode={setColorMode}
          hidden={hidden}
          onHidden={setHidden}
          tools={tools}
          known={realColors(parsed, filamentColors)}
          falseColors={falseColors}
          onFalseColors={setFalseColors}
          travel={travel}
          onTravel={setTravel}
        />
        <section className="gp-options">
          <CheckField selected={travel} onChange={setTravel}>
            Travel moves
          </CheckField>
          <CheckField selected={retractions} onChange={setRetractions}>
            Retractions
          </CheckField>
          <CheckField selected={dim} onChange={setDim}>
            Dim layers below the top one
          </CheckField>
          <CheckField selected={ghost} onChange={chooseGhost}>
            {live ? "Show what's still to print" : "Show the layers above, faintly"}
          </CheckField>
          <CheckField selected={mode === "lines"} disabled={tooBig} onChange={setForceLines}>
            Lines instead of 3D {tooBig ? "(too big for 3D)" : "(faster)"}
          </CheckField>
        </section>
        <Summary parsed={parsed} tools={tools} parseMs={parseMs} />
      </aside>
    </div>
  );
}

// ---- inside the canvas ------------------------------------------------------------

function HeadLight() {
  const light = useRef<THREE.DirectionalLight>(null);
  const { camera } = useThree();
  useFrame(() => light.current?.position.copy(camera.position));
  return <directionalLight ref={light} intensity={1.6} />;
}

interface SceneProps {
  toolpaths: Toolpaths;
  parsed: ParsedGcode;
  bed: SceneBed;
  colorMode: ColorMode;
  tools: string[];
  mode: RenderMode;
  initialCamera?: RefObject<CameraPose | null> | null;
  onReady?: () => void;
  /** Look from the printer's camera; null: the usual view. */
  from: PrinterCamera | null;
  /** The top layer shown: at the nozzle, for that camera. */
  topZ: number;
  /** The viewer turned or moved the view themselves. */
  onTurned: () => void;
}

const FOV = 45;

function PreviewScene({ toolpaths, parsed, bed, colorMode, tools, mode, initialCamera, onReady, from, topZ, onTurned }: SceneProps) {
  const invalidate = useThree((s) => s.invalidate);
  const get = useThree((s) => s.get);
  const controls = useThree((s) => s.controls);
  const settle = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(settle.current), []);

  useEffect(() => {
    toolpaths.setMode(mode);
    toolpaths.recolor(colorMode, tools);
    invalidate();
  }, [toolpaths, mode, colorMode, tools, invalidate]);
  useToolpathTheme(toolpaths);
  useEffect(() => toolpaths.drawnBy(invalidate), [toolpaths, invalidate]);

  // The first frame drawn: tell whoever waits for it (after the browser
  // paints it).
  const readyTo = useRef(onReady);
  useEffect(() => {
    readyTo.current = onReady;
  }, [onReady]);
  const drawn = useRef(false);
  useFrame(() => {
    if (drawn.current) return;
    drawn.current = true;
    requestAnimationFrame(() => readyTo.current?.());
  });

  // From the printer's camera: it stays put and the bed drops, so in the
  // print's coordinates it rises with the layer shown. (The lens's bending
  // is left out here; the player's comparison has it.)
  useEffect(() => {
    if (!from) return;
    const cam = get().camera as THREE.PerspectiveCamera;
    const orbit = controls as unknown as { target: THREE.Vector3; update(): void } | null;
    const [x, y, above] = from.position;
    const forward = new THREE.Vector3(...axes(from).forward);
    cam.position.set(x - bed.center.x, y - bed.center.y, topZ + above);
    // Turning the view from here goes around the middle of what's in sight.
    const target = cam.position.clone().addScaledVector(forward, Math.hypot(cam.position.x, cam.position.y));
    cam.fov = THREE.MathUtils.radToDeg(2 * Math.atan(from.height / 2 / from.focal));
    cam.updateProjectionMatrix();
    cam.lookAt(target);
    orbit?.target.copy(target);
    orbit?.update();
    invalidate();
  }, [from, topZ, bed, get, controls, invalidate]);

  // Frame the print (not the purge lines at the bed's edge) from the front,
  // above; or start where the caller says (the live view handing over). Again
  // when the camera's view is switched off, but not when it's turned away from.
  const turned = useRef(false);
  const looking = from !== null;
  useEffect(() => {
    if (looking) {
      turned.current = false;
      return;
    }
    if (turned.current) {
      turned.current = false;
      return;
    }
    const { camera } = get();
    const cam = camera as THREE.PerspectiveCamera;
    cam.fov = FOV;
    cam.updateProjectionMatrix();
    const orbit = controls as unknown as { target: THREE.Vector3; update(): void } | null;
    const pose = initialCamera?.current;
    if (pose) {
      cam.position.set(...pose.position);
      cam.lookAt(...pose.target);
      orbit?.target.set(...pose.target);
      orbit?.update();
      invalidate();
      return;
    }
    const b = parsed.info.modelBounds;
    const box = b
      ? new THREE.Box3(new THREE.Vector3(...b.min), new THREE.Vector3(...b.max)).translate(new THREE.Vector3(-bed.center.x, -bed.center.y, 0))
      : new THREE.Box3(new THREE.Vector3(bed.min.x, bed.min.y, 0), new THREE.Vector3(bed.max.x, bed.max.y, 10));
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    // Small prints with some of the bed around them, for scale.
    const span = Math.max(bed.max.x - bed.min.x, bed.max.y - bed.min.y);
    const radius = Math.max(sphere.radius * 1.2, span * 0.3, 20);
    const distance = radius / Math.sin(THREE.MathUtils.degToRad(cam.fov / 2));
    cam.position.copy(sphere.center).add(new THREE.Vector3(0, -0.78, 0.62).multiplyScalar(distance));
    cam.lookAt(sphere.center);
    orbit?.target.copy(sphere.center);
    orbit?.update();
    invalidate();
  }, [parsed, bed, get, controls, invalidate, initialCamera, looking]);

  return (
    <>
      <ambientLight intensity={0.35} />
      <hemisphereLight args={["#ffffff", "#30363d", 0.6]} position={[0, 0, 1]} />
      <HeadLight />
      <Bed bed={bed} />
      <primitive object={toolpaths.group} position={[-bed.center.x, -bed.center.y, 0]} />
      {/* Direct control, CAD style, as in the Slice page's viewer: no damping. */}
      <OrbitControls
        makeDefault
        enableDamping={false}
        zoomToCursor
        mouseButtons={{ LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN }}
        onStart={() => {
          if (from) {
            turned.current = true;
            onTurned();
          }
          clearTimeout(settle.current);
          if (toolpaths.setMoving(true)) invalidate();
        }}
        onEnd={() => {
          // The wheel ends every notch: wait for it to settle.
          clearTimeout(settle.current);
          settle.current = window.setTimeout(() => toolpaths.setMoving(false) && invalidate(), 250);
        }}
      />
    </>
  );
}

/** Frame rate and frame time, rendering continuously. */
function Stats() {
  const invalidate = useThree((s) => s.invalidate);
  const gl = useThree((s) => s.gl);
  const frames = useRef<number[]>([]);
  useFrame(() => {
    const now = performance.now();
    const f = frames.current;
    f.push(now);
    while (f.length > 0 && now - f[0] > 1000) f.shift();
    const el = document.getElementById("gp-stats");
    if (el && f.length > 1) {
      const fps = ((f.length - 1) * 1000) / (now - f[0]);
      el.textContent = `${fps.toFixed(0)} fps · ${gl.info.render.calls} draws · ${(gl.info.render.triangles / 1e6).toFixed(1)} M triangles`;
    }
    invalidate();
  });
  return null;
}

// ---- legend and summary -------------------------------------------------------------

const COLOR_OPTIONS = COLOR_MODES.map((m) => ({ id: m.mode, label: m.label }));

export function ColorModeChips({ value, onChange }: { value: ColorMode; onChange: (m: ColorMode) => void }) {
  return (
    <Chips
      className="gp-color-mode"
      label="Colour by"
      value={value}
      onChange={(m) => onChange(m as ColorMode)}
      options={COLOR_OPTIONS}
    />
  );
}

interface LegendProps {
  parsed: ParsedGcode;
  colorMode: ColorMode;
  onColorMode: (m: ColorMode) => void;
  hidden: ReadonlySet<number>;
  onHidden: (h: ReadonlySet<number>) => void;
  tools: string[];
  /** The filaments' real colours, null where not known. */
  known: FilamentColors;
  falseColors: boolean;
  onFalseColors: (v: boolean) => void;
  travel: boolean;
  onTravel: (v: boolean) => void;
}

function Legend({ parsed, colorMode, onColorMode, hidden, onHidden, tools, known, falseColors, onFalseColors, travel, onTravel }: LegendProps) {
  const { info } = parsed;
  // Segments per feature: which feature types the file has at all.
  const counts = useMemo(() => {
    const c = new Uint32Array(256);
    const f = parsed.extrusions.feature;
    for (let i = 0; i < f.length; i++) c[f[i]]++;
    return c;
  }, [parsed]);
  const colors = useMemo(() => featureColors(info.features), [info.features]);
  const modelTime = info.featureTime.reduce((a, b) => a + b, 0) + info.travelTime;
  const toggle = (f: number) => {
    const next = new Set(hidden);
    if (next.has(f)) next.delete(f);
    else next.add(f);
    onHidden(next);
  };
  const range = gradientRange(parsed, colorMode);

  return (
    <section className="gp-legend">
      <ColorModeChips value={colorMode} onChange={onColorMode} />
      {colorMode === "feature" && (
        <ul className="gp-legend-list">
          {featureOrder(info.features)
            .filter((f) => f !== GAP && counts[f] > 0)
            .map((f) => (
              <li key={f}>
                <button
                  className={hidden.has(f) ? "gp-legend-item off" : "gp-legend-item"}
                  onClick={() => toggle(f)}
                  aria-pressed={!hidden.has(f)}
                >
                  <span className="gp-swatch" style={{ background: colors[f] }} />
                  <span className="gp-legend-name">{info.features[f]}</span>
                  <span className="gp-legend-time">{formatSeconds(info.featureTime[f])}</span>
                  <span className="gp-legend-pct">
                    {modelTime > 0 ? `${((info.featureTime[f] / modelTime) * 100).toFixed(0)}%` : ""}
                  </span>
                </button>
              </li>
            ))}
          <li>
            <button
              className={travel ? "gp-legend-item" : "gp-legend-item off"}
              onClick={() => onTravel(!travel)}
              aria-pressed={travel}
            >
              <span className="gp-swatch" style={{ background: "#38489b" }} />
              <span className="gp-legend-name">Travel</span>
              <span className="gp-legend-time">{formatSeconds(info.travelTime)}</span>
              <span className="gp-legend-pct">{modelTime > 0 ? `${((info.travelTime / modelTime) * 100).toFixed(0)}%` : ""}</span>
            </button>
          </li>
        </ul>
      )}
      {colorMode === "tool" && (
        <>
          <ul className="gp-legend-list">
            {tools.slice(0, Math.max(1, info.toolCount)).map((c, t) => (
              <li key={t} className="gp-legend-item static">
                <span className="gp-swatch" style={{ background: c }} />
                <span className="gp-legend-name">
                  Filament {t + 1}
                  {info.filamentTypes[t] ? ` · ${info.filamentTypes[t]}` : ""}
                  {!falseColors && !known[t] && <span className="hint"> · no colour set</span>}
                </span>
              </li>
            ))}
          </ul>
          <FalseColorsToggle on={falseColors} onChange={onFalseColors} />
        </>
      )}
      {range && (
        <div className="gp-gradient">
          <div className="gp-gradient-bar" style={{ background: `linear-gradient(to right, ${RANGE_COLORS.join(", ")})` }} />
          <div className="gp-gradient-labels">
            <span>{colorMode === "speed" ? `${Math.round(range.min)} mm/s` : formatSeconds(range.min)}</span>
            <span>{colorMode === "speed" ? `${Math.round(range.max)} mm/s` : formatSeconds(range.max)}</span>
          </div>
        </div>
      )}
    </section>
  );
}

function Summary({ parsed, tools, parseMs }: { parsed: ParsedGcode; tools: string[]; parseMs: number }) {
  const { info, layers, extrusions } = parsed;
  const source = { slicer: "the slicer's estimate", layers: "from the file's layer times", estimate: "estimated from the moves" }[
    info.timeSource
  ];
  return (
    <section className="gp-summary">
      <h4>Summary</h4>
      <dl>
        <dt>Print time</dt>
        <dd>
          {formatSeconds(info.totalTime)} <span className="hint">({source})</span>
        </dd>
        {info.prepareTime > 1 && (
          <>
            <dt>Start sequence</dt>
            <dd>{formatSeconds(info.prepareTime)}</dd>
          </>
        )}
        <dt>Layers</dt>
        <dd>
          {layers.count}
          {info.bounds && ` · ${info.bounds.max[2].toFixed(2)} mm tall`}
        </dd>
        {info.filament.map((f) => (
          <FilamentRow key={f.tool} color={tools[f.tool]} label={info.filament.length > 1 || info.toolCount > 1 ? `Filament ${f.tool + 1}` : "Filament"} type={info.filamentTypes[f.tool]} mm={f.mm} g={f.g} />
        ))}
        {info.generator && (
          <>
            <dt>Sliced by</dt>
            <dd>{info.generator}</dd>
          </>
        )}
      </dl>
      <p className="hint">
        {(info.bytes / 1e6).toFixed(1)} MB, {info.lines.toLocaleString()} lines, {extrusions.count.toLocaleString()} segments; read in{" "}
        {(parseMs / 1000).toFixed(1)} s.
      </p>
    </section>
  );
}

function FilamentRow({ color, label, type, mm, g }: { color: string; label: string; type?: string; mm: number; g: number | null }) {
  return (
    <>
      <dt>
        <span className="gp-swatch" style={{ background: color }} /> {label}
      </dt>
      <dd>
        {(mm / 1000).toFixed(2)} m{g !== null && ` · ${g.toFixed(1)} g`}
        {type ? ` · ${type}` : ""}
      </dd>
    </>
  );
}

const GHOST_KEY = "farmslicer.preview.ghost";

/** This browser's choice for the faint rest of the print (null = none made). */
function readGhostChoice(): boolean | null {
  try {
    const v = localStorage.getItem(GHOST_KEY);
    return v === "1" ? true : v === "0" ? false : null;
  } catch {
    return null;
  }
}

/** What a live position is based on, for its badge's tooltip. */
function liveTitle(source: "file" | "layer" | "percent" | "done", live: PrintProgress | null | undefined): string {
  if (live?.ended) return "Estimated from the last percentage the printer reported before the print stopped.";
  switch (source) {
    case "file":
      return "The printer reports where it is in the file: this is the move it's on (it reads a second or so ahead).";
    case "layer":
      return "The printer reports its layer; the move inside the layer is estimated from the time since the layer began.";
    case "percent":
      return "The printer reports only a percentage: the position is estimated from the slicer's time estimate.";
    case "done":
      return "The print has ended.";
  }
}
