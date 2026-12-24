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
import { SLICER_DEFAULTS } from "../slicerDefaults";
import {
  BrowserEngine,
  browserSupportsEngine,
  canRunThreaded,
  loadManifest,
  pickVariant,
} from "../engine/client";
import type { EngineManifest, PlateLayout, SliceOptions } from "../engine/types";
import { errorText, useJson } from "../api";
import type { Project } from "../projects";
import { BED_TYPES, loadedTrays, slotLabel, type NozzlePlan, type PrinterStatus } from "../printers";
import {
  currentTarget,
  isOpen,
  soleTarget,
  targetGroups,
  targetPhrase,
  typeGroups,
  withAccess,
  type MyPrinterAccess,
  type Target,
  type TargetPrinter,
} from "../printTargets";
import TargetPicker from "../components/TargetPicker";
import FilamentPicker, { type FilamentPick } from "../components/FilamentPicker";
import {
  filamentDisplayName,
  filamentNotes,
  loadedSpools,
  printerSpools,
  type FilamentNote,
  type PrinterSpools,
} from "../filaments";
import { mapFilament, mapProcess, qualityOptions, retargetChanges, type RetargetChange } from "../retarget";
import {
  Button,
  Disclosure,
  DisclosurePanel,
  Group,
  Heading,
  Input,
  NumberField,
  TextField,
} from "react-aria-components";
import { CheckField, Chips, Choice, ColorButton, SelectField } from "../components/Choice";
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
/** The last "Print on" chosen in this browser (printTargets.ts `Target`). */
const TARGET_KEY = "farmslicer.slice.target";

/** The last target chosen in this browser, if it's still there and open to this account. */
function lastTarget(printers: TargetPrinter[]): Target | null {
  let t: Target | null;
  try {
    t = JSON.parse(localStorage.getItem(TARGET_KEY) ?? "null") as Target | null;
  } catch {
    return null;
  }
  if (t?.kind === "printer" && printers.some((p) => p.id === t.id && isOpen(p))) return t;
  if (t?.kind === "type" && typeGroups(printers).some((g) => g.model === t.model && g.nozzle === t.nozzle)) return t;
  return null;
}

/** Changes are saved to the tab's draft once they settle for this long. */
const DRAFT_SAVE_MS = 800;

/** What the page keeps in its draft (sliceDraft.ts): its choices, not what it loads. */
/** A filament for the model beyond the first (multi-colour). */
interface FilamentSlot {
  /** Its profile. */
  name: string;
  /** `#RRGGBB`, or "" for the profile's own. */
  color: string;
  /** The loaded spool it was picked from, on a chosen printer. */
  spool?: SpoolRef;
}

/** A spool on a printer: the printer and its tray's slot number. */
interface SpoolRef {
  printerId: string;
  slot: number;
}

