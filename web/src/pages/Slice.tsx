import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useSearchParams } from "react-router";
import Icon from "../components/Icon";
import ModelViewer, { type BedShape, type PlateState, type SupportCheck } from "../components/ModelViewer";
import { FALLBACK_COLORS } from "../components/viewer/part";
import type { HeightChange } from "../engine/types";
import SupportsPanel, { type SupportSettings } from "../components/SupportsPanel";
import NozzlePlanView from "../components/NozzlePlanView";
import SliceResult from "../components/SliceResult";
import { useLocalLiveSlice } from "../components/preview/useLiveSlice";
import OverridesPanel from "../components/OverridesPanel";
import {
  BrowserEngine,
  browserSupportsEngine,
  canRunThreaded,
  loadManifest,
  pickVariant,
} from "../engine/client";
import type { EngineManifest, PlateLayout, SliceOptions } from "../engine/types";
import { useJson } from "../api";
import type { Project } from "../projects";
import { BED_TYPES, loadedTrays, type NozzlePlan, type PrinterStatus } from "../printers";
import {
  defaultSupportMaterials,
  jobFilaments,
  materialsFromJob,
  supportFilaments,
  type FilamentOption,
  type SupportMaterials,
} from "../supports";
import { fileDigest, loadLocalModel, saveLocalModel } from "../localModels";
import { deleteSlice, findSlice, putGcode, putSlice, updateSlice } from "../sliceCache";
import { sha256Text, sliceKey, stableStringify, type SliceEntry, type SliceInputs } from "../sliceHistory";
import { sliceTime, useSliceHistory } from "../useSliceHistory";
import { beforeUpdate, useUpdateHold } from "../appUpdate";
import {
  filesSignature,
  loadDraft,
  pruneDrafts,
  saveDraftFiles,
  saveDraftState,
  tabDraftId,
  type DraftState,
} from "../sliceDraft";

/** Where slicing runs. "auto" uses the browser engine when the server is busy. */
type ComputeMode = "auto" | "server" | "browser";
const COMPUTE_KEY = "farmslicer.compute";
/** The group jobs are charged to, remembered per browser. */
const GROUP_KEY = "farmslicer.group";
/** Browser slices keep the model in this browser instead of uploading it. */
const KEEP_LOCAL_KEY = "farmslicer.keepLocal";

/** Changes are saved to the tab's draft once they settle for this long. */
const DRAFT_SAVE_MS = 800;

/** What the page keeps in its draft (sliceDraft.ts): its choices, not what it loads. */
/** A filament for the model beyond the first (multi-colour). */
interface FilamentSlot {
  /** Its profile. */
  name: string;
  /** `#RRGGBB`, or "" for the profile's own. */
  color: string;
}

interface SliceSettings {
  printerId: string;
  modelChoice: string;
  nozzleChoice: string;
  plateChoice: string;
  process: string;
  filament: string;
  materialFilter: string;
  variantFilter: string;
  color: string;
  overrides: Record<string, string>;
  supports: SupportSettings;
  materialsChoice: { part: string; value: SupportMaterials } | null;
  routing: string;
  groupChoice: string;
  projectChoice: string;
  newProjectName: string;
  /** The job being sliced again, by name. */
  reslice: string | null;
  /** The last slice, for the Preview tab. */
  sliced: string | null;
  view: "prepare" | "preview";
  proposed: { process?: string; filament?: string };
  /** Filaments 2.. of the model, and filament 1's colour. */
  slots?: FilamentSlot[];
  firstColor?: string;
  heightChanges?: HeightChange[];
}

interface MeGroups {
  chargeable: { id: string; path: string }[];
}

interface ServerStatus {
  server_active_jobs: number;
  slicer_busy: boolean;
  cpus: number;
  browser_engine_available: boolean;
}

interface JobRecord {
  id: string;
  config_json: string | null;
  /** Browser jobs: what to produce besides G-code (server-decided). */
  slice_options?: Omit<SliceOptions, "logo"> & { logo_url: string | null };
}

