import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { apiJson, useAuth } from "../auth";
import { errorText } from "../api";
import { Label, Radio, RadioGroup } from "react-aria-components";
import { accessText } from "../printTargets";
import { CheckField, Choice } from "./Choice";
import GcodeCheckDetails from "./GcodeCheck";
import Icon from "./Icon";
import TrayPicker from "./TrayPicker";
import {
  describeState,
  formatCost,
  formatMinutes,
  loadedTrays,
  withPickedTrays,
  nozzleName,
  sameMaterial,
  trayShort,
  traySpecialtyLabel,
  slotLabel,
  type FilamentUse,
  type GcodeCheck,
  type Plate,
  type PrintOptions,
  type PrintRecord,
  type Target,
  type Tray,
} from "../printers";

interface Targets {
  plates: Plate[];
  targets: Target[];
  /** Why this plate needs approval for the caller (empty = it doesn't). */
  needs_approval: string[];
  /** G-code findings that stop the plate from being sent at all. */
  blocked: string[];
  /** G-code findings an admin must review (admins acknowledge them). */
  needs_review: string[];
  /** Set when the upload policy no longer lets this job be printed. */
  uploads_denied: string | null;
  gcode_check: GcodeCheck | null;
  estimated_cost: number;
  currency: string;
}

const OPTION_LABELS: [keyof PrintOptions, string, string][] = [
  ["bed_leveling", "Bed levelling", "Probe the bed before printing."],
  ["flow_calibration", "Flow calibration", "X1/H2: measure the extrusion flow before printing."],
  ["vibration_calibration", "Vibration calibration", "Tune the motion system before printing."],
  ["timelapse", "Timelapse", "Record a timelapse (needs storage on the printer)."],
];