interface SliceSettings {
  printerId: string;
  /** No printer, but any of the model and nozzle (printTargets.ts). */
  anyOfType?: boolean;
  modelChoice: string;
  nozzleChoice: string;
  plateChoice: string;
  process: string;
  filament: string;
  overrides: Record<string, string>;
  supports: SupportSettings;
  materialsChoice: { part: string; value: SupportMaterials } | null;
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
  firstSpool?: SpoolRef | null;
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
  /** The printer reports its nozzle itself (src/equipment.rs). */
  nozzle_reported: boolean;
  /** This account may change its plate (and nozzle, unless reported). */
  can_set_equipment: boolean;
  /** What its protocol can do (src/printer/mod.rs `Capabilities`). */
  capabilities?: { filament_mapping?: boolean };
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

/** What the page has picked that is named per machine. */
interface Picks {
  process: string;
  filament: string;
  firstColor: string;
  firstSpool: SpoolRef | null;
  slots: FilamentSlot[];
  materials: { part: string; value: SupportMaterials } | null;
}

/**
 * The picks on another machine's profiles (retarget.ts): the same names
 * where it has them, else their twins, taking a spool `spools` have
 * loaded where the material matches (`preferLoaded`: even over keeping a
 * profile this machine has). A spool on `printerId` sets its colour and
 * tray. The first filament always gets one (the page's default).
 */
function mapPicks(
  picks: Picks,
  processes: ProfileEntry[],
  filaments: ProfileEntry[],
  spools: PrinterSpools[],
  printerId: string | null,
  maker: string,
  preferLoaded: boolean,
): Picks {
  const loaded = loadedSpools(spools, filaments, maker);
  const one = (name: string, color: string, spool: SpoolRef | null) => {
    const m = mapFilament(name, filaments, loaded, maker, preferLoaded);
    if (!m) return { name, color, spool };
    const place = printerId ? m.spool?.places.find((x) => x.printer.id === printerId) : undefined;
    if (place && m.spool)
      return {
        name: m.name,
        color: m.spool.color ? m.spool.color.toUpperCase() : color,
        spool: { printerId: place.printer.id, slot: place.tray.slot },
      };
    // The same profile and no spool of it: as it was.
    if (m.name === name) return { name, color, spool };
    return { name: m.name, color, spool: null };
  };
  const first = one(picks.filament, picks.firstColor, picks.firstSpool);
  const slots = picks.slots.map((x) => {
    if (!x.name) return x;
    const r = one(x.name, x.color, x.spool ?? null);
    return { name: r.name, color: r.color, spool: r.spool ?? undefined };
  });
  // A support choice made for this part follows it.
  let materials = picks.materials;
  if (materials && materials.part === picks.filament) {
    const v = materials.value;
    const twin = (name: string) => (name ? (mapFilament(name, filaments, [], maker)?.name ?? name) : name);
    materials = {
      part: first.name,
      value: v.mode === "separate" ? { mode: "separate", interface: twin(v.interface), base: twin(v.base) } : v,
    };
  }
  return {
    process: mapProcess(picks.process, processes) ?? picks.process,
    filament: first.name,
    firstColor: first.color,
    firstSpool: first.spool,
    slots,
    materials,
  };
}

type MachineLists = { processes: ProfileEntry[]; filaments: ProfileEntry[] };
const NO_LISTS: MachineLists = { processes: [], filaments: [] };

const getProfiles = async (kind: "processes" | "filaments", machine: string): Promise<ProfileEntry[]> => {
  const r = await fetch(`/api/profiles/${kind}?machine=${encodeURIComponent(machine)}`);
  if (!r.ok) throw new Error(`${kind} for ${machine}: HTTP ${r.status}`);
  return r.json();
};

/** Overrides the Supports section owns (More settings leaves them out). */
const SUPPORT_KEYS = [
  "enable_support",
  "support_type",
  "support_on_build_plate_only",
  "support_filament",
  "support_interface_filament",
];

/** What a filament note says (the Switch button follows "elsewhere"). */
function noteText(note: FilamentNote): string {
  switch (note.kind) {
    case "elsewhere":
      return `${note.material} isn't loaded on ${note.printer}. ${note.others[0].name} has it.`;
    case "nowhere":
      return `${note.material} isn't loaded on ${note.target}: someone will need to load it before printing.`;
    case "support":
      return `${note.material} for the supports isn't loaded on ${note.target}: load it, or print the supports in the part's filament (Supports).`;
    case "split":
      return `No single ${note.model} has all of these loaded together.`;
    case "too-many":
      return `${note.printer} holds ${note.positions} spool${note.positions === 1 ? "" : "s"}; this uses ${note.needed}.`;
  }
}

export default function SlicePage() {
  // What's on the plate (the viewer's): model files, parts, whether they fit.
  const [layout, setLayout] = useState<PlateState | null>(null);
  const modelFiles = useMemo(() => layout?.files ?? [], [layout]);
  const [slicing, setSlicing] = useState(false);
  const [farmPrinters, setPrinters] = useState<Printer[]>([]);
  // Which of them this account may print on, shown before slicing.
  const access = useJson<{ printers: MyPrinterAccess[] }>("/api/printer-access/mine");
  const myAccess = access.data?.printers;
  const printers = useMemo(() => withAccess(farmPrinters, myAccess), [farmPrinters, myAccess]);
  const [printersLoaded, setPrintersLoaded] = useState(false);
  // The last machine's profile lists (shown only while there is a machine).
  const [machineLists, setMachineLists] = useState<MachineLists>(NO_LISTS);
  const [printerId, setPrinterId] = useState("");
  // With no printer: whether "any printer of this model and nozzle" was chosen
  // (else no particular printer).
  const [anyOfType, setAnyOfType] = useState(false);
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
  const [firstSpool, setFirstSpool] = useState<SpoolRef | null>(null);
  // From a height on: another filament, a pause, a spool swap.
  const [heightChanges, setHeightChanges] = useState<HeightChange[]>([]);
  const filamentRef = useRef(filament);
  useEffect(() => {
    filamentRef.current = filament;
  });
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
  // The spools picked for the last slice on its printer (SendDialog `preferTrays`).
  const [slicedTrays, setSlicedTrays] = useState<(number | null)[] | undefined>(undefined);
  const [view, setView] = useState<"prepare" | "preview">("prepare");
  // The settings panel's tabs; the 3D view fills in the Objects one.
  const [settingsTab, setSettingsTab] = useState<"print" | "objects">("print");
  const [objectPanel, setObjectPanel] = useState<HTMLElement | null>(null);
  // The slices this browser remembers (sliceCache.ts), and the one the
  // slice on screen is compared with.
  const sliceEntries = useSliceHistory();
  const [compareWith, setCompareWith] = useState<string | null>(null);
  const statuses = useJson<PrinterStatus[]>("/api/printers/status").data;
  // What the page chose by itself (for the defaults-changed report).
  const proposedPicks = useRef<{ process?: string; filament?: string }>({});
  // The last resolved profile (shown only while there is one to resolve).
  const [loadedConfig, setLoadedConfig] = useState<Record<string, string> | null>(null);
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
  // More settings: closed until opened (its line says what's set inside).
  const [moreOpen, setMoreOpen] = useState(false);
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
  // Slicing it again for another printer (SendDialog's "Slice for X":
  // ?from=<job>&printer=<id>[&go=1]). `printer` is applied once and dropped
  // from the URL; `go` slices once everything has loaded, then goes too.
  const toPrinter = searchParams.get("printer");
  const go = searchParams.get("go") === "1";
  const [retargetNote, setRetargetNote] = useState<{ printer: string; changes: RetargetChange[] } | null>(null);
  // The ?from= job and what it was made for: a slice of it for another
  // printer or machine records it (`retargeted_from`).
  const [source, setSource] = useState<{ jobId: string; printerId: string | null; machine: string } | null>(null);
  // The machine whose profile lists are loaded.
  const [listsFor, setListsFor] = useState("");
  // The plate on the page when a re-target started loading its own.
  const [goFrom, setGoFrom] = useState<{ layout: PlateState | null } | null>(null);
  const layoutRef = useRef<PlateState | null>(null);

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
        if (s.anyOfType !== undefined) setAnyOfType(s.anyOfType);
        if (s.modelChoice !== undefined) setModelChoice(s.modelChoice);
        if (s.nozzleChoice !== undefined) setNozzleChoice(s.nozzleChoice);
        if (s.plateChoice !== undefined) setPlateChoice(s.plateChoice);
        if (s.process) setProcess(s.process);
        if (s.filament) setFilament(s.filament);
        if (s.overrides) setOverrides(s.overrides);
        if (s.supports) setSupports(s.supports);
        if (s.materialsChoice !== undefined) setMaterialsChoice(s.materialsChoice);
        if (s.slots) setSlots(s.slots);
        if (s.firstColor !== undefined) setFirstColor(s.firstColor);
        if (s.firstSpool !== undefined) setFirstSpool(s.firstSpool);
        if (s.heightChanges) setHeightChanges(s.heightChanges);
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
    // oxlint-disable-next-line react/exhaustive-deps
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
    anyOfType,
    modelChoice,
    nozzleChoice,
    plateChoice,
    process,
    filament,
    overrides,
    supports,
    materialsChoice,
    slots,
    firstColor,
    firstSpool,
    heightChanges,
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
    if (loadedFrom === fromJob && !toPrinter) return;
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
      const to = toPrinter ? printers.find((p) => p.id === toPrinter) : undefined;
      if (toPrinter && !to) throw new Error("the printer to slice it for isn't there any more");
      setSource({ jobId: fromJob, printerId: inputs?.printer_id ?? null, machine: inputs?.machine ?? "" });
      if (inputs) {
        const printer = to ?? printers.find((p) => p.id === inputs.printer_id);
        setPrinterId(printer ? printer.id : "");
        const owner = machineModels.find((m) => Object.values(m.variants).includes(inputs.machine));
        const ownNozzle = owner ? (Object.entries(owner.variants).find(([, v]) => v === inputs.machine)?.[0] ?? "") : "";
        if (owner) {
          setModelChoice(owner.name);
          setNozzleChoice(ownNozzle);
        }
        // No printer: any of its model and nozzle, when the farm has several.
        setAnyOfType(
          !printer && !!owner && typeGroups(printers).some((g) => g.model === owner.name && g.nozzle === ownNozzle),
        );
        if (inputs.bed_type) setPlateChoice(inputs.bed_type);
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
      // The model's filaments: all but those only supports used.
      if (inputs) {
        const supportOnly = new Set(
          [saved.support_interface_filament, saved.support_filament].map(Number).filter((n) => n > 1),
        );
        let picks: Picks = {
          process: inputs.process,
          filament: inputs.filaments[0] ?? "",
          firstColor: inputs.colours?.[0] ?? "",
          firstSpool: null,
          slots: inputs.filaments
            .map((name, i) => ({ name, color: inputs.colours?.[i] ?? "" }))
            .filter((_, i) => i > 0 && !supportOnly.has(i + 1)),
          materials: inputs.filaments[0]
            ? { part: inputs.filaments[0], value: materialsFromJob(inputs.filaments, saved) }
            : null,
        };
        // For another printer: its profiles, and its spools where they match.
        if (to) {
          const machine = printerProfile(to, machineModels);
          const vendor = machineModels.find((m) => m.name === to.machine_profile)?.vendor_display ?? "";
          const [procs, fils, sts] = await Promise.all([
            getProfiles("processes", machine),
            getProfiles("filaments", machine),
            fetch("/api/printers/status").then((r) => {
              if (!r.ok) throw new Error(`printer statuses: HTTP ${r.status}`);
              return r.json() as Promise<PrinterStatus[]>;
            }),
          ]);
          if (stale) return;
          const mapped = mapPicks(picks, procs, fils, printerSpools([to], sts), to.id, vendor.split(" ")[0] ?? "", true);
          const names = (x: Picks) => ({ process: x.process, filaments: [x.filament, ...x.slots.map((y) => y.name)] });
          setRetargetNote({ printer: to.name, changes: retargetChanges(names(picks), names(mapped)) });
          picks = mapped;
        } else setRetargetNote(null);
        if (picks.process) setProcess(picks.process);
        if (picks.filament) setFilament(picks.filament);
        setFirstColor(picks.firstColor);
        setFirstSpool(picks.firstSpool);
        setSlots(picks.slots);
        setMaterialsChoice(picks.materials);
        setHeightChanges(inputs.height_changes ?? []);
      }
      setOverrides(Object.fromEntries(Object.entries(saved).filter(([k]) => !SUPPORT_KEYS.includes(k))));
      setInitialPlate({
        key: to ? `${fromJob}>${to.id}` : fromJob,
        files,
        plates: job.plates ?? (job.plate ? [job.plate] : null),
      });
      setLoadedFrom(fromJob);
      if (to) {
        setGoFrom({ layout: layoutRef.current });
        setSliced(null);
        setView("prepare");
        setSearchParams(
          (prev) => {
            const next = new URLSearchParams(prev);
            next.delete("printer");
            return next;
          },
          { replace: true },
        );
      }
    })().catch((err) => {
      if (!stale) setReslice((r) => ({ name: r?.name ?? "this job", error: err instanceof Error ? err.message : String(err) }));
    });
    return () => {
      stale = true;
    };
    // Load once per job; the setters and lists it reads are settled by then.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [fromJob, toPrinter, printersLoaded, machineModelsLoaded, draftLoaded, loadedFrom]);