/** Decode the group logo to RGBA for the engine's thumbnail overlay. */
async function loadLogo(url: string): Promise<SliceOptions["logo"]> {
  try {
    const res = await fetch(url);
    if (!res.ok) return undefined;
    const bitmap = await createImageBitmap(await res.blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.drawImage(bitmap, 0, 0);
    const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return { rgba: data.data.buffer.slice(0) as ArrayBuffer, width: bitmap.width, height: bitmap.height };
  } catch {
    return undefined;
  }
}

/** The bed from a resolved profile: `printable_area` ("0x0", ...) and `printable_height`. */
function bedFromConfig(config: Record<string, unknown> | null): BedShape | null {
  if (!config) return null;
  const raw = config.printable_area;
  const points = (Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [])
    .map((p) => String(p).split("x").map(Number))
    .filter((p): p is [number, number] => p.length === 2 && p.every(Number.isFinite));
  if (points.length < 3) return null;
  const height = Number(Array.isArray(config.printable_height) ? config.printable_height[0] : config.printable_height);
  return { area: points, height: Number.isFinite(height) && height > 0 ? height : 0 };
}

function formatDuration(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

interface Printer {
  id: string;
  name: string;
  machine_profile: string;
  nozzle_diameter: string;
  plate_type: string;
}

interface MachineModel {
  name: string;
  vendor: string;
  vendor_display: string;
  /** How many nozzles (2 on the H2D). */
  nozzles: number;
  nozzle_diameters: string[];
  /** Nozzle size → the machine profile slicing uses for it. */
  variants: Record<string, string>;
}

/** The machine profile a printer slices with: its model at its nozzle size. */
function printerProfile(p: Printer, models: MachineModel[]): string {
  if (!p.nozzle_diameter) return p.machine_profile;
  return (
    models.find((m) => m.name === p.machine_profile)?.variants[p.nozzle_diameter] ??
    `${p.machine_profile} ${p.nozzle_diameter} nozzle`
  );
}

/** What re-slicing reads from GET /api/jobs/{id}. */
interface ResliceJob {
  model_name: string;
  overrides_json: string | null;
  models: { idx: number; name: string; sha256: string | null; stored: boolean }[];
  inputs: {
    machine: string;
    process: string;
    filaments: string[];
    bed_type: string;
    printer_id: string | null;
    routing: string;
    color: string;
    colours?: string[];
    height_changes?: HeightChange[];
    group_id: string | null;
  } | null;
  /** The only plate (null with several, or from servers before plates). */
  plate: PlateLayout | null;
  /** Every plate (servers before several plates send only `plate`). */
  plates?: PlateLayout[];
}

interface ProfileEntry extends FilamentOption {
  description?: string;
}

/** Overrides the Supports section owns (Quick Settings leaves them out). */
const SUPPORT_KEYS = [
  "enable_support",
  "support_type",
  "support_on_build_plate_only",
  "support_filament",
  "support_interface_filament",
];

/**
 * The filament to offer from a list: the machine maker's own "Basic" line
 * (Bambu PLA Basic on a Bambu printer, not another brand's), then any
 * "Basic", then a generic one, then the first.
 */
function pickDefaultFilament(list: ProfileEntry[], maker: string): ProfileEntry | undefined {
  const own = (f: ProfileEntry) => maker !== "" && f.name.startsWith(`${maker} `);
  return (
    list.find((f) => own(f) && /\bBasic\b/.test(f.name)) ??
    list.find((f) => /\bBasic\b/.test(f.name)) ??
    list.find((f) => f.name.startsWith("Generic")) ??
    list[0]
  );
}

// Extract the base material type from a filament profile name.
// e.g., "Bambu PLA Aero @BBL X1C" → "PLA"
//       "Generic PETG-CF @BBL H2D" → "PETG"
//       "Bambu PA6-CF @BBL H2D" → "PA"
function materialType(name: string): string {
  const base = name.replace(/@.*$/, "").trim();
  const afterBrand = base.replace(/^\S+\s+/, "");

  // Ordered: check longer/more-specific prefixes first.
  // Composites (PA6-CF, PLA-CF, PETG-CF, ...) group with their base polymer.
  const groups: [string, string][] = [
    ["PAHT", "PA"],
    ["PA6", "PA"],
    ["PA", "PA"],
    ["PETG", "PETG"],
    ["PET", "PET"],
    ["PLA", "PLA"],
    ["PPS", "PPS"],
    ["PPA", "PPA"],
    ["PP", "PP"],
    ["PCTG", "PCTG"],
    ["PC", "PC"],
    ["PE", "PE"],
    ["ASA", "ASA"],
    ["ABS", "ABS"],
    ["TPU", "TPU"],
    ["PVA", "PVA"],
    ["BVOH", "BVOH"],
    ["HIPS", "HIPS"],
    ["EVA", "EVA"],
    ["PHA", "PHA"],
    ["Support", "Support"],
  ];

  for (const [prefix, group] of groups) {
    if (afterBrand.startsWith(prefix)) return group;
  }
  return "Other";
}

// Extract the structural material variant from a filament profile name.
// CF (Carbon Fiber), GF (Glass Fiber), FR (Fire Retardant) are compositional
// modifiers that fundamentally change printing requirements (e.g., hardened nozzle).
// Returns "Standard" for base materials without a structural modifier.
function materialVariant(name: string): string {
  const base = name.replace(/@.*$/, "").trim();
  const afterBrand = base.replace(/^\S+\s+/, "");

  // Match hyphenated structural suffixes: PLA-CF, PA6-GF, PETG-CF, etc.
  const hyphenMatch = afterBrand.match(/-(\w+)/);
  if (hyphenMatch) {
    const suffix = hyphenMatch[1].toUpperCase();
    if (["CF", "GF", "FR"].includes(suffix)) return suffix;
  }

  // Space-separated: "PC FR"
  if (/\bFR\b/.test(afterBrand) && materialType(name) === "PC") return "FR";

  return "Standard";
}

// Strip the @machine suffix for display
function filamentDisplayName(name: string): string {
  return name.replace(/@.*$/, "").trim();
}

export default function SlicePage() {
  // What's on the plate (the viewer's): model files, parts, whether they fit.
  const [layout, setLayout] = useState<PlateState | null>(null);
  const modelFiles = useMemo(() => layout?.files ?? [], [layout]);
  const [slicing, setSlicing] = useState(false);
  const [printers, setPrinters] = useState<Printer[]>([]);
  const [printersLoaded, setPrintersLoaded] = useState(false);
  const [processes, setProcesses] = useState<ProfileEntry[]>([]);
  const [filaments, setFilaments] = useState<ProfileEntry[]>([]);
  const [printerId, setPrinterId] = useState("");
  const [machineModels, setMachineModels] = useState<MachineModel[]>([]);
  const [modelChoice, setModelChoice] = useState("");
  const [nozzleChoice, setNozzleChoice] = useState("");
  const [plateChoice, setPlateChoice] = useState("");
  const [process, setProcess] = useState("");
  const [filament, setFilament] = useState("");
  // The model's other filaments (multi-colour): filament 2 onwards, slot 1
  // being `filament`. Their colours show on the plate and go to the job.
  const [slots, setSlots] = useState<FilamentSlot[]>([]);
  const [firstColor, setFirstColor] = useState("");
  // From a height on: another filament, a pause, a spool swap.
  const [heightChanges, setHeightChanges] = useState<HeightChange[]>([]);
  const filamentRef = useRef(filament);
  useEffect(() => {
    filamentRef.current = filament;
  });
  const [materialFilter, setMaterialFilter] = useState("");
  const [variantFilter, setVariantFilter] = useState("");
  const [color, setColor] = useState("");
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  // Supports: on by default (libslic3r only adds them where needed); the
  // support materials follow the part's filament unless the user picks.
  const [supports, setSupports] = useState<SupportSettings>({ enabled: true, type: null, buildPlateOnly: null });
  const [materialsChoice, setMaterialsChoice] = useState<{ part: string; value: SupportMaterials } | null>(null);
  const [supportCheck, setSupportCheck] = useState<SupportCheck | null>(null);
  // After slicing the page stays: the plate (Prepare) or the last slice
  // (Preview: the layers, warnings, sending it).
  // `browser`: this browser slices it (the live view is the engine's).
  const [sliced, setSliced] = useState<{ jobId: string; gcode?: Uint8Array; browser?: boolean } | null>(null);
  const [view, setView] = useState<"prepare" | "preview">("prepare");
  const [objectPanelTarget, setObjectPanelTarget] = useState<HTMLElement | null>(null);
  // The slices this browser remembers (sliceCache.ts), and the one the
  // slice on screen is compared with.
  const sliceEntries = useSliceHistory();
  const [compareWith, setCompareWith] = useState<string | null>(null);
  const statuses = useJson<PrinterStatus[]>("/api/printers/status").data;
  // What the page chose by itself (for the defaults-changed report).
  const proposedPicks = useRef<{ process?: string; filament?: string }>({});
  const [resolvedConfig, setResolvedConfig] = useState<Record<string, string> | null>(null);
  const [routing, setRouting] = useState("auto");
  const [groupChoice, setGroupChoice] = useState(() => localStorage.getItem(GROUP_KEY) ?? "");
  const me = useJson<MeGroups>("/api/me").data;
  const chargeable = me?.chargeable ?? [];
  // A remembered group the user has since left falls back to personal.
  const groupId = chargeable.some((g) => g.id === groupChoice) ? groupChoice : "";
  const [keepLocal, setKeepLocal] = useState(() => localStorage.getItem(KEEP_LOCAL_KEY) === "1");
  // The project the job's parts are for: "" none, "new", or a project id
  // (?project=<id> picks one).
  const [projectChoice, setProjectChoice] = useState(() => new URLSearchParams(window.location.search).get("project") ?? "");
  const [newProjectName, setNewProjectName] = useState("");
  const projects = useJson<Project[]>("/api/projects?status=open,on_hold").data?.filter((p) => p.can_edit);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(
    null,
  );
  const [compute, setCompute] = useState<ComputeMode>(() => {
    const saved = localStorage.getItem(COMPUTE_KEY);
    return saved === "server" || saved === "browser" ? saved : "auto";
  });
  // undefined = still checking, null = no engine deployed
  const [engineManifest, setEngineManifest] = useState<EngineManifest | null | undefined>(undefined);
  const [serverStatus, setServerStatus] = useState<ServerStatus | null>(null);
  const [progress, setProgress] = useState<{ percent: number; message: string } | null>(null);
  const [browserJobId, setBrowserJobId] = useState<string | null>(null);
  const engineRef = useRef<BrowserEngine | null>(null);
  // A browser slice's live view (the engine's frames).
  const { live: liveSlice, add: addLiveFrame, reset: resetLive } = useLocalLiveSlice();

  useEffect(() => {
    fetch("/api/printers")
      .then((r) => r.json())
      .then((list: Printer[]) => {
        setPrinters(list);
        setPrintersLoaded(true);
      })
      .catch(() => setPrintersLoaded(true));
    fetch("/api/profiles/machine-models")
      .then((r) => r.json())
      .then(setMachineModels)
      .catch(() => {});
  }, []);

  useEffect(() => {
    localStorage.setItem(COMPUTE_KEY, compute);
  }, [compute]);

  // Is a browser engine deployed, and can this browser run it?
  useEffect(() => {
    loadManifest().then(setEngineManifest);
  }, []);

  // Server load, for the "auto" compute choice and the status line.
  useEffect(() => {
    const poll = () =>
      fetch("/api/status")
        .then((r) => (r.ok ? r.json() : null))
        .then((s) => setServerStatus(s))
        .catch(() => {});
    poll();
    const id = setInterval(poll, 5000);
    return () => clearInterval(id);
  }, []);

  // Drop the engine worker (and its memory) when leaving the page.
  useEffect(() => {
    return () => {
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, []);

  // Slicing a job again (/slice?from=<job>): its models, plate and choices.
  const [searchParams, setSearchParams] = useSearchParams();
  const fromJob = searchParams.get("from");
  const [initialPlate, setInitialPlate] = useState<{ key: string; files: File[]; plates: PlateLayout[] | null } | null>(null);
  const [reslice, setReslice] = useState<{ name: string; error?: string } | null>(null);

  // Work in progress (sliceDraft.ts): this tab's draft is restored when the
  // page opens, saved as things change, and saved again before an update
  // reload and when leaving the page. A draft made from another job than
  // ?from= names is left for that job (and then overwritten).
  const [draftId] = useState(tabDraftId);
  const [draftLoaded, setDraftLoaded] = useState(false);
  // The plate is being restored: until the viewer reports it, the page's
  // empty plate mustn't be saved over the draft.
  const [restoring, setRestoring] = useState(false);
  // The ?from= job whose plate is on the page (loaded, or restored with
  // the draft): the draft records it, and it isn't loaded again. Not
  // ?from= itself: until that job has loaded, the plate is still the
  // previous one.
  const [loadedFrom, setLoadedFrom] = useState<string | null>(null);
  const savedFiles = useRef<string | null>(null);
  useEffect(() => {
    let stale = false;
    void pruneDrafts(draftId);
    loadDraft(draftId)
      .then((draft) => {
        if (stale || !draft) return;
        const { state, files } = draft;
        if (fromJob && (state.from !== fromJob || files.length === 0)) return;
        const s = state.settings as Partial<SliceSettings>;
        if (s.printerId !== undefined) setPrinterId(s.printerId);
        if (s.modelChoice !== undefined) setModelChoice(s.modelChoice);
        if (s.nozzleChoice !== undefined) setNozzleChoice(s.nozzleChoice);
        if (s.plateChoice !== undefined) setPlateChoice(s.plateChoice);
        if (s.process) setProcess(s.process);
        if (s.filament) setFilament(s.filament);
        if (s.materialFilter !== undefined) setMaterialFilter(s.materialFilter);
        if (s.variantFilter !== undefined) setVariantFilter(s.variantFilter);
        if (s.color !== undefined) setColor(s.color);
        if (s.overrides) setOverrides(s.overrides);
        if (s.supports) setSupports(s.supports);
        if (s.materialsChoice !== undefined) setMaterialsChoice(s.materialsChoice);
        if (s.slots) setSlots(s.slots);
        if (s.firstColor !== undefined) setFirstColor(s.firstColor);
        if (s.heightChanges) setHeightChanges(s.heightChanges);
        if (s.routing) setRouting(s.routing);
        if (s.groupChoice !== undefined) setGroupChoice(s.groupChoice);
        // ?project= in the address says which project; else the draft's.
        if (s.projectChoice !== undefined && !new URLSearchParams(window.location.search).has("project"))
          setProjectChoice(s.projectChoice);
        if (s.newProjectName !== undefined) setNewProjectName(s.newProjectName);
        if (s.reslice) setReslice({ name: s.reslice });
        if (s.sliced) {
          setSliced({ jobId: s.sliced });
          setView(s.view ?? "prepare");
        }
        if (s.proposed) proposedPicks.current = s.proposed;
        setLoadedFrom(state.from);
        if (files.length > 0) {
          savedFiles.current = filesSignature(files);
          setRestoring(true);
          setInitialPlate({ key: `draft:${draftId}`, files, plates: state.plates.length > 0 ? state.plates : null });
        }
      })
      .finally(() => {
        if (!stale) setDraftLoaded(true);
      });
    return () => {
      stale = true;
    };
    // Once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handlePlateChange = useCallback((state: PlateState | null) => {
    setLayout(state);
    if (state) setRestoring(false);
    // A model names more filaments than there are: add them (as filament
    // 1's profile, until changed).
    if (state)
      setSlots((s) =>
        state.filaments - 1 > s.length
          ? [...s, ...Array.from({ length: state.filaments - 1 - s.length }, () => ({ name: filamentRef.current, color: "" }))]
          : s,
      );
  }, []);

  /** A loaded file's own colours: filaments 1..N take them. */
  const handlePalette = useCallback((palette: string[]) => {
    if (palette.length === 0) return;
    setFirstColor(palette[0]);
    setSlots((s) => {
      const next = [...s];
      for (let i = 1; i < palette.length; i++) {
        if (next[i - 1]) next[i - 1] = { ...next[i - 1], color: palette[i] };
        else next.push({ name: filamentRef.current, color: palette[i] });
      }
      return next;
    });
  }, []);

  const settings: SliceSettings = {
    printerId,
    modelChoice,
    nozzleChoice,
    plateChoice,
    process,
    filament,
    materialFilter,
    variantFilter,
    color,
    overrides,
    supports,
    materialsChoice,
    slots,
    firstColor,
    heightChanges,
    routing,
    groupChoice,
    projectChoice,
    newProjectName,
    reslice: reslice && !reslice.error ? reslice.name : null,
    sliced: sliced?.jobId ?? null,
    view,
    // Filled in when saving (a ref, not state).
    proposed: {},
  };
  const draftJson = JSON.stringify({ from: loadedFrom, settings, plates: layout?.plates ?? [] } satisfies DraftState);
  const saving = draftLoaded && !restoring;

  const saveFiles = useCallback(
    async (files: File[]) => {
      const signature = filesSignature(files);
      if (signature === savedFiles.current) return;
      savedFiles.current = signature;
      await saveDraftFiles(draftId, files).catch(() => {
        savedFiles.current = null;
      });
    },
    [draftId],
  );
  const saveState = useCallback(
    async (json: string) => {
      const state: DraftState = JSON.parse(json);
      (state.settings as SliceSettings).proposed = proposedPicks.current;
      await saveDraftState(draftId, state).catch(() => {});
    },
    [draftId],
  );

  useEffect(() => {
    if (!saving) return;
    const timer = setTimeout(() => {
      void saveFiles(modelFiles).then(() => saveState(draftJson));
    }, DRAFT_SAVE_MS);
    return () => clearTimeout(timer);
  }, [saving, draftJson, modelFiles, saveFiles, saveState]);

  // Right away, without waiting for the debounce: before an update reload,
  // when the tab goes away, when leaving the page.
  const latest = useRef({ json: draftJson, files: modelFiles });
  useEffect(() => {
    latest.current = { json: draftJson, files: modelFiles };
  });
  useEffect(() => {
    if (!saving) return;
    const flush = async () => {
      await saveFiles(latest.current.files);
      await saveState(latest.current.json);
    };
    const unregister = beforeUpdate(flush);
    const onHide = () => void flush();
    window.addEventListener("pagehide", onHide);
    return () => {
      unregister();
      window.removeEventListener("pagehide", onHide);
      void flush();
    };
  }, [saving, saveFiles, saveState]);

  // A slice in this browser dies with the page: an update waits for it.
  useUpdateHold(slicing, "slicing");

  const machineModelsLoaded = machineModels.length > 0;
  useEffect(() => {
    if (!fromJob || !printersLoaded || !machineModelsLoaded || !draftLoaded) return;
    if (loadedFrom === fromJob) return;
    let stale = false;
    (async () => {
      const res = await fetch(`/api/jobs/${encodeURIComponent(fromJob)}`);
      const job: ResliceJob & { error?: string } = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(job.error ?? `HTTP ${res.status}`);
      if (stale) return;
      setReslice({ name: job.model_name });
      const files: File[] = [];
      for (const m of job.models) {
        if (m.stored) {
          const r = await fetch(`/api/jobs/${encodeURIComponent(fromJob)}/models/${m.idx}`);
          if (!r.ok) throw new Error(`${m.name}: HTTP ${r.status}`);
          files.push(new File([await r.blob()], m.name));
        } else {
          const local = m.sha256 ? await loadLocalModel(m.sha256) : null;
          if (!local) throw new Error(`${m.name} stayed in the browser that sliced this job; it isn't in this one.`);
          files.push(local);
        }
      }
      if (stale) return;
      const inputs = job.inputs;
      if (inputs) {
        const printer = printers.find((p) => p.id === inputs.printer_id);
        setPrinterId(printer ? printer.id : "");
        const owner = machineModels.find((m) => Object.values(m.variants).includes(inputs.machine));
        if (owner) {
          setModelChoice(owner.name);
          setNozzleChoice(Object.entries(owner.variants).find(([, v]) => v === inputs.machine)?.[0] ?? "");
        }
        if (inputs.process) setProcess(inputs.process);
        if (inputs.filaments[0]) setFilament(inputs.filaments[0]);
        if (inputs.bed_type) setPlateChoice(inputs.bed_type);
        setColor(inputs.color ?? "");
        if (inputs.routing) setRouting(inputs.routing);
        if (inputs.group_id) setGroupChoice(inputs.group_id);
      }
      const saved: Record<string, string> = (() => {
        try {
          return JSON.parse(job.overrides_json ?? "{}") ?? {};
        } catch {
          return {};
        }
      })();
      // Jobs from before the Supports section: supports as the profile had
      // them (off, for the vendors' processes) unless overridden.
      setSupports({
        enabled: saved.enable_support === "1",
        type: saved.support_type ?? null,
        buildPlateOnly: saved.support_on_build_plate_only === undefined ? null : saved.support_on_build_plate_only === "1",
      });
      if (inputs?.filaments[0])
        setMaterialsChoice({ part: inputs.filaments[0], value: materialsFromJob(inputs.filaments, saved) });
      // The model's filaments: all but those only supports used.
      if (inputs) {
        const supportOnly = new Set(
          [saved.support_interface_filament, saved.support_filament].map(Number).filter((n) => n > 1),
        );
        setSlots(
          inputs.filaments
            .map((name, i) => ({ name, color: inputs.colours?.[i] ?? "" }))
            .filter((_, i) => i > 0 && !supportOnly.has(i + 1)),
        );
        setFirstColor(inputs.colours?.[0] ?? "");
        setHeightChanges(inputs.height_changes ?? []);
      }
      setOverrides(Object.fromEntries(Object.entries(saved).filter(([k]) => !SUPPORT_KEYS.includes(k))));
      setInitialPlate({ key: fromJob, files, plates: job.plates ?? (job.plate ? [job.plate] : null) });
      setLoadedFrom(fromJob);
    })().catch((err) => {
      if (!stale) setReslice((r) => ({ name: r?.name ?? "this job", error: err instanceof Error ? err.message : String(err) }));
    });
    return () => {
      stale = true;
    };
    // Load once per job; the setters and lists it reads are settled by then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromJob, printersLoaded, machineModelsLoaded, draftLoaded, loadedFrom]);

  const engineVariant = engineManifest ? pickVariant(engineManifest) : null;
  const browserAvailable =
    browserSupportsEngine() &&
    engineVariant !== null &&
    (engineVariant !== "mt" || canRunThreaded());

  const engineStatusText = useMemo(() => {
    if (engineManifest === undefined) return "Checking for a browser engine…";
    if (engineManifest === null) return "No browser engine is deployed on this server.";
    if (!browserSupportsEngine()) return "This browser can't run the slicing engine.";
    if (!engineVariant) return "The deployed engine has no usable build.";
    const mb = ((engineManifest.variants[engineVariant]?.bytes ?? 0) / 1024 / 1024).toFixed(0);
    if (engineVariant === "mt") {
      const threads = Math.max(2, Math.min(16, navigator.hardwareConcurrency || 4));
      return `Browser engine: OrcaSlicer ${engineManifest.orca}, multithreaded (${threads} threads), ${mb} MB download, cached after first use.`;
    }
    return `Browser engine: OrcaSlicer ${engineManifest.orca}, single-threaded${canRunThreaded() ? "" : " (page is not cross-origin isolated)"}, ${mb} MB download.`;
  }, [engineManifest, engineVariant]);

  // Resolve "auto" to a concrete target for this click.
  const chooseTarget = useCallback((): "server" | "browser" => {
    if (compute === "server") return "server";
    if (compute === "browser") return "browser";
    if (browserAvailable && serverStatus?.slicer_busy) return "browser";
    return "server";
  }, [compute, browserAvailable, serverStatus]);

  // Models to offer: those of the farm's printers, or every known model when
  // no printer is configured yet (slicing doesn't need a printer).
  const offeredModels = useMemo(() => {
    if (!printersLoaded) return [];
    const farm = new Set(printers.map((p) => p.machine_profile));
    const ofFarm = machineModels.filter((m) => farm.has(m.name));
    return ofFarm.length > 0 ? ofFarm : machineModels;
  }, [printers, printersLoaded, machineModels]);

  const selectedPrinter = printers.find((p) => p.id === printerId);
  const model = selectedPrinter?.machine_profile ?? (modelChoice || offeredModels[0]?.name || "");
  const modelInfo = machineModels.find((m) => m.name === model);
  const nozzleOptions = useMemo(
    () => (modelInfo ? modelInfo.nozzle_diameters.filter((n) => n in modelInfo.variants) : []),
    [modelInfo],
  );

  // Default nozzle for a model: what most of the farm's printers of that model
  // carry, else 0.4 mm, else the first size the model comes in.
  const defaultNozzle = useCallback(
    (name: string): string => {
      const info = machineModels.find((m) => m.name === name);
      const sizes = info ? info.nozzle_diameters.filter((n) => n in info.variants) : [];
      const counts = new Map<string, number>();
      for (const p of printers) {
        if (p.machine_profile === name && sizes.includes(p.nozzle_diameter)) {
          counts.set(p.nozzle_diameter, (counts.get(p.nozzle_diameter) ?? 0) + 1);
        }
      }
      const common = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
      return common ?? (sizes.includes("0.4") ? "0.4" : sizes[0] ?? "");
    },
    [machineModels, printers],
  );

  const nozzle = selectedPrinter
    ? selectedPrinter.nozzle_diameter
    : nozzleOptions.includes(nozzleChoice)
      ? nozzleChoice
      : defaultNozzle(model);

  // Build plate: the chosen printer's, else what most of the farm's printers
  // of this model carry, else textured PEI (what Bambu printers ship with).
  const plateCounts = new Map<string, number>();
  for (const p of printers)
    if (p.machine_profile === model && p.plate_type) plateCounts.set(p.plate_type, (plateCounts.get(p.plate_type) ?? 0) + 1);
  const defaultPlate = [...plateCounts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "Textured PEI Plate";
  const plate = selectedPrinter?.plate_type || plateChoice || defaultPlate;
  // The machine's maker, for default filaments ("Bambu" for Bambu Lab).
  const maker = (modelInfo?.vendor_display ?? "").split(" ")[0] ?? "";

  // The printers this job may go to, and what they have loaded.
  const targetStatuses = useMemo(() => {
    const all = statuses ?? [];
    if (selectedPrinter) return all.filter((st) => st.printer_id === selectedPrinter.id);
    const ofModel = new Set(printers.filter((p) => p.machine_profile === model).map((p) => p.id));
    return all.filter((st) => ofModel.has(st.printer_id));
  }, [statuses, selectedPrinter, printers, model]);
  const loadedMaterials = useMemo(
    () => new Set(targetStatuses.flatMap((st) => loadedTrays(st)).map((t) => (t.material ?? "").toUpperCase())),
    [targetStatuses],
  );
  // An AMS on any of them (no status yet: Bambu printers usually have one).
  const multiMaterial =
    targetStatuses.length > 0 ? targetStatuses.some((st) => st.ams.length > 0) : model.startsWith("Bambu Lab");
  const partFilament = filaments.find((f) => f.name === filament);
  const defaultMaterials = useMemo(
    () => defaultSupportMaterials(partFilament, filaments, { multiMaterial, loaded: loadedMaterials }),
    [partFilament, filaments, multiMaterial, loadedMaterials],
  );
  const supportMaterials = materialsChoice && materialsChoice.part === filament ? materialsChoice.value : defaultMaterials;
  const slotNames = useMemo(() => [filament, ...slots.map((s) => s.name)], [filament, slots]);
  const supportPlan = useMemo(
    () => jobFilaments(slotNames, supports.enabled, supportMaterials),
    [slotNames, supports.enabled, supportMaterials],
  );
  // Each filament's colour: the slots' ("" = the profile's), support-only
  // filaments the profile's. Sent only when some are set.
  const slotColors = useMemo(() => [firstColor, ...slots.map((s) => s.color)], [firstColor, slots]);
  const jobColours = useMemo(() => {
    const all = supportPlan.filaments.map((_, i) => (i < supportPlan.slots ? slotColors[i] : ""));
    return all.some(Boolean) ? all : null;
  }, [supportPlan, slotColors]);
  /** What the plate shows (a stand-in colour where the profile's isn't known). */
  const displayColors = useMemo(
    () => slotColors.map((c, i) => c || FALLBACK_COLORS[i % FALLBACK_COLORS.length]),
    [slotColors],
  );
  // The overrides the job goes out with: Quick Settings plus Supports.
  const jobOverrides = useMemo(() => {
    const o: Record<string, string> = { ...overrides, enable_support: supports.enabled ? "1" : "0" };
    if (supports.type) o.support_type = supports.type;
    if (supports.buildPlateOnly !== null) o.support_on_build_plate_only = supports.buildPlateOnly ? "1" : "0";
    if (supports.enabled) Object.assign(o, supportPlan.overrides);
    return o;
  }, [overrides, supports, supportPlan]);

  // Heights snap to the layers: the first layer, then layer_height each.
  const layerStep = Number(jobOverrides.layer_height ?? resolvedConfig?.layer_height ?? 0.2) || 0.2;
  const firstLayer = Number(resolvedConfig?.initial_layer_print_height ?? layerStep) || layerStep;
  const snapToLayer = (z: number) => {
    if (!(z > 0)) return 0;
    const k = Math.max(0, Math.round((z - firstLayer) / layerStep));
    return Math.round((firstLayer + k * layerStep) * 1000) / 1000;
  };
  // The machine profile to slice with
  const resolvedMachine = selectedPrinter
    ? printerProfile(selectedPrinter, machineModels)
    : (modelInfo?.variants[nozzle] ?? "");

  // Dual-nozzle printers: the nozzle each filament will print from, as the
  // server will decide it when the job is created (what the printers have
  // loaded, then their priority). Asked again when the inputs change and
  // every half minute (the AMS changes under us).
  const dualNozzle = modelInfo?.vendor === "BBL" && modelInfo.nozzles === 2;
  const nozzlePlanBody = useMemo(
    () =>
      dualNozzle && resolvedMachine && process && filament
        ? JSON.stringify({
            machine: resolvedMachine,
            process,
            filaments: supportPlan.filaments,
            overrides: jobOverrides,
            printer_id: printerId || null,
            colours: jobColours ?? [],
          })
        : null,
    [dualNozzle, resolvedMachine, process, filament, supportPlan, jobOverrides, printerId, jobColours],
  );
  // The answer for the inputs it was asked with: shown only while they hold.
  const [nozzleAnswer, setNozzleAnswer] = useState<{ body: string; plan: NozzlePlan | null } | null>(null);
  const nozzlePlan = nozzleAnswer && nozzleAnswer.body === nozzlePlanBody ? nozzleAnswer.plan : null;
  const [nozzleTick, setNozzleTick] = useState(0);
  useEffect(() => {
    if (!nozzlePlanBody) return;
    const timer = setInterval(() => setNozzleTick((t) => t + 1), 30_000);
    return () => clearInterval(timer);
  }, [nozzlePlanBody]);
  useEffect(() => {
    if (!nozzlePlanBody) return;
    let stale = false;
    const timer = setTimeout(() => {
      fetch("/api/nozzle-plan", { method: "POST", headers: { "Content-Type": "application/json" }, body: nozzlePlanBody })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { plan: NozzlePlan | null } | null) => {
          if (!stale) setNozzleAnswer({ body: nozzlePlanBody, plan: d?.plan ?? null });
        })
        .catch(() => {
          if (!stale) setNozzleAnswer({ body: nozzlePlanBody, plan: null });
        });
    }, 300);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [nozzlePlanBody, nozzleTick]);

  // Material types available for the current filament list
  const materialTypes = useMemo(() => {
    const types = new Set(filaments.map((f) => materialType(f.name)));
    return [...types].sort();
  }, [filaments]);

  // Structural variants available for the selected material type
  const availableVariants = useMemo(() => {
    if (!materialFilter) return [];
    const ofType = filaments.filter((f) => materialType(f.name) === materialFilter);
    const variants = [...new Set(ofType.map((f) => materialVariant(f.name)))];
    return variants.sort((a, b) =>
      a === "Standard" ? -1 : b === "Standard" ? 1 : a.localeCompare(b),
    );
  }, [filaments, materialFilter]);

  // Filaments filtered by material type and structural variant
  const filteredFilaments = useMemo(() => {
    let filtered = filaments;
    if (materialFilter) {
      filtered = filtered.filter((f) => materialType(f.name) === materialFilter);
    }
    if (variantFilter) {
      filtered = filtered.filter(
        (f) => materialVariant(f.name) === variantFilter,
      );
    }
    return filtered;
  }, [filaments, materialFilter, variantFilter]);

  // Keep the process and filament: when the printer's machine differs, the
  // profile reload below replaces choices that don't fit it. Clearing them
  // here left them empty when the machine stayed the same (the reload never
  // ran), and the job went out with no profiles.
  const handlePrinterChange = (id: string) => {
    setPrinterId(id);
  };

  const handleMaterialChange = (type: string) => {
    setMaterialFilter(type);
    const ofType = type
      ? filaments.filter((f) => materialType(f.name) === type)
      : filaments;
    // Default to "Standard" variant if available
    const variants = [...new Set(ofType.map((f) => materialVariant(f.name)))];
    const defaultVariant = variants.includes("Standard")
      ? "Standard"
      : variants[0] ?? "";
    setVariantFilter(defaultVariant);
    // Auto-select filament from the variant-filtered set
    const filtered = ofType.filter(
      (f) => materialVariant(f.name) === defaultVariant,
    );
    if (filtered.length > 0 && !filtered.some((f) => f.name === filament)) {
      const basic = pickDefaultFilament(filtered, maker);
      if (basic) setFilament(basic.name);
    }
  };

  const handleVariantChange = (variant: string) => {
    setVariantFilter(variant);
    const filtered = filaments
      .filter((f) => materialType(f.name) === materialFilter)
      .filter((f) => materialVariant(f.name) === variant);
    if (filtered.length > 0 && !filtered.some((f) => f.name === filament)) {
      const basic = pickDefaultFilament(filtered, maker);
      if (basic) setFilament(basic.name);
    }
  };

  useEffect(() => {
    if (!resolvedMachine) {
      setProcesses([]);
      setFilaments([]);
      return;
    }
    // A slower answer for a machine chosen before must not overwrite the
    // current machine's profiles.
    let stale = false;
    fetch(
      `/api/profiles/processes?machine=${encodeURIComponent(resolvedMachine)}`,
    )
      .then((r) => r.json())
      .then((data: ProfileEntry[]) => {
        if (stale) return;
        setProcesses(data);
        if (data.length > 0 && !data.some((p) => p.name === process)) {
          const standard = data.find((p) => p.name.includes("0.20mm"));
          setProcess(standard?.name ?? data[0].name);
          proposedPicks.current.process = standard?.name ?? data[0].name;
        }
      })
      .catch(() => {});
    fetch(
      `/api/profiles/filaments?machine=${encodeURIComponent(resolvedMachine)}`,
    )
      .then((r) => r.json())
      .then((data: ProfileEntry[]) => {
        if (stale) return;
        setFilaments(data);
        // A filament this machine also has stays chosen (a job sliced
        // again, a nozzle change), with its material and variant; else PLA.
        const kept = data.find((f) => f.name === filament);
        const types = [...new Set(data.map((f) => materialType(f.name)))];
        const defaultType = kept ? materialType(kept.name) : types.includes("PLA") ? "PLA" : types[0] ?? "";
        setMaterialFilter(defaultType);
        // Default to Standard variant
        const ofType = data.filter(
          (f) => materialType(f.name) === defaultType,
        );
        const variants = [
          ...new Set(ofType.map((f) => materialVariant(f.name))),
        ];
        const defaultVariant = kept
          ? materialVariant(kept.name)
          : variants.includes("Standard")
            ? "Standard"
            : variants[0] ?? "";
        setVariantFilter(defaultVariant);
        // Auto-select a default filament from the filtered material + variant
        const filtered = ofType.filter(
          (f) => materialVariant(f.name) === defaultVariant,
        );
        if (filtered.length > 0 && !filtered.some((f) => f.name === filament)) {
          const basic = pickDefaultFilament(filtered, maker);
          if (basic) {
            setFilament(basic.name);
            proposedPicks.current.filament = basic.name;
          }
        } else if (kept) {
          proposedPicks.current.filament = kept.name;
        }
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [resolvedMachine]);

  // Fetch resolved config when profile selections change
  useEffect(() => {
    if (!resolvedMachine || !process || !filament) {
      setResolvedConfig(null);
      return;
    }
    const params = new URLSearchParams({
      machine: resolvedMachine,
      process,
      filament,
    });
    fetch(`/api/profiles/resolve?${params}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setResolvedConfig(data))
      .catch(() => setResolvedConfig(null));
  }, [resolvedMachine, process, filament]);

  // Fields common to both compute targets. The server resolves the profiles
  // into one merged config and stores it on the job; the browser path reads
  // it back from the job record so both engines slice from identical input.
  const buildJobForm = useCallback(() => {
    const formData = new FormData();
    formData.append("routing", routing);
    if (printerId) formData.append("printer_id", printerId);
    if (resolvedMachine) formData.append("machine", resolvedMachine);
    if (process) formData.append("process", process);
    if (filament) for (const f of supportPlan.filaments) formData.append("filament", f);
    if (filament && jobColours) formData.append("colours", JSON.stringify(jobColours));
    if (heightChanges.length) formData.append("height_changes", JSON.stringify(heightChanges));
    if (plate) formData.append("bed_type", plate);
    if (color) formData.append("color", color);
    formData.append("overrides", JSON.stringify(jobOverrides));
    if (groupId) formData.append("group_id", groupId);
    if (layout) formData.append("plates", JSON.stringify({ plates: layout.plates }));
    // Every model becomes an item of the project, as many as are on the plates.
    if (projectChoice === "new" && newProjectName.trim()) {
      formData.append("project", JSON.stringify({ new: { name: newProjectName.trim() } }));
    } else if (projectChoice && projectChoice !== "new") {
      formData.append("project", JSON.stringify({ project_id: projectChoice }));
    }
    // What the page would have sent untouched: the defaults-changed report
    // compares it with what the job was made from.
    formData.append(
      "proposed",
      JSON.stringify({
        nozzle: defaultNozzle(model),
        bed_type: defaultPlate,
        process: proposedPicks.current.process ?? null,
        filament: proposedPicks.current.filament ?? null,
        filaments: supportFilaments(proposedPicks.current.filament ?? filament, true, defaultMaterials).filaments,
        supports: { enabled: true, type: null, build_plate_only: null, materials: defaultMaterials },
        overrides: {},
      }),
    );
    return formData;
  }, [routing, printerId, resolvedMachine, process, filament, plate, color, jobOverrides, groupId, layout, projectChoice, newProjectName, supportPlan, defaultNozzle, model, defaultPlate, defaultMaterials, jobColours, heightChanges]);

  // What a slice now would be made from (sliceHistory.ts): the job form's
  // choices, the models by digest, the resolved profile, the dual-nozzle
  // plan. Its digest finds the same slice in this browser's memory.
  const sliceInputs = useCallback(
    async (): Promise<SliceInputs> => ({
      machine: resolvedMachine,
      process,
      filaments: filament ? supportPlan.filaments : [],
      bed_type: plate,
      color,
      overrides: jobOverrides,
      printer_id: printerId,
      routing,
      group_id: groupId,
      plates: layout?.plates ?? [],
      models: await Promise.all(modelFiles.map(async (f) => ({ name: f.name, sha256: await fileDigest(f) }))),
      profile: resolvedConfig ? await sha256Text(stableStringify(resolvedConfig)) : "",
      nozzle_plan: dualNozzle ? nozzlePlan : null,
      colours: jobColours ?? undefined,
      height_changes: heightChanges.length ? heightChanges : undefined,
    }),
    [resolvedMachine, process, filament, supportPlan, plate, color, jobOverrides, printerId, routing, groupId, layout, modelFiles, resolvedConfig, dualNozzle, nozzlePlan, jobColours, heightChanges],
  );
  // The remembered slice of exactly this (for the project chosen), if any:
  // Slice then shows it instead of slicing again.
  const [remembered, setRemembered] = useState<{ of: typeof sliceInputs; entry: SliceEntry | null } | null>(null);
  useEffect(() => {
    if (modelFiles.length === 0) return;
    let stale = false;
    sliceInputs()
      .then(sliceKey)
      .then(findSlice)
      .then((entry) => {
        if (!stale) setRemembered({ of: sliceInputs, entry: entry && entry.project === projectChoice ? entry : null });
      });
    return () => {
      stale = true;
    };
  }, [sliceInputs, modelFiles.length, projectChoice, sliceEntries]);
  const sameSlice = modelFiles.length > 0 && remembered?.of === sliceInputs ? remembered.entry : null;

  /** Remember a slice just made: what it was made from and its job. */
  const rememberSlice = useCallback(
    (key: string, inputs: SliceInputs, jobId: string, project: string | null | undefined, source: SliceEntry["source"], stats: SliceEntry["stats"]) => {
      const now = Date.now();
      return putSlice({
        key,
        jobId,
        project: project ?? (projectChoice === "new" ? "" : projectChoice),
        source,
        createdAt: now,
        usedAt: now,
        inputs,
        stats,
        gcodeBytes: 0,
      });
    },
    [projectChoice],
  );

  /**
   * Show the remembered slice of `key`, when there is one its job still
   * has; false: slice it. A job deleted or failed since is forgotten.
   */
  const showRemembered = useCallback(
    async (key: string): Promise<boolean> => {
      const entry = await findSlice(key);
      if (!entry || entry.project !== projectChoice) return false;
      const res = await fetch(`/api/jobs/${entry.jobId}`).catch(() => null);
      if (!res) return false;
      const job: { status?: string } | null = res.ok ? await res.json().catch(() => null) : null;
      if (!job || job.status === "failed" || job.status === "cancelled") {
        await deleteSlice(key);
        return false;
      }
      void updateSlice(key, { usedAt: Date.now() });
      if (compareWith === entry.jobId) setCompareWith(null);
      setSliced({ jobId: entry.jobId });
      setView("preview");
      setResult({ ok: true, message: `Sliced already at ${sliceTime(entry.createdAt)} with these settings: showing that slice.` });
      return true;
    },
    [projectChoice, compareWith],
  );

  const sliceOnServer = useCallback(async (key: string, inputs: SliceInputs) => {
    if (modelFiles.length === 0) return;
    const formData = buildJobForm();
    for (const f of modelFiles) formData.append("model", f);
    const res = await fetch("/api/jobs", { method: "POST", body: formData });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    // A new project exists now: the next slice adds to it.
    if (data.project_id) setProjectChoice(data.project_id);
    void rememberSlice(key, inputs, data.id, data.project_id, "server", null);
    setResult({ ok: true, message: "Slicing on the server" });
    setSliced({ jobId: data.id });
    setView("preview");
  }, [modelFiles, buildJobForm, rememberSlice]);

  const sliceInBrowser = useCallback(async (key: string, inputs: SliceInputs) => {
    if (modelFiles.length === 0) return;
    setProgress({ percent: 0, message: "Loading engine" });

    // Boot (or reuse) the engine first so a missing/broken engine fails
    // before a job record exists.
    if (!engineRef.current) engineRef.current = await BrowserEngine.create();
    const engine = engineRef.current;

    // Register the job. The model goes up with it (every job keeps its
    // model so it can be sliced again), or stays in this browser.
    const formData = buildJobForm();
    formData.append("source", "browser");
    if (keepLocal) {
      const local = [];
      for (const f of modelFiles) local.push({ name: f.name, bytes: f.size, sha256: await saveLocalModel(f) });
      formData.append("local_models", JSON.stringify(local));
    } else {
      for (const f of modelFiles) formData.append("model", f);
    }
    const res = await fetch("/api/jobs", { method: "POST", body: formData });
    const job: JobRecord & { error?: string; project_id?: string | null } = await res.json();
    if (!res.ok) throw new Error(job.error ?? `HTTP ${res.status}`);
    if (job.project_id) setProjectChoice(job.project_id);
    setBrowserJobId(job.id);
    // Watch it take shape. Remembered now, as server slices are, so the
    // recent slices list doesn't grow over the view when it's done.
    resetLive();
    void rememberSlice(key, inputs, job.id, job.project_id, "browser", null);
    setSliced({ jobId: job.id, browser: true });
    setView("preview");

    let lastPost = 0;
    const started = performance.now();
    try {
      let options: SliceOptions | undefined;
      if (job.slice_options) {
        const { logo_url, ...rest } = job.slice_options;
        options = { ...rest, logo: logo_url ? await loadLogo(logo_url) : undefined };
      }
      const out = await engine.slice(modelFiles, job.config_json ?? "{}", (percent, message) => {
        setProgress({ percent, message });
        const now = Date.now();
        if (now - lastPost > 750) {
          lastPost = now;
          fetch(`/api/jobs/${job.id}/progress`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ percent, message }),
          })
            .then((r) => {
              // 409: the job was cancelled from the Jobs page.
              if (r.status === 409) engine.cancel();
            })
            .catch(() => {});
        }
      }, options, addLiveFrame);

      setProgress({ percent: 100, message: "Uploading G-code" });
      const upload = new FormData();
      upload.append("gcode", new Blob([out.gcode], { type: "text/plain" }), `${job.id}.gcode`);
      upload.append("print_time_sec", String(out.report.stats.printTimeSec));
      upload.append("filament_used_g", String(out.report.stats.filamentG));
      upload.append("warnings", JSON.stringify(out.report.warnings));
      if (out.package) upload.append("package", new Blob([out.package]), `${job.id}.gcode.3mf`);
      const up = await fetch(`/api/jobs/${job.id}/result`, { method: "POST", body: upload });
      if (!up.ok) {
        const data = await up.json().catch(() => ({}));
        throw new Error(data.error ?? `upload failed (HTTP ${up.status})`);
      }
      const secs = ((performance.now() - started) / 1000).toFixed(1);
      setResult({
        ok: true,
        message: `Sliced in this browser in ${secs}s: ${
          (out.report.plates ?? 1) > 1 ? `${out.report.plates} plates` : `${out.report.stats.layers} layers`
        }, est. ${formatDuration(out.report.stats.printTimeSec)}, ${out.report.stats.filamentG.toFixed(1)} g`,
      });
      const stats = { printTimeSec: out.report.stats.printTimeSec, filamentG: out.report.stats.filamentG, plates: out.report.plates ?? 1 };
      void updateSlice(key, { stats }).then(() => putGcode(job.id, 1, new Blob([out.gcode], { type: "text/plain" })));
      setSliced({ jobId: job.id, gcode: out.gcode, browser: true });
      setView("preview");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === "cancelled") {
        await fetch(`/api/jobs/${job.id}/cancel`, { method: "POST" }).catch(() => {});
      } else {
        await fetch(`/api/jobs/${job.id}/fail`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ error: message }),
        }).catch(() => {});
      }
      throw err;
    } finally {
      setBrowserJobId(null);
    }
  }, [modelFiles, buildJobForm, keepLocal, rememberSlice, resetLive, addLiveFrame]);

  /** Slice the plate, or show the remembered slice of it (unless `fresh`). */
  const handleSlice = useCallback(async (fresh = false) => {
    if (modelFiles.length === 0) return;
    setSlicing(true);
    setResult(null);
    setProgress(null);

    try {
      const inputs = await sliceInputs();
      const key = await sliceKey(inputs);
      if (!fresh && (await showRemembered(key))) return;
      const target = chooseTarget();
      if (target === "browser" && !browserAvailable) {
        throw new Error("The browser engine is not available here; choose Server.");
      }
      if (target === "browser") {
        await sliceInBrowser(key, inputs);
      } else {
        await sliceOnServer(key, inputs);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setResult({ ok: false, message: message === "cancelled" ? "Cancelled" : message });
    } finally {
      setSlicing(false);
      setProgress(null);
    }
  }, [modelFiles, sliceInputs, showRemembered, chooseTarget, browserAvailable, sliceInBrowser, sliceOnServer]);

  // The Preview tab's recent slices: show one, compare, take its settings back.
  const sliceHistory = useMemo(
    () => ({
      entries: sliceEntries,
      compareWith,
      onShow: (jobId: string) => {
        const entry = sliceEntries.find((e) => e.jobId === jobId);
        if (entry) void updateSlice(entry.key, { usedAt: Date.now() });
        if (jobId === compareWith) setCompareWith(null);
        setSliced((s) => (s?.jobId === jobId ? s : { jobId }));
      },
      onCompare: setCompareWith,
      onRestore: (e: SliceEntry) => {
        setSearchParams((p) => {
          p.set("from", e.jobId);
          return p;
        });
        setView("prepare");
      },
    }),
    [sliceEntries, compareWith, setSearchParams],
  );

  const bed = useMemo(() => bedFromConfig(resolvedConfig), [resolvedConfig]);
  const profileValue = (key: string): string | undefined => {
    const v: unknown = resolvedConfig?.[key];
    return Array.isArray(v) ? String(v[0]) : v === undefined || v === null ? undefined : String(v);
  };
  const supportThreshold = Number(profileValue("support_threshold_angle")) || 0;
  const offBed = !!layout && (layout.fit !== "inside" || layout.overlaps);
  const partCount = layout?.plates.reduce((n, p) => n + p.objects.length, 0) ?? 0;
  const plateCount = Math.max(1, layout?.plates.length ?? 1);

  const handleCancelBrowserSlice = useCallback(() => {
    engineRef.current?.cancel();
  }, []);

  return (
    // Saved as a draft: edits here don't keep an update from loading.
    <div className="page slice-page" data-autosave>
      <div className="slice-layout">
        <aside className="object-sidebar" aria-label="Objects and model settings">
          <h3>Objects</h3>
          <div ref={setObjectPanelTarget} />
        </aside>
        <div className="viewer-panel">
          <div className="view-tabs segmented" role="tablist">
            <button role="tab" aria-selected={view === "prepare"} className={view === "prepare" ? "active" : ""} onClick={() => setView("prepare")}>
              Prepare
            </button>
            <button
              role="tab"
              aria-selected={view === "preview"}
              className={view === "preview" ? "active" : ""}
              disabled={!sliced}
              title={sliced ? "The last slice: its layers, warnings, sending it" : "Slice something first"}
              onClick={() => setView("preview")}
            >
              Preview
            </button>
          </div>
          {/* The plate stays mounted under the preview: its parts survive. */}
          <div className="view-pane" hidden={view !== "prepare"}>
            <ModelViewer
              objectPanelTarget={objectPanelTarget}
              objectSettingDefaults={{ ...resolvedConfig, ...jobOverrides }}
              bed={bed}
              onPlateChange={handlePlateChange}
              initial={initialPlate}
              supportThreshold={supportThreshold}
              supportsOn={supports.enabled}
              onSupportCheck={setSupportCheck}
              colors={displayColors}
              filamentCount={slotNames.length}
              onPalette={handlePalette}
              heightMarks={heightChanges.map((h) => ({
                z: h.z,
                plate: h.plate,
                color: h.kind === "filament" ? displayColors[(h.filament ?? 1) - 1] ?? "#ffffff" : "#ffd23f",
              }))}
            />
          </div>
          {sliced && view === "preview" && (
            <div className="view-pane">
              <SliceResult
                key={sliced.jobId}
                jobId={sliced.jobId}
                gcode={sliced.gcode}
                bed={bed}
                onBack={() => setView("prepare")}
                history={sliceHistory}
                local={
                  sliced.browser
                    ? {
                        live: liveSlice,
                        // Done slicing: the G-code goes up, then the preview comes.
                        percent: progress?.percent ?? 100,
                        message: progress?.message ?? "Saving the slice",
                        onCancel: handleCancelBrowserSlice,
                      }
                    : null
                }
              />
            </div>
          )}
        </div>
        <div className="settings-panel">
          <h3>
            <Icon name="profiles" /> Settings
          </h3>
          {reslice && (
            <p className={`hint reslice-note ${reslice.error ? "bad" : ""}`}>
              {reslice.error
                ? `Can't slice ${reslice.name} again: ${reslice.error}`
                : `Slicing ${reslice.name} again: its parts and settings are loaded. Change what you like; it becomes a new job.`}
            </p>
          )}

          <label>
            Printer
            <select
              value={printerId}
              onChange={(e) => handlePrinterChange(e.target.value)}
            >
              <option value="">Any available</option>
              {printers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>

          <div className="machine-row">
            <label>
              Model
              <select
                value={model}
                disabled={!!selectedPrinter}
                onChange={(e) => {
                  setModelChoice(e.target.value);
                  setNozzleChoice("");
                }}
              >
                {selectedPrinter &&
                  !offeredModels.some((m) => m.name === selectedPrinter.machine_profile) && (
                    <option value={selectedPrinter.machine_profile}>
                      {selectedPrinter.machine_profile}
                    </option>
                  )}
                {[...new Set(offeredModels.map((m) => m.vendor_display))].map((vendor) => (
                  <optgroup key={vendor} label={vendor}>
                    {offeredModels
                      .filter((m) => m.vendor_display === vendor)
                      .map((m) => (
                        <option key={m.name} value={m.name}>
                          {m.name}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <label>
              Nozzle
              <select
                value={nozzle}
                disabled={!!selectedPrinter || nozzleOptions.length < 2}
                onChange={(e) => setNozzleChoice(e.target.value)}
              >
                {selectedPrinter && !nozzleOptions.includes(nozzle) && (
                  <option value={nozzle}>{nozzle ? `${nozzle} mm` : "—"}</option>
                )}
                {nozzleOptions.map((n) => (
                  <option key={n} value={n}>
                    {n} mm
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            Build plate
            <select
              value={plate}
              disabled={!!selectedPrinter?.plate_type}
              onChange={(e) => setPlateChoice(e.target.value)}
            >
              {BED_TYPES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {selectedPrinter && (
            <p className="hint">Model, nozzle and plate come from the selected printer.</p>
          )}

          <label>
            Print Quality
            <select
              value={process}
              onChange={(e) => setProcess(e.target.value)}
              disabled={!resolvedMachine}
            >
              {processes.length === 0 ? (
                <option>
                  {resolvedMachine
                    ? "Loading..."
                    : printers.length === 0
                      ? "Add a printer first"
                      : "Select printer first"}
                </option>
              ) : (
                processes.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.name}
                  </option>
                ))
              )}
            </select>
          </label>

          <label>
            Material
            <select
              value={materialFilter}
              onChange={(e) => handleMaterialChange(e.target.value)}
              disabled={!resolvedMachine}
            >
              {materialTypes.length === 0 ? (
                <option>
                  {resolvedMachine
                    ? "Loading..."
                    : printers.length === 0
                      ? "Add a printer first"
                      : "Select printer first"}
                </option>
              ) : (
                <>
                  <option value="">All materials</option>
                  {materialTypes.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </>
              )}
            </select>
          </label>

          {availableVariants.length > 1 && (
            <label>
              Variant
              <select
                value={variantFilter}
                onChange={(e) => handleVariantChange(e.target.value)}
              >
                {availableVariants.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label>
            Filament
            <select
              value={filament}
              onChange={(e) => setFilament(e.target.value)}
              disabled={!resolvedMachine}
            >
              {filteredFilaments.length === 0 ? (
                <option>
                  {resolvedMachine
                    ? "Loading..."
                    : printers.length === 0
                      ? "Add a printer first"
                      : "Select printer first"}
                </option>
              ) : (
                filteredFilaments.map((f) => (
                  <option key={f.name} value={f.name}>
                    {filamentDisplayName(f.name)}
                  </option>
                ))
              )}
            </select>
          </label>

          <div className="filament-slots" aria-label="The model's filaments">
            <div className="filament-slot">
              <span className="filament-slot-number">1</span>
              <input
                type="color"
                value={displayColors[0]}
                onChange={(e) => setFirstColor(e.target.value.toUpperCase())}
                title={firstColor ? "Filament 1's colour" : "Filament 1's colour (the profile's until you pick one)"}
                disabled={!resolvedMachine}
              />
              <span className="filament-slot-name">{filament ? filamentDisplayName(filament) : "—"}</span>
            </div>
            {slots.map((slot, i) => {
              const n = i + 2;
              const used = (layout?.filaments ?? 1) >= n;
              return (
                <div className="filament-slot" key={i}>
                  <span className="filament-slot-number">{n}</span>
                  <input
                    type="color"
                    value={displayColors[i + 1]}
                    onChange={(e) =>
                      setSlots((all) => all.map((x, j) => (j === i ? { ...x, color: e.target.value.toUpperCase() } : x)))
                    }
                    title={`Filament ${n}'s colour`}
                  />
                  <select
                    value={slot.name}
                    onChange={(e) => setSlots((all) => all.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                    aria-label={`Filament ${n}`}
                  >
                    {!filaments.some((f) => f.name === slot.name) && <option value={slot.name}>{filamentDisplayName(slot.name)}</option>}
                    {filaments.map((f) => (
                      <option key={f.name} value={f.name}>
                        {filamentDisplayName(f.name)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn-sm btn-ghost"
                    disabled={used || i !== slots.length - 1}
                    onClick={() => setSlots((all) => all.slice(0, -1))}
                    title={
                      used
                        ? `A model on the plate prints with filament ${n}`
                        : i !== slots.length - 1
                          ? "Remove the last filament first"
                          : `Remove filament ${n}`
                    }
                  >
                    Remove
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              className="btn-sm"
              disabled={!filament}
              onClick={() => setSlots((all) => [...all, { name: filament, color: "" }])}
              title="Another filament for the model: pick it for a part, or paint with it"
            >
              + Filament
            </button>
          </div>

          <div className="filament-slots" aria-label="Changes by height">
            {heightChanges.length > 0 && <span className="filament-slot-name">Changes by height</span>}
            {heightChanges.map((h, i) => (
              <div className="filament-slot" key={i}>
                <input
                  type="number"
                  className="height-change-z"
                  min={0}
                  step={layerStep}
                  defaultValue={h.z}
                  key={`${i}:${h.z}`}
                  aria-label="Height (mm)"
                  title="From the first layer at or above this height (mm)"
                  onBlur={(e) => {
                    const z = snapToLayer(Number(e.target.value));
                    if (z > 0) setHeightChanges((all) => all.map((x, j) => (j === i ? { ...x, z } : x)).sort((a, b) => a.z - b.z));
                  }}
                  onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                />
                <span className="placement-unit">mm</span>
                <select
                  value={h.kind === "filament" ? `f${h.filament ?? 1}` : h.kind}
                  aria-label="What happens there"
                  onChange={(e) => {
                    const v = e.target.value;
                    const next: HeightChange =
                      v === "pause" || v === "swap"
                        ? { z: h.z, kind: v, ...(h.plate ? { plate: h.plate } : {}) }
                        : { z: h.z, kind: "filament", filament: Number(v.slice(1)), ...(h.plate ? { plate: h.plate } : {}) };
                    setHeightChanges((all) => all.map((x, j) => (j === i ? next : x)));
                  }}
                >
                  {slotNames.map((_, f) => (
                    <option key={f} value={`f${f + 1}`}>
                      Filament {f + 1}
                    </option>
                  ))}
                  <option value="pause">Pause</option>
                  <option value="swap">Swap the spool</option>
                </select>
                {(plateCount > 1 || h.plate) && (
                  <select
                    value={h.plate ?? 0}
                    aria-label="On which plate"
                    title={h.plate && h.plate > plateCount ? "That plate is gone: pick another" : "On every plate, or just one"}
                    aria-invalid={Boolean(h.plate && h.plate > plateCount)}
                    onChange={(e) => {
                      const plate = Number(e.target.value);
                      setHeightChanges((all) =>
                        all.map((x, j) => {
                          if (j !== i) return x;
                          const { plate: _, ...rest } = x;
                          void _;
                          return plate ? { ...rest, plate } : rest;
                        }),
                      );
                    }}
                  >
                    <option value={0}>Every plate</option>
                    {Array.from({ length: Math.max(plateCount, h.plate ?? 0) }, (_, p) => (
                      <option key={p} value={p + 1}>
                        Plate {p + 1}
                        {p + 1 > plateCount ? " (gone)" : ""}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  className="btn-sm btn-ghost"
                  onClick={() => setHeightChanges((all) => all.filter((_, j) => j !== i))}
                  title="Remove this change"
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              type="button"
              className="btn-sm"
              disabled={!filament}
              onClick={() =>
                setHeightChanges((all) =>
                  [
                    ...all,
                    slotNames.length > 1
                      ? { z: snapToLayer((all.at(-1)?.z ?? 0) + 5), kind: "filament" as const, filament: 2 }
                      : { z: snapToLayer((all.at(-1)?.z ?? 0) + 5), kind: "swap" as const },
                  ].sort((a, b) => a.z - b.z),
                )
              }
              title="From a height on: another filament, a pause, or a spool swap (on every plate, or one)"
            >
              + Change by height
            </button>
          </div>

          <label>
            Color
            <input
              type="text"
              value={color}
              onChange={(e) => setColor(e.target.value)}
              placeholder="Any / not specified"
              disabled={!resolvedMachine}
            />
          </label>

          <SupportsPanel
            settings={supports}
            onSettings={setSupports}
            materials={supportMaterials}
            onMaterials={(value) => setMaterialsChoice({ part: filament, value })}
            part={partFilament}
            filaments={filaments}
            profileType={profileValue("support_type")}
            profileBuildPlateOnly={profileValue("support_on_build_plate_only") === "1"}
            loaded={loadedMaterials}
            multiMaterial={multiMaterial}
            check={supportCheck}
            disabled={!resolvedMachine || slicing}
          />

          {nozzlePlan && <NozzlePlanView plan={nozzlePlan} filaments={supportPlan.filaments} />}

          <OverridesPanel
            resolvedConfig={resolvedConfig}
            overrides={overrides}
            onChange={setOverrides}
            disabled={!resolvedMachine}
            processName={process}
            filamentName={filament}
            hiddenKeys={SUPPORT_KEYS}
          />

          <label>
            Routing
            <select
              value={routing}
              onChange={(e) => setRouting(e.target.value)}
            >
              <option value="auto">Auto-assign printer</option>
              <option value="lock">Lock to selected printer</option>
            </select>
          </label>

          <label>
            Group
            <select
              value={groupId}
              onChange={(e) => {
                setGroupChoice(e.target.value);
                localStorage.setItem(GROUP_KEY, e.target.value);
              }}
              disabled={slicing}
            >
              <option value="">Personal (only you and admins see it)</option>
              {chargeable.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.path}
                </option>
              ))}
            </select>
          </label>

          <label>
            Project
            <select value={projectChoice} onChange={(e) => setProjectChoice(e.target.value)} disabled={slicing}>
              <option value="">None</option>
              <option value="new">New project…</option>
              {projects?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              {projectChoice && projectChoice !== "new" && projects && !projects.some((p) => p.id === projectChoice) && (
                <option value={projectChoice}>(a project you can't add to)</option>
              )}
            </select>
            {projectChoice === "new" && (
              <input
                placeholder="Project name"
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                maxLength={200}
                disabled={slicing}
                aria-label="New project's name"
              />
            )}
            {projectChoice && (
              <span className="hint">Each model becomes one of the project's parts, as many as are on the plates.</span>
            )}
          </label>

          <label>
            Compute
            <select
              value={compute}
              onChange={(e) => setCompute(e.target.value as ComputeMode)}
              disabled={slicing}
            >
              <option value="auto">Auto (this browser when the server is busy)</option>
              <option value="server">Server</option>
              <option value="browser" disabled={!browserAvailable}>
                This browser{browserAvailable ? "" : " (unavailable)"}
              </option>
            </select>
          </label>
          <p className="hint compute-status">
            {engineStatusText}
            {serverStatus && (
              <>
                {" "}
                Server: {serverStatus.server_active_jobs === 0
                  ? "idle"
                  : `${serverStatus.server_active_jobs} active job${serverStatus.server_active_jobs === 1 ? "" : "s"}`}
                {compute === "auto" && (
                  <> → will slice {chooseTarget() === "browser" ? "in this browser" : "on the server"}.</>
                )}
              </>
            )}
          </p>
          {compute !== "server" && (
            <label className="check-row">
              <input
                type="checkbox"
                checked={keepLocal}
                disabled={slicing}
                onChange={(e) => {
                  setKeepLocal(e.target.checked);
                  localStorage.setItem(KEEP_LOCAL_KEY, e.target.checked ? "1" : "0");
                }}
              />
              Keep the model on this device only
            </label>
          )}
          {compute !== "server" && keepLocal && (
            <p className="hint">
              Browser slices keep the model in this browser; the job is tagged local and can be
              sliced again only here. Server slices always upload it.
            </p>
          )}

          {layout && (
            <div className="model-info">
              <p>
                {modelFiles.length === 1 ? modelFiles[0].name : `${modelFiles.length} models`}
                {partCount > 1 && ` · ${partCount} parts`}
                {layout.plates.length > 1 && ` on ${layout.plates.length} plates`}
              </p>
              <p className="hint">
                {(modelFiles.reduce((sum, f) => sum + f.size, 0) / 1024 / 1024).toFixed(1)} MB
              </p>
            </div>
          )}

          {progress && (
            <div className="slice-progress">
              <div className="progress-bar">
                <div className="progress-fill" style={{ width: `${progress.percent}%` }} />
              </div>
              <p className="hint">
                {progress.percent}% · {progress.message}
                {browserJobId && (
                  <>
                    {" "}
                    <button className="btn-sm" onClick={handleCancelBrowserSlice}>
                      Cancel
                    </button>
                  </>
                )}
              </p>
            </div>
          )}

          <button
            className="btn-primary slice-button"
            disabled={modelFiles.length === 0 || slicing || offBed}
            onClick={() => void handleSlice()}
          >
            {slicing ? <span className="spinner" aria-hidden="true" /> : <Icon name={sameSlice ? "layers" : "slice"} />}
            {slicing ? (progress ? "Slicing in browser…" : "Submitting…") : sameSlice ? "Show slice" : "Slice"}
          </button>
          {sameSlice && !slicing && !offBed && (
            <p className="hint slice-again">
              Sliced at {sliceTime(sameSlice.createdAt)} with exactly these settings: Show slice opens it without slicing again.{" "}
              <button className="btn-sm" onClick={() => void handleSlice(true)}>
                Slice again anyway
              </button>
            </p>
          )}
          {offBed && (
            <p className="hint" style={{ marginTop: "0.5rem", color: "var(--error)" }}>
              {layout?.overlaps && layout.fit === "inside"
                ? "Move the parts apart (or Arrange them) to slice them."
                : "Move the parts inside the build plate to slice them."}
            </p>
          )}

          {result && (
            <p
              className="hint"
              style={{
                marginTop: "0.5rem",
                color: result.ok ? "var(--success)" : "var(--error)",
              }}
            >
              {result.message}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