/** Send a job with a printable package to a printer. */
export default function SendDialog({
  jobId,
  jobName,
  preferPrinter,
  preferTrays,
  onClose,
  onSent,
}: {
  jobId: string;
  jobName: string;
  /** The printer it was sliced for: chosen first when it can take it now. */
  preferPrinter?: string | null;
  /** On `preferPrinter`, the tray slot each filament was picked from on the
   *  Slice page (index = filament id - 1; null = no pick). */
  preferTrays?: (number | null)[];
  onClose: () => void;
  onSent: (print: PrintRecord) => void;
}) {
  const [plate, setPlate] = useState<number | null>(null);
  const [data, setData] = useState<Targets | null>(null);
  const [loadError, setLoadError] = useState("");
  const [printerId, setPrinterId] = useState("");
  // Per printer: the user's tray choice per filament (index = filament id - 1).
  const [mappings, setMappings] = useState<Record<string, number[]>>({});
  const [options, setOptions] = useState<PrintOptions>({
    bed_leveling: true,
    flow_calibration: true,
    vibration_calibration: true,
    timelapse: false,
    layer_inspect: false,
  });
  const [force, setForce] = useState(false);
  const [allowSpecialty, setAllowSpecialty] = useState(false);
  const { can } = useAuth();
  const reviewsGcode = can("prints.approve_safety");
  const [acknowledged, setAcknowledged] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  // A printer to slice it again for (asked inline before going).
  const [retarget, setRetarget] = useState<Target | null>(null);
  // Busy printers this plate was queued for: "" = queued, else the error.
  const [queuedFor, setQueuedFor] = useState<Record<string, string>>({});
  const navigate = useNavigate();

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetch(`/api/jobs/${jobId}/targets${plate ? `?plate=${plate}` : ""}`, { cache: "no-store" })
        .then(async (r) => {
          const body = await r.json().catch(() => null);
          if (cancelled) return;
          if (!r.ok) setLoadError(body?.error ?? `HTTP ${r.status}`);
          else setData(body);
        })
        .catch((e) => !cancelled && setLoadError(String(e)));
    load();
    // Printers come and go; keep availability current while the dialog is open.
    const t = setInterval(load, 5000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [jobId, plate]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const currentPlate = data?.plates.find((p) => p.index === plate) ?? data?.plates[0];
  const targets = useMemo(() => data?.targets ?? [], [data]);
  const review = data?.needs_review ?? [];
  const blocked = (data?.blocked.length ?? 0) > 0 || !!data?.uploads_denied;
  // Admins acknowledge a G-code review themselves; anyone else's request
  // waits for one.
  const adminReview = review.length > 0 && !reviewsGcode;
  // A request that needs approval can name a busy printer: it's sent when approved.
  const platWaits = (data?.needs_approval.length ?? 0) > 0 || adminReview;
  const waitsOn = (t: Target) => platWaits || t.access?.effect === "approve";
  const closed = (t: Target) => t.access?.effect === "deny";
  const usable = targets.filter((t) => !t.incompatible && !closed(t) && (waitsOn(t) || !t.busy));
  // Default: the printer it was sliced for, else the first free, fitting one.
  const selected =
    targets.find((t) => t.printer_id === printerId) ??
    usable.find((t) => t.printer_id === preferPrinter) ??
    usable[0];
  const waits = !!selected && waitsOn(selected);
  const accessNote = selected?.access?.effect === "approve" ? selected.access.note : null;
  const approvalReasons = [...(data?.needs_approval ?? []), ...(accessNote ? [accessNote] : [])];
  // The Slice page with this job for another printer (Slice.tsx `printer`).
  const sliceFor = (t: Target) =>
    `/slice?from=${encodeURIComponent(jobId)}&printer=${encodeURIComponent(t.printer_id)}`;
  // A printer that reports its spools but has none of a filament's material.
  const lacksLoaded = (t: Target) => {
    const loaded = loadedTrays(t.status);
    return (
      !t.incompatible &&
      !!t.capabilities?.filament_mapping &&
      loaded.length > 0 &&
      (currentPlate?.filaments ?? []).some((f) => !loaded.some((tr) => sameMaterial(tr, f.material)))
    );
  };
  // Busy, but it would take this plate: it can wait in the queue for it.
  const queueable = (t: Target) => !!t.busy && !t.incompatible && !closed(t) && !waitsOn(t);
  const queueFor = async (t: Target) => {
    if (!currentPlate) return;
    try {
      await apiJson("/api/queue", "POST", {
        job_id: jobId,
        plate: currentPlate.index,
        count: 1,
        printer_id: t.printer_id,
      });
      setQueuedFor((q) => ({ ...q, [t.printer_id]: "" }));
    } catch (e) {
      setQueuedFor((q) => ({ ...q, [t.printer_id]: errorText(e) }));
    }
  };
  const trays = loadedTrays(selected?.status);
  // The user's choice here, else the spools picked when slicing (still
  // loaded), else the server's suggestion.
  const mapping = selected
    ? (mappings[selected.printer_id] ??
      (selected.printer_id === preferPrinter && preferTrays
        ? withPickedTrays(selected.ams_mapping, preferTrays, trays)
        : selected.ams_mapping))
    : [];
  // Bambu printers map the plate's filaments to AMS trays; elsewhere the
  // G-code names its tools and people load the spools.
  const mapsFilaments = selected?.capabilities?.filament_mapping ?? true;
  const optionLabels = OPTION_LABELS.filter(([key]) => selected?.capabilities?.print_options.includes(key) ?? true);

  // Specialty trays named by the current mapping require an explicit opt-in
  // checkbox (separate from `force` / `ignore_mapping_problems`).
  const specialtyPicked: { filament: FilamentUse; tray: Tray }[] =
    selected && currentPlate && mapsFilaments
      ? currentPlate.filaments.flatMap((f) => {
          const slot = mapping[f.id - 1] ?? -1;
          const tray = trays.find((t) => t.slot === slot && t.specialty);
          return tray ? [{ filament: f, tray }] : [];
        })
      : [];

  // Cheap enough to recompute on every render.
  const problems = ((): string[] => {
    if (!selected || !currentPlate) return [];
    if (!mapsFilaments) return selected.problems;
    const out: string[] = [];
    for (const f of currentPlate.filaments) {
      const slot = mapping[f.id - 1] ?? -1;
      const tray = trays.find((t) => t.slot === slot);
      if (slot < 0 || !tray) {
        const spec = trays.filter((t) => t.specialty && sameMaterial(t, f.material) && (!f.nozzle || !t.nozzle || f.nozzle === t.nozzle));
        if (spec.length > 0) {
          const desc = spec.map((t) => `${slotLabel(t)} (${traySpecialtyLabel(t)})`).join(", ");
          out.push(`Filament ${f.id} (${f.material}) has no non-specialty tray (specialty spool in ${desc} — click it above to use it on purpose).`);
        } else {
          out.push(`Filament ${f.id} (${f.material}) has no tray.`);
        }
      } else if (!sameMaterial(tray, f.material))
        out.push(`Filament ${f.id} is ${f.material}, but ${slotLabel(tray)} holds ${tray.material}.`);
      else {
        const feeds = tray.nozzle;
        if (f.nozzle && feeds && f.nozzle !== feeds)
          out.push(
            `Filament ${f.id} prints from the ${nozzleName(f.nozzle)} nozzle, but ${slotLabel(tray)} feeds the ${nozzleName(feeds)} one.`,
          );
        else if (trayShort(tray, f.used_g))
          out.push(
            `Filament ${f.id} needs ${Math.ceil(f.used_g)} g, but ${slotLabel(tray)} has about ${tray.remain_g} g left.`,
          );
      }
    }
    return out;
  })();

  const setSlot = (filamentId: number, slot: number) => {
    if (!selected) return;
    const next = [...mapping];
    while (next.length < filamentId) next.push(-1);
    next[filamentId - 1] = slot;
    setMappings((m) => ({ ...m, [selected.printer_id]: next }));
    setForce(false);
    setAllowSpecialty(false);
  };

  const send = async () => {
    if (!selected || !currentPlate) return;
    setSending(true);
    setError("");
    try {
      const print = await apiJson<PrintRecord>(`/api/jobs/${jobId}/print`, "POST", {
        printer_id: selected.printer_id,
        plate: currentPlate.index,
        ams_mapping: mapsFilaments ? mapping : undefined,
        options,
        ignore_mapping_problems: force,
        acknowledge_review: reviewsGcode && acknowledged,
        allow_specialty: specialtyPicked.length > 0 && allowSpecialty,
      });
      onSent(print);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal send-dialog" role="dialog" aria-label={`Print ${jobName}`} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Print {jobName}</h3>
          <button className="btn-sm" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        {loadError && <p className="printer-error">{loadError}</p>}
        {!data && !loadError && <p className="hint">Loading printers…</p>}

        {data && currentPlate && retarget && (
          <div className="send-retarget">
            <h4>Slice for {retarget.name}?</h4>
            <p>
              Keeps your parts, layout, and custom settings, and slices for {retarget.machine_profile} (
              {retarget.nozzle_diameter} mm nozzle) with its profiles and the spools it has loaded where the material
              matches. The Slice page opens, slices it, and shows what changed.
            </p>
            {retarget.incompatible && <p className="hint">Can't print as-is: {retarget.incompatible}.</p>}
            <div className="modal-actions">
              <button className="btn-sm" onClick={() => setRetarget(null)}>
                ← Back
              </button>
              <button className="btn-sm" onClick={() => navigate(sliceFor(retarget))}>
                Edit first
              </button>
              <button className="btn-primary btn-inline" onClick={() => navigate(`${sliceFor(retarget)}&go=1`)}>
                Slice for {retarget.name}
              </button>
            </div>
          </div>
        )}

        {data && currentPlate && !retarget && (
          <>
            <div className="send-plate">
              {currentPlate.has_thumbnail && (
                <img
                  className="plate-thumb"
                  src={`/api/jobs/${jobId}/thumbnail?plate=${currentPlate.index}`}
                  alt={`Plate ${currentPlate.index}`}
                />
              )}
              <div>
                {data.plates.length > 1 && (
                  <Choice
                    ariaLabel="Plate"
                    value={String(currentPlate.index)}
                    onChange={(id) => setPlate(Number(id))}
                    options={data.plates.map((p) => ({ id: String(p.index), label: `Plate ${p.index}` }))}
                  />
                )}
                <p className="hint">
                  {[
                    // What FarmSlicer goes by (the G-code's, when the file understates it).
                    (data.gcode_check?.time_sec ?? currentPlate.print_time_sec)
                      ? formatMinutes(Math.round((data.gcode_check?.time_sec ?? currentPlate.print_time_sec ?? 0) / 60))
                      : null,
                    (data.gcode_check?.grams ?? currentPlate.weight_g)
                      ? `${(data.gcode_check?.grams ?? currentPlate.weight_g ?? 0).toFixed(1)} g`
                      : null,
                    `about ${formatCost(data.estimated_cost, data.currency)} of filament`,
                    currentPlate.nozzle_diameters ? `${currentPlate.nozzle_diameters} mm nozzle` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {data.gcode_check && <GcodeCheckDetails check={data.gcode_check} />}
              </div>
            </div>

            <RadioGroup
              className="target-list"
              value={selected?.printer_id ?? null}
              onChange={(id) => {
                setPrinterId(id);
                setForce(false);
                setAllowSpecialty(false);
              }}
            >
              <Label className="send-heading">Printer</Label>
              {targets.length === 0 && <p className="hint">No printers configured.</p>}
              {targets.map((t) => {
                const disabled = !!(t.incompatible || closed(t) || (t.busy && !waitsOn(t)));
                const { label, tone } = describeState(t.status ?? undefined);
                const limited = accessText(t.access);
                const unusable = t.incompatible ?? t.busy;
                const offers = closed(t)
                  ? null
                  : [
                      t.incompatible && (
                        <button key="slice" type="button" className="btn-sm" onClick={() => setRetarget(t)}>
                          Slice for {t.name}
                        </button>
                      ),
                      queueable(t) &&
                        (queuedFor[t.printer_id] === "" ? (
                          <span key="queued" className="hint">
                            Queued · <Link to="/queue">View queue</Link>
                          </span>
                        ) : (
                          <button key="queue" type="button" className="btn-sm" onClick={() => void queueFor(t)}>
                            Queue for {t.name}
                          </button>
                        )),
                      // Its spools are of other materials: pick from them on the Slice page.
                      lacksLoaded(t) && (
                        <button key="spools" type="button" className="btn-sm" onClick={() => navigate(sliceFor(t))}>
                          Use its spools
                        </button>
                      ),
                    ].filter(Boolean);
                return (
                  <div key={t.printer_id} className={`target${disabled ? " target-disabled" : ""}`}>
                    <Radio value={t.printer_id} isDisabled={disabled} className="target-radio">
                      <span className="radio-dot" aria-hidden="true" />
                      <span className="target-main">
                        <strong>{t.name}</strong>
                        <span className="hint">
                          {t.machine_profile} · {t.nozzle_diameter}{"\u00A0"}mm
                        </span>
                        {unusable && <span className="hint">{unusable[0].toUpperCase() + unusable.slice(1)}</span>}
                        {queuedFor[t.printer_id] && <span className="hint printer-error">{queuedFor[t.printer_id]}</span>}
                        {limited && (
                          <span className={`target-access${closed(t) ? " target-access-closed" : ""}`}>{limited}</span>
                        )}
                      </span>
                      {/* "Idle" would read as usable on a printer that isn't open to you. */}
                      {!closed(t) && (
                        <span className={`printer-state tone-${tone}`}>
                          <span className={`status-dot status-${tone}`} />
                          {label}
                        </span>
                      )}
                    </Radio>
                    {!!offers?.length && <span className="target-side">{offers}</span>}
                  </div>
                );
              })}
            </RadioGroup>

            {selected && !selected.incompatible && !closed(selected) && (waits || !selected.busy) && (
              <>
                <h4>Filaments</h4>
                {!mapsFilaments && (
                  <>
                    <ul className="filament-list">
                      {currentPlate.filaments.map((f) => (
                        <li key={f.id}>
                          <span className="tray-color" style={{ background: f.color || undefined }} />
                          {currentPlate.filaments.length > 1 && `Tool ${f.id - 1}: `}
                          {f.material || "Filament"}
                          <span className="hint"> · {f.used_g.toFixed(1)} g</span>
                        </li>
                      ))}
                    </ul>
                    {currentPlate.filaments.length === 0 && <p className="hint">The file doesn't say which filament.</p>}
                    <p className="hint">Make sure this is loaded on {selected.name}; it prints with whatever is.</p>
                  </>
                )}
                {mapsFilaments && (
                  <TrayPicker
                    key={`${selected.printer_id}:${currentPlate.index}`}
                    status={selected.status}
                    filaments={currentPlate.filaments}
                    mapping={mapping}
                    onPick={setSlot}
                  />
                )}

                {optionLabels.length > 0 && <h4>Options</h4>}
                <div className="send-options">
                  {optionLabels.map(([key, label, help]) => (
                    <CheckField
                      key={key}
                      selected={options[key]}
                      onChange={(on) => setOptions((o) => ({ ...o, [key]: on }))}
                    >
                      {label}
                      <span className="hint"> · {help}</span>
                    </CheckField>
                  ))}
                </div>

                {specialtyPicked.length > 0 && (
                  <div className="send-specialty">
                    <strong>
                      <Icon name="sparkles" size={14} /> Specialty spool selected
                    </strong>
                    <ul>
                      {specialtyPicked.map(({ filament, tray }) => {
                        const spool = tray.name ?? tray.material ?? "Spool";
                        const reason = traySpecialtyLabel(tray);
                        const extra = reason.toLowerCase() !== spool.toLowerCase() ? ` — ${reason}` : "";
                        return (
                          <li key={filament.id}>
                            Filament {filament.id} → {slotLabel(tray)}: {spool}
                            {extra}
                          </li>
                        );
                      })}
                    </ul>
                    <CheckField selected={allowSpecialty} onChange={setAllowSpecialty}>
                      I want this print to use the specialty spool{specialtyPicked.length > 1 ? "s" : ""} above
                    </CheckField>
                  </div>
                )}

                {problems.length > 0 && (
                  <div className="send-problems">
                    {problems.map((p) => (
                      <p key={p} className="printer-error">
                        {p}
                      </p>
                    ))}
                    <CheckField selected={force} onChange={setForce}>
                      Send anyway (I've checked what's loaded)
                    </CheckField>
                  </div>
                )}
              </>
            )}

            {data.uploads_denied && <div className="send-blocked">{data.uploads_denied}.</div>}
            {data.blocked.length > 0 && (
              <div className="send-blocked">
                <strong>This plate can't be sent:</strong> its G-code {data.blocked.join("; ")}. FarmSlicer can't
                tell what a printer would do with it. Re-slice it, or export it again from your slicer.
              </div>
            )}
            {review.length > 0 && data.blocked.length === 0 && (
              <div className="send-review">
                <strong>Its G-code does something unusual:</strong>
                <ul>
                  {review.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
                {reviewsGcode ? (
                  <CheckField selected={acknowledged} onChange={setAcknowledged}>
                    I've reviewed these and want to print it anyway (recorded on the print)
                  </CheckField>
                ) : (
                  <span>Sending asks an admin to review it; it prints once they approve.</span>
                )}
              </div>
            )}
            {(data.needs_approval.length > 0 || selected?.access?.effect === "approve") && (
              <div className="send-approval">
                <strong>Needs approval{approvalReasons.length > 0 && ":"}</strong>
                {approvalReasons.length > 0 && ` ${approvalReasons.join("; ")}`}. Sending asks someone who can approve it; it prints once they do.
              </div>
            )}
            {error && <p className="printer-error">{error}</p>}
            <p className="hint">
              Is the plate clear? Handle build plates by their edges; if you touch the surface, clean it with
              isopropyl alcohol.
            </p>
            <div className="modal-actions">
              <button className="btn-sm" onClick={onClose}>
                Cancel
              </button>
              <button
                className="btn-primary"
                style={{ width: "auto" }}
                disabled={
                  !selected ||
                  !!selected.incompatible ||
                  closed(selected) ||
                  blocked ||
                  (review.length > 0 && reviewsGcode && !acknowledged) ||
                  (!!selected.busy && !waits) ||
                  sending ||
                  (specialtyPicked.length > 0 && !allowSpecialty) ||
                  (problems.length > 0 && !force && !waits)
                }
                onClick={send}
              >
                {sending
                  ? "Sending…"
                  : waits
                    ? `Ask to print on ${selected?.name ?? "…"}`
                    : selected
                      ? `Print on ${selected.name}`
                      : "Print"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