  const engineVariant = engineManifest ? pickVariant(engineManifest) : null;
  const browserAvailable =
    browserSupportsEngine() &&
    engineVariant !== null &&
    (engineVariant !== "mt" || canRunThreaded());

  const engineStatusText = useMemo(() => {
    if (engineManifest === undefined) return "Checking for a browser engine…";
    if (engineManifest === null) return "Browser slicing isn't set up here.";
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
  // What the page goes by: the printers open to this account, and the chosen one.
  const usablePrinters = useMemo(() => printers.filter((p) => isOpen(p) || p.id === printerId), [printers, printerId]);
  // A chosen printer is the one it prints on; otherwise any that fits.
  const routing = selectedPrinter ? "lock" : "auto";
  // No model chosen: the farm's most common printer.
  const model =
    selectedPrinter?.machine_profile ?? (modelChoice || targetGroups(usablePrinters)[0]?.model || offeredModels[0]?.name || "");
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

  const target = currentTarget(printerId, anyOfType, model, nozzle);
  const forWhom = targetPhrase(target, printers, model);

  // Nothing chosen in this tab yet: the farm's only kind of printer, else
  // the last target chosen here (when it still exists). Once per page, as
  // soon as the printers and the tab's draft are in (set while rendering:
  // https://react.dev/learn/you-might-not-need-an-effect#adjusting-some-state-when-a-prop-changes).
  const [autoPicked, setAutoPicked] = useState(false);
  if (!autoPicked && printersLoaded && (myAccess || access.error) && draftLoaded) {
    setAutoPicked(true);
    if (!fromJob && !printerId && !anyOfType) {
      const pick = soleTarget(printers) ?? lastTarget(printers);
      if (pick?.kind === "printer") setPrinterId(pick.id);
      else if (pick?.kind === "type") {
        setAnyOfType(true);
        setModelChoice(pick.model);
        setNozzleChoice(pick.nozzle);
      }
    }
  }

  // Build plate: the chosen printer's, else what most of the farm's printers
  // of this model carry, else textured PEI (what Bambu printers ship with).
  const plateCounts = new Map<string, number>();
  for (const p of usablePrinters)
    if (p.machine_profile === model && p.plate_type) plateCounts.set(p.plate_type, (plateCounts.get(p.plate_type) ?? 0) + 1);
  const defaultPlate = [...plateCounts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "Textured PEI Plate";
  const plate = selectedPrinter?.plate_type || plateChoice || defaultPlate;
  // The machine's maker, for default filaments ("Bambu" for Bambu Lab).
  const maker = (modelInfo?.vendor_display ?? "").split(" ")[0] ?? "";

  // The printers this job may go to, and what they have loaded.
  const targetStatuses = useMemo(() => {
    const all = statuses ?? [];
    if (selectedPrinter) return all.filter((st) => st.printer_id === selectedPrinter.id);
    const ofModel = new Set(usablePrinters.filter((p) => p.machine_profile === model).map((p) => p.id));
    return all.filter((st) => ofModel.has(st.printer_id));
  }, [statuses, selectedPrinter, usablePrinters, model]);
  const loadedMaterials = useMemo(
    () => new Set(targetStatuses.flatMap((st) => loadedTrays(st)).map((t) => (t.material ?? "").toUpperCase())),
    [targetStatuses],
  );
  // An AMS on any of them (no status yet: Bambu printers usually have one).
  const multiMaterial =
    targetStatuses.length > 0 ? targetStatuses.some((st) => st.ams.length > 0) : model.startsWith("Bambu Lab");
  // The machine profile to slice with
  const resolvedMachine = selectedPrinter
    ? printerProfile(selectedPrinter, machineModels)
    : (modelInfo?.variants[nozzle] ?? "");
  const { processes, filaments } = resolvedMachine ? machineLists : NO_LISTS;
  const resolvedConfig = resolvedMachine && process && filament ? loadedConfig : null;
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
  // The overrides the job goes out with: More settings plus Supports.
  const jobOverrides = useMemo(() => {
    const o: Record<string, string> = { ...overrides, enable_support: supports.enabled ? "1" : "0" };
    if (supports.type) o.support_type = supports.type;
    if (supports.buildPlateOnly !== null) o.support_on_build_plate_only = supports.buildPlateOnly ? "1" : "0";
    if (supports.enabled) Object.assign(o, supportPlan.overrides);
    return o;
  }, [overrides, supports, supportPlan]);
  /** Every setting the job slices with, for the models to differ from. */
  const printSettings = useMemo(
    () => (resolvedConfig ? { ...SLICER_DEFAULTS, ...resolvedConfig, ...jobOverrides } : null),
    [resolvedConfig, jobOverrides],
  );

  // Heights snap to the layers: the first layer, then layer_height each.
  const layerStep = Number(jobOverrides.layer_height ?? resolvedConfig?.layer_height ?? 0.2) || 0.2;
  const firstLayer = Number(resolvedConfig?.initial_layer_print_height ?? layerStep) || layerStep;
  const snapToLayer = (z: number) => {
    if (!(z > 0)) return 0;
    const k = Math.max(0, Math.round((z - firstLayer) / layerStep));
    return Math.round((firstLayer + k * layerStep) * 1000) / 1000;
  };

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

  // Keep the process and filament: when the printer's machine differs, the
  // profile reload below replaces choices that don't fit it. Clearing them
  // here left them empty when the machine stayed the same (the reload never
  // ran), and the job went out with no profiles.
  const [equipmentError, setEquipmentError] = useState("");
  const handleTargetChange = (t: Target) => {
    setEquipmentError("");
    localStorage.setItem(TARGET_KEY, JSON.stringify(t));
    if (t.kind === "printer") {
      setPrinterId(t.id);
      setAnyOfType(false);
      return;
    }
    setPrinterId("");
    setAnyOfType(t.kind === "type");
    // No particular printer keeps the model and nozzle it was slicing for.
    setModelChoice(t.kind === "type" ? t.model : model);
    setNozzleChoice(t.kind === "type" ? t.nozzle : nozzle);
  };

  // What the target has loaded (filaments.ts), for the filament list.
  const farmSpools = useMemo(() => printerSpools(usablePrinters, statuses ?? []), [usablePrinters, statuses]);
  const targetSpools = useMemo(() => {
    if (target.kind === "printer") return farmSpools.filter((p) => p.printer.id === target.id);
    if (target.kind === "type")
      return farmSpools.filter((p) => p.printer.machine_profile === target.model && p.printer.nozzle_diameter === target.nozzle);
    return [];
  }, [farmSpools, target.kind, printerId, model, nozzle]); // oxlint-disable-line react/exhaustive-deps
  const targetLoaded = useMemo(() => loadedSpools(targetSpools, filaments, maker), [targetSpools, filaments, maker]);
  const loadedTitle = selectedPrinter
    ? `Loaded on ${selectedPrinter.name}`
    : target.kind === "type"
      ? `Loaded on ${model} printers`
      : "";
  const loadedNote = !selectedPrinter
    ? undefined
    : selectedPrinter.capabilities?.filament_mapping === false
      ? `${selectedPrinter.name} doesn't report its spools: pick the filament you'll load.`
      : !targetSpools[0]?.reports
        ? `${selectedPrinter.name} isn't connected, so what it has loaded isn't known.`
        : undefined;
  const filamentNoteList = useMemo(() => {
    const job = supportPlan.filaments.flatMap((name) => filaments.filter((f) => f.name === name).slice(0, 1));
    return filamentNotes(job, supportPlan.slots, targetSpools, farmSpools, forWhom, model);
  }, [supportPlan, filaments, targetSpools, farmSpools, forWhom, model]);

  /** Under a filament's name: the tray it came from on this printer, else its material. */
  const slotDetail = (name: string, spool: SpoolRef | null): string => {
    if (spool && spool.printerId === printerId) {
      const tray = targetSpools[0]?.trays.find((t) => t.slot === spool.slot);
      if (tray) return `${slotLabel(tray)} on ${selectedPrinter?.name ?? "this printer"}`;
    }
    const f = filaments.find((x) => x.name === name);
    return f?.tray_material ?? f?.material ?? "";
  };

  /** Filament `i` (0-based) becomes the pick: a loaded spool sets its colour too. */
  const pickFilament = (i: number, pick: FilamentPick) => {
    const place = selectedPrinter ? pick.spool?.places.find((p) => p.printer.id === selectedPrinter.id) : undefined;
    const spool = place ? { printerId: place.printer.id, slot: place.tray.slot } : undefined;
    const color = pick.color ? pick.color.toUpperCase() : "";
    if (i === 0) {
      setFilament(pick.name);
      setFirstColor(color);
      setFirstSpool(spool ?? null);
    } else {
      setSlots((all) => all.map((x, j) => (j === i - 1 ? { name: pick.name, color, spool } : x)));
    }
  };

  // Someone swapped the selected printer's plate or nozzle: record it on
  // the printer (POST /api/printers/{id}/equipment), for everyone.
  const saveEquipment = async (change: { plate_type?: string; nozzle_diameter?: string }) => {
    if (!selectedPrinter) return;
    setEquipmentError("");
    try {
      const res = await fetch(`/api/printers/${selectedPrinter.id}/equipment`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(change),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
      const updated = body as Printer;
      setPrinters((list) => list.map((p) => (p.id === updated.id ? updated : p)));
    } catch (err) {
      setEquipmentError(`Couldn't change ${selectedPrinter.name}: ${errorText(err)}`);
    }
  };

  // The picks as they are now, for the profile lists arriving later.
  const pickState = useRef<{ picks: Picks; spools: PrinterSpools[]; printerId: string; maker: string } | null>(null);
  useEffect(() => {
    pickState.current = {
      picks: { process, filament, firstColor, firstSpool, slots, materials: materialsChoice },
      spools: targetSpools,
      printerId,
      maker,
    };
    layoutRef.current = layout;
  });
  // Another machine: its profiles, and the picks moved onto them (the same
  // ones where it has them, else their twins; retarget.ts).
  useEffect(() => {
    if (!resolvedMachine) return;
    // A slower answer for a machine chosen before must not overwrite the
    // current machine's profiles.
    let stale = false;
    Promise.all([getProfiles("processes", resolvedMachine), getProfiles("filaments", resolvedMachine)])
      .then(([procs, fils]) => {
        if (stale || !pickState.current) return;
        setMachineLists({ processes: procs, filaments: fils });
        setListsFor(resolvedMachine);
        const { picks, spools, printerId: on, maker: by } = pickState.current;
        const next = mapPicks(picks, procs, fils, spools, on || null, by, false);
        // What the page chose by itself (the defaults-changed report).
        if (next.process !== picks.process) proposedPicks.current.process = next.process;
        if (next.filament !== picks.filament) proposedPicks.current.filament = next.filament;
        setProcess(next.process);
        setFilament(next.filament);
        setFirstColor(next.firstColor);
        setFirstSpool(next.firstSpool);
        setSlots(next.slots);
        setMaterialsChoice(next.materials);
      })
      .catch((err) => console.error(`Couldn't load the profiles for ${resolvedMachine}:`, err));
    return () => {
      stale = true;
    };
  }, [resolvedMachine]);

  // Fetch resolved config when profile selections change
  useEffect(() => {
    if (!resolvedMachine || !process || !filament) return;
    const params = new URLSearchParams({
      machine: resolvedMachine,
      process,
      filament,
    });
    // An answer for an earlier choice must not overwrite this one's.
    let stale = false;
    fetch(`/api/profiles/resolve?${params}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!stale) setLoadedConfig(data);
      })
      .catch(() => {
        if (!stale) setLoadedConfig(null);
      });
    return () => {
      stale = true;
    };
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
    formData.append("overrides", JSON.stringify(jobOverrides));
    if (groupId) formData.append("group_id", groupId);
    if (layout) formData.append("plates", JSON.stringify({ plates: layout.plates }));
    // The ?from= job's parts sliced for another printer or machine.
    if (source && (printerId !== (source.printerId ?? "") || resolvedMachine !== source.machine))
      formData.append("retargeted_from", source.jobId);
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
  }, [routing, printerId, resolvedMachine, process, filament, plate, jobOverrides, groupId, layout, projectChoice, newProjectName, supportPlan, defaultNozzle, model, defaultPlate, defaultMaterials, jobColours, heightChanges, source]);

  // What a slice now would be made from (sliceHistory.ts): the job form's
  // choices, the models by digest, the resolved profile, the dual-nozzle
  // plan. Its digest finds the same slice in this browser's memory.
  const sliceInputs = useCallback(
    async (): Promise<SliceInputs> => ({
      machine: resolvedMachine,
      process,
      filaments: filament ? supportPlan.filaments : [],
      bed_type: plate,
      // The job's free-text colour, gone from the page (kept for the digest).
      color: "",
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
    [resolvedMachine, process, filament, supportPlan, plate, jobOverrides, printerId, routing, groupId, layout, modelFiles, resolvedConfig, dualNozzle, nozzlePlan, jobColours, heightChanges],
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
    setSlicedTrays(
      printerId
        ? [firstSpool, ...slots.map((s) => s.spool ?? null)].map((r) => (r && r.printerId === printerId ? r.slot : null))
        : undefined,
    );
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
  }, [modelFiles, sliceInputs, showRemembered, chooseTarget, browserAvailable, sliceInBrowser, sliceOnServer, printerId, firstSpool, slots]);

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
  // `go`: the re-target's plate is on the page (the viewer reported it),
  // its profiles are loaded and resolved: slice, unless parts don't fit
  // (the plate says which).
  const goReady =
    go &&
    !toPrinter &&
    !!goFrom &&
    !!layout &&
    layout !== goFrom.layout &&
    layout.files.length === (initialPlate?.files.length ?? -1) &&
    listsFor === resolvedMachine &&
    resolvedConfig?.print_settings_id === process &&
    !slicing;
  useEffect(() => {
    if (!goReady) return;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("go");
        return next;
      },
      { replace: true },
    );
    // Slicing is the effect: the URL asked for it once the page had loaded.
    // oxlint-disable-next-line react/set-state-in-effect
    if (!offBed) void handleSlice();
    // Once per go; handleSlice reads the page as it is then.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [goReady]);
  const partCount = layout?.plates.reduce((n, p) => n + p.objects.length, 0) ?? 0;
  const plateCount = Math.max(1, layout?.plates.length ?? 1);

  const handleCancelBrowserSlice = useCallback(() => {
    engineRef.current?.cancel();
  }, []);

  // Group: on its own with a real choice of groups, else under More settings.
  const groupOutside = chargeable.length >= 2;
  const groupField = (
    <SelectField
      label="Group"
      value={groupId || "personal"}
      onChange={(v) => {
        const g = v === "personal" ? "" : v;
        setGroupChoice(g);
        localStorage.setItem(GROUP_KEY, g);
      }}
      disabled={slicing}
      options={[
        { id: "personal", label: "Personal: only you and admins see it" },
        ...chargeable.map((g) => ({ id: g.id, label: g.path })),
      ]}
    />
  );
  // What More settings holds that isn't the default, said while it's closed.
  const customCount = Object.keys(overrides).filter((k) => !SUPPORT_KEYS.includes(k)).length;
  const moreSet = [
    customCount ? `${customCount} custom setting${customCount === 1 ? "" : "s"}` : "",
    heightChanges.length ? `${heightChanges.length} height change${heightChanges.length === 1 ? "" : "s"}` : "",
    projectChoice === "new"
      ? "Project: new"
      : projectChoice
        ? `Project: ${projects?.find((p) => p.id === projectChoice)?.name ?? "one you can't add to"}`
        : "",
    !groupOutside && groupId ? `Group: ${chargeable.find((g) => g.id === groupId)?.path ?? "?"}` : "",
    compute === "server" ? "Server slicing" : compute === "browser" ? "Browser slicing" : "",
    compute !== "server" && browserAvailable && keepLocal ? "Kept on this device" : "",
  ].filter(Boolean);
  const moreAbout = "Search all print settings, plus changes by height, project, and where it slices";
  const tab = modelFiles.length > 0 ? settingsTab : "print";
  // Where it slices is a choice only when this browser can slice too.
  const computeChoice = browserAvailable || compute !== "auto";

  return (
    // Saved as a draft: edits here don't keep an update from loading.
    <div className="page slice-page" data-autosave>
      <div className="slice-layout">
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
              onClick={() => setView("preview")}
            >
              Preview
            </button>
          </div>
          {/* The plate stays mounted under the preview: its parts survive. */}
          <div className="view-pane" hidden={view !== "prepare"}>
            <ModelViewer
              bed={bed}
              onPlateChange={handlePlateChange}
              initial={initialPlate}
              supportThreshold={supportThreshold}
              supportsOn={supports.enabled}
              onSupportCheck={setSupportCheck}
              colors={displayColors}
              filamentCount={slotNames.length}
              onPalette={handlePalette}
              objectPanel={objectPanel}
              printSettings={printSettings}
              heightMarks={heightChanges.map((h) => ({
                z: h.z,
                plate: h.plate,
                color: h.kind === "filament" ? displayColors[(h.filament ?? 1) - 1] ?? "#ffffff" : null,
              }))}
            />
          </div>
          {sliced && view === "preview" && (
            <div className="view-pane">
              <SliceResult
                key={sliced.jobId}
                jobId={sliced.jobId}
                gcode={sliced.gcode}
                preferTrays={slicedTrays}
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
                : retargetNote
                  ? `${offBed ? "Some parts don't fit this printer's plate: move them, then slice. " : ""}Loaded ${reslice.name} for ${retargetNote.printer}: the same parts and settings, on this printer's profiles. ${
                      retargetNote.changes.length
                        ? retargetNote.changes.map((c) => `${c.what}: ${c.from} → ${c.to}.`).join(" ")
                        : "Nothing else changed."
                    }`
                  : `Slicing ${reslice.name} again: its parts and settings are loaded. Change what you like; it becomes a new job.`}
            </p>
          )}

          {modelFiles.length > 0 && (
            <Chips
              className="settings-tabs"
              ariaLabel="What the settings are for"
              value={tab}
              onChange={(t) => setSettingsTab(t as "print" | "objects")}
              options={[
                { id: "print", label: "Whole print" },
                { id: "objects", label: `Objects (${modelFiles.length})` },
              ]}
            />
          )}
          <div ref={setObjectPanel} hidden={tab !== "objects"} />
          <div className="print-settings" hidden={tab !== "print"}>
            <div className="target-field">
              <span className="field-label" id="print-on-label">
                Print on
              </span>
              <TargetPicker
                printers={printers}
                statuses={statuses ?? []}
                target={target}
                onChange={handleTargetChange}
                model={model}
                nozzle={nozzle}
                disabled={slicing}
                labelId="print-on-label"
              />
              {target.kind === "none" && printers.length > 0 && (
                <p className="hint">
                  Choosing one matches the slice to its nozzle, plate, and filament.
                </p>
              )}
              {access.error && (
                <p className="hint bad">Couldn't check which printers are open to you: {access.error}</p>
              )}
            </div>

            <div className="machine-row">
              {target.kind === "none" && (
                <SelectField
                  label="Model"
                  value={model}
                  onChange={(m) => {
                    setModelChoice(m);
                    setNozzleChoice("");
                  }}
                  sections={[...new Set(offeredModels.map((m) => m.vendor_display))].map((vendor) => ({
                    title: vendor,
                    options: offeredModels
                      .filter((m) => m.vendor_display === vendor)
                      .map((m) => ({ id: m.name, label: m.name })),
                  }))}
                />
              )}
              {/* Any of a model: the nozzle is part of the choice. A printer: its own. */}
              {target.kind !== "type" && (
                <Choice
                  label="Nozzle"
                  value={nozzle}
                  disabled={
                    selectedPrinter
                      ? selectedPrinter.nozzle_reported || !selectedPrinter.can_set_equipment
                      : nozzleOptions.length < 2
                  }
                  onChange={(n) =>
                    selectedPrinter ? void saveEquipment({ nozzle_diameter: n }) : setNozzleChoice(n)
                  }
                  options={[...(nozzle && !nozzleOptions.includes(nozzle) ? [nozzle] : []), ...nozzleOptions].map((n) => ({
                    id: n,
                    label: `${n}\u00A0mm`,
                  }))}
                  placeholder="—"
                />
              )}
            </div>
            <SelectField
              label="Build plate"
              value={plate}
              disabled={!!selectedPrinter?.plate_type && !selectedPrinter.can_set_equipment}
              onChange={(p) =>
                selectedPrinter?.can_set_equipment ? void saveEquipment({ plate_type: p }) : setPlateChoice(p)
              }
              options={BED_TYPES.map(([id, label]) => ({ id, label }))}
            />
            {selectedPrinter && (
              <p className="hint">
                {selectedPrinter.can_set_equipment
                  ? `Swapped the plate${selectedPrinter.nozzle_reported ? "" : " or nozzle"}? Change it here: it's saved on ${selectedPrinter.name} for everyone.`
                  : `Model, nozzle and plate come from ${selectedPrinter.name}; its operators change them when they're swapped.`}
                {selectedPrinter.nozzle_reported && " The nozzle is read from the printer."}
              </p>
            )}
            {equipmentError && <p className="hint bad">{equipmentError}</p>}

            <div className="filament-field">
              <span className="field-label">{slotNames.length > 1 ? "Filaments" : "Filament"}</span>
              <div className="filament-slots" aria-label="The model's filaments">
                {slotNames.map((name, i) => {
                  const n = i + 1;
                  const used = (layout?.filaments ?? 1) >= n;
                  const spool = i === 0 ? firstSpool : slots[i - 1].spool;
                  return (
                    <div className="filament-slot" key={i}>
                      <span className="filament-slot-number">{n}</span>
                      <ColorButton
                        label={`Filament ${n}'s colour`}
                        value={displayColors[i]}
                        onChange={(c) => {
                          if (i === 0) setFirstColor(c);
                          else setSlots((all) => all.map((x, j) => (j === i - 1 ? { ...x, color: c } : x)));
                        }}
                        disabled={!resolvedMachine}
                      />
                      <FilamentPicker
                        label={`Filament ${n}`}
                        value={name}
                        detail={slotDetail(name, spool ?? null)}
                        filaments={filaments}
                        maker={maker}
                        spools={targetLoaded}
                        loadedTitle={loadedTitle}
                        loadedNote={loadedNote}
                        onPick={(pick) => pickFilament(i, pick)}
                        disabled={!resolvedMachine}
                      />
                      {i > 0 && (
                        <button
                          type="button"
                          className="btn-sm btn-ghost"
                          disabled={used || i !== slots.length}
                          onClick={() => setSlots((all) => all.slice(0, -1))}
                          aria-label={`Remove filament ${n}`}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  );
                })}
                {supportPlan.filaments.slice(supportPlan.slots).map((name, i) => (
                  <div className="filament-slot filament-slot-support" key={`support-${i}`}>
                    <span className="filament-slot-number">{supportPlan.slots + i + 1}</span>
                    <span className="filament-pick-main">
                      <span className="filament-pick-name">{filamentDisplayName(name)}</span>
                      <span className="hint">For supports (set under Supports)</span>
                    </span>
                  </div>
                ))}
                <button
                  type="button"
                  className="btn-sm"
                  disabled={!filament}
                  onClick={() => setSlots((all) => [...all, { name: filament, color: "" }])}
                >
                  + Add filament
                </button>
              </div>
              {filamentNoteList.map((note, i) => (
                <p className="hint warn" key={i}>
                  {noteText(note)}
                  {note.kind === "elsewhere" && (
                    <>
                      {" "}
                      <button
                        type="button"
                        className="btn-sm btn-inline"
                        onClick={() => handleTargetChange({ kind: "printer", id: note.others[0].id })}
                      >
                        Switch to {note.others[0].name}
                      </button>
                    </>
                  )}
                </p>
              ))}
            </div>

            <Choice
              label="Quality"
              value={process}
              onChange={setProcess}
              disabled={!resolvedMachine || processes.length === 0}
              options={qualityOptions(processes)}
              placeholder={resolvedMachine ? "Loading…" : printers.length === 0 ? "Add a printer first" : "Choose a printer first"}
            />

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

            {groupOutside && groupField}

            <Disclosure className="more-settings" isExpanded={moreOpen} onExpandedChange={setMoreOpen}>
              <Heading className="more-settings-heading">
                <Button slot="trigger" className="more-settings-trigger">
                  <span className="more-settings-chevron" aria-hidden="true" />
                  <span className="more-settings-title">
                    More settings
                    {!moreOpen && (
                      <span className={`hint${moreSet.length ? " more-settings-set" : ""}`}>
                        {moreSet.length ? moreSet.join(" · ") : moreAbout}
                      </span>
                    )}
                  </span>
                </Button>
              </Heading>
              <DisclosurePanel className="more-settings-panel">
                <OverridesPanel
                  resolvedConfig={resolvedConfig}
                  overrides={overrides}
                  onChange={setOverrides}
                  disabled={!resolvedMachine}
                  processName={process}
                  filamentName={filament}
                  supportKeys={SUPPORT_KEYS}
                />

                <div className="filament-slots height-changes" aria-label="Changes by height">
                  <span className="field-label">Changes by height</span>
                  <span className="hint">
                    Switch filament, pause, or swap the spool from the first layer at or above a height.
                  </span>
                  {heightChanges.map((h, i) => (
                    <div className="filament-slot height-change" key={i}>
                      <NumberField
                        className="number-field height-change-z"
                        aria-label="Height (mm)"
                        minValue={0}
                        value={h.z}
                        formatOptions={{ maximumFractionDigits: 2 }}
                        onChange={(v) => {
                          const z = snapToLayer(v);
                          if (z > 0) setHeightChanges((all) => all.map((x, j) => (j === i ? { ...x, z } : x)).sort((a, b) => a.z - b.z));
                        }}
                      >
                        <Group className="number-group">
                          <Input />
                          <span className="placement-unit">mm</span>
                        </Group>
                      </NumberField>
                      <SelectField
                        ariaLabel="What happens there"
                        value={h.kind === "filament" ? `f${h.filament ?? 1}` : h.kind}
                        onChange={(v) => {
                          const next: HeightChange =
                            v === "pause" || v === "swap"
                              ? { z: h.z, kind: v, ...(h.plate ? { plate: h.plate } : {}) }
                              : { z: h.z, kind: "filament", filament: Number(v.slice(1)), ...(h.plate ? { plate: h.plate } : {}) };
                          setHeightChanges((all) => all.map((x, j) => (j === i ? next : x)));
                        }}
                        options={[
                          ...slotNames.map((_, f) => ({ id: `f${f + 1}`, label: `Filament ${f + 1}` })),
                          { id: "pause", label: "Pause" },
                          { id: "swap", label: "Swap spool" },
                        ]}
                      />
                      {(plateCount > 1 || h.plate) && (
                        <SelectField
                          ariaLabel="On which plate"
                          value={String(h.plate ?? 0)}
                          invalid={Boolean(h.plate && h.plate > plateCount)}
                          onChange={(v) => {
                            const plate = Number(v);
                            setHeightChanges((all) =>
                              all.map((x, j) => {
                                if (j !== i) return x;
                                const { plate: _, ...rest } = x;
                                void _;
                                return plate ? { ...rest, plate } : rest;
                              }),
                            );
                          }}
                          options={[
                            { id: "0", label: "Every plate" },
                            ...Array.from({ length: Math.max(plateCount, h.plate ?? 0) }, (_, p) => ({
                              id: String(p + 1),
                              label: `Plate ${p + 1}${p + 1 > plateCount ? " (removed: pick another)" : ""}`,
                            })),
                          ]}
                        />
                      )}
                      <button
                        type="button"
                        className="btn-sm btn-ghost"
                        onClick={() => setHeightChanges((all) => all.filter((_, j) => j !== i))}
                        aria-label={`Remove the change at ${h.z} mm`}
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
                  >
                    + Change by height
                  </button>
                </div>

                <div className="choice-field">
                  <SelectField
                    label="Project"
                    value={projectChoice || "none"}
                    onChange={(v) => setProjectChoice(v === "none" ? "" : v)}
                    disabled={slicing}
                    options={[
                      { id: "none", label: "None" },
                      { id: "new", label: "New project…" },
                      ...(projects ?? []).map((p) => ({ id: p.id, label: p.name })),
                      ...(projectChoice && projectChoice !== "new" && projects && !projects.some((p) => p.id === projectChoice)
                        ? [{ id: projectChoice, label: "(a project you can't add to)" }]
                        : []),
                    ]}
                  />
                  {projectChoice === "new" && (
                    <TextField
                      className="text-field"
                      aria-label="New project's name"
                      value={newProjectName}
                      onChange={setNewProjectName}
                      maxLength={200}
                      isDisabled={slicing}
                    >
                      <Input placeholder="Project name" />
                    </TextField>
                  )}
                  {projectChoice && (
                    <span className="hint">Each model becomes one of the project's parts, as many as are on the plates.</span>
                  )}
                </div>

                {!groupOutside && chargeable.length > 0 && groupField}

                {computeChoice && (
                  <Chips
                    label="Slice on"
                    value={compute}
                    onChange={(v) => setCompute(v as ComputeMode)}
                    disabled={slicing}
                    options={[
                      { id: "auto", label: "Auto" },
                      { id: "server", label: "Server" },
                      { id: "browser", label: "This browser", disabled: !browserAvailable },
                    ]}
                  />
                )}
                <p className="hint compute-status">
                  {compute === "auto" && browserAvailable && "Auto slices in this browser when the server is busy. "}
                  {engineStatusText}
                  {serverStatus && (
                    <>
                      {" "}
                      {serverStatus.server_active_jobs === 0
                        ? "The server is idle."
                        : `The server has ${serverStatus.server_active_jobs} job${serverStatus.server_active_jobs === 1 ? "" : "s"} going.`}
                      {compute === "auto" && browserAvailable && (
                        <> → will slice {chooseTarget() === "browser" ? "in this browser" : "on the server"}.</>
                      )}
                    </>
                  )}
                </p>
                {compute !== "server" && browserAvailable && (
                  <CheckField
                    selected={keepLocal}
                    disabled={slicing}
                    onChange={(on) => {
                      setKeepLocal(on);
                      localStorage.setItem(KEEP_LOCAL_KEY, on ? "1" : "0");
                    }}
                  >
                    Keep the model on this device only
                  </CheckField>
                )}
                {compute !== "server" && browserAvailable && keepLocal && (
                  <p className="hint">
                    Browser slices keep the model in this browser; the job is tagged local and can be
                    sliced again only here. Server slices always upload it.
                  </p>
                )}
              </DisclosurePanel>
            </Disclosure>
          </div>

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
            {slicing
              ? progress
                ? `Slicing${forWhom ? ` for ${forWhom}` : ""} in this browser…`
                : "Submitting…"
              : `${sameSlice ? "Show slice" : "Slice"}${forWhom ? ` for ${forWhom}` : ""}`}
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
