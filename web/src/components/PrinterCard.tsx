import { ItemLabels } from "./Labels";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { printPath } from "../links";
import { apiJson } from "../auth";
import { errorText } from "../api";
import { isPermanentCameraError } from "../camera";
import { AT_REST, noModel } from "../compare";
import { printerCamera } from "../printerCameras";
import CameraModal from "./CameraModal";
import CameraView from "./CameraView";
import PlayerCompare from "./PlayerCompare";
import { usePrintLayers } from "./preview/usePrintLayers";
import Icon from "./Icon";
import PrintControls from "./PrintControls";
import { InfoTip, Tip, TipLines } from "./Tip";
import { TrayAmount } from "./TrayPicker";
import {
  describeState,
  formatMinutes,
  hmsCode,
  hmsHelpUrl,
  isBusy,
  printErrorCode,
  type Printer,
  type PrinterStatus,
  loadedTrays,
  plateLabel,
  PREHEAT_MATERIALS,
  type PrintRecord,
  slotLabel,
  type Tray,
  trayLeft,
  traySpecialtyLabel,
} from "../printers";
import { ActionMenu } from "./Choice";
import { InputField } from "./FormFields";

function temp(t: { current: number; target: number }): string {
  const current = Math.round(t.current);
  return t.target > 0 ? `${current}/${Math.round(t.target)} °C` : `${current} °C`;
}

/** A temperature as a chip: warm while heating to a target. */
function TempChip({ label, icon, t }: { label: string; icon: "thermometer" | "bed" | "box"; t: { current: number; target: number } }) {
  const heating = t.target > 0;
  const reached = heating && Math.abs(t.current - t.target) <= 3;
  return (
    <span className={`temp-chip${heating ? " heating" : ""}${reached ? " reached" : ""}`}>
      <Icon name={icon} size={14} />
      <span className="temp-label">{label}</span>
      <span className="temp-value">{temp(t)}</span>
    </span>
  );
}

/** When a print with `minutes` left should end, as a local clock time. */
function finishAt(minutes: number): string {
  const end = new Date(Date.now() + minutes * 60_000);
  const sameDay = end.toDateString() === new Date().toDateString();
  const time = end.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return sameDay ? time : `${end.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
}

function TraySwatch({
  tray,
  humidity,
  active,
  selected,
  onSelect,
}: {
  tray: Tray;
  /** Its AMS's humidity level, as the printer reports it. */
  humidity?: number | null;
  active: boolean;
  selected?: boolean;
  onSelect?: () => void;
}) {
  const label = tray.material ? `${tray.name ?? tray.material}, ${trayLeft(tray)}` : "Empty";
  const name = `${slotLabel(tray)}: ${label}`;
  const tip = (
    <TipLines
      lines={[
        name,
        ...(active ? ["Feeding now"] : []),
        ...(tray.specialty
          ? [`Specialty (${traySpecialtyLabel(tray)}): used only when you choose it yourself`]
          : tray.specialty_source === "override"
            ? [`Marked as an ordinary spool (detected: ${tray.specialty_reason ?? "specialty"})`]
            : []),
        ...(humidity != null ? [`AMS humidity level: ${humidity}`] : []),
        ...(onSelect ? ["Click or tap to change whether it's a specialty spool"] : []),
      ]}
    />
  );
  const cls = `tray${active ? " tray-active" : ""}${tray.material ? "" : " tray-empty"}${tray.specialty ? " tray-specialty" : ""}${selected ? " tray-editing" : ""}`;
  const content = (
    <>
      <span className="tray-swatch-head">
        <span className="tray-color" style={tray.color ? { background: tray.color } : undefined} />
        {tray.specialty && <Icon name="sparkles" size={11} className="tray-specialty-icon" />}
      </span>
      <span className="tray-material">{tray.material ?? "—"}</span>
      {tray.material && <TrayAmount tray={tray} />}
    </>
  );
  if (onSelect) {
    return (
      <Tip text={tip}>
        <button type="button" className={`${cls} tray-btn`} aria-label={name} aria-expanded={selected} onClick={onSelect}>
          {content}
        </button>
      </Tip>
    );
  }
  return (
    <InfoTip className={cls} label={name} text={tip}>
      {content}
    </InfoTip>
  );
}

/** Inline popover/panel to mark a loaded spool as specialty, add a note, or override auto-detection. */
function TraySpecialtyEditor({
  printerId,
  tray,
  onClose,
}: {
  printerId: string;
  tray: Tray;
  onClose: () => void;
}) {
  const isAutoDetected = tray.specialty_source === "auto" || tray.specialty_source === "override";
  const initialMode: "auto" | "manual" | "ordinary" =
    tray.specialty_source === "manual"
      ? "manual"
      : tray.specialty_source === "override"
        ? "ordinary"
        : "auto";
  const [mode, setMode] = useState<"auto" | "manual" | "ordinary">(initialMode);
  const [note, setNote] = useState(() =>
    tray.specialty_source === "manual" && tray.specialty_reason && tray.specialty_reason !== "Marked specialty"
      ? tray.specialty_reason
      : "",
  );
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  const save = async () => {
    setSaving(true);
    setErr("");
    try {
      const body =
        mode === "manual"
          ? { specialty: true, note: note.trim() }
          : mode === "ordinary"
            ? { specialty: false }
            : { specialty: null };
      await apiJson(`/api/printers/${printerId}/trays/${tray.slot}/specialty`, "PUT", body);
      onClose();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="tray-specialty-editor" role="region" aria-label={`Specialty setting for ${slotLabel(tray)}`}>
      <div className="tray-specialty-header">
        <span className="tray-color" style={tray.color ? { background: tray.color } : undefined} />
        <strong>
          {slotLabel(tray)} · {tray.name ?? tray.material}
        </strong>
        <button type="button" className="btn-sm btn-ghost btn-icon" onClick={onClose} aria-label="Close">
          <Icon name="x" size={14} />
        </button>
      </div>
      <p className="hint">
        {isAutoDetected
          ? `Auto-detected as specialty (${tray.specialty_reason ?? tray.name ?? tray.material}). Specialty spools are never picked automatically.`
          : "Specialty spools are never picked automatically by tray suggestions, the queue, or agents."}
      </p>
      <div className="segmented" role="radiogroup" aria-label="Spool selection rule">
        <button
          type="button"
          role="radio"
          aria-checked={mode === "auto"}
          className={mode === "auto" ? "active" : undefined}
          onClick={() => setMode("auto")}
        >
          {isAutoDetected ? "Auto (specialty)" : "Normal"}
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={mode === "manual"}
          className={mode === "manual" ? "active" : undefined}
          onClick={() => setMode("manual")}
        >
          {isAutoDetected ? "Specialty + note" : "Specialty"}
        </button>
        {isAutoDetected && (
          <button
            type="button"
            role="radio"
            aria-checked={mode === "ordinary"}
            className={mode === "ordinary" ? "active" : undefined}
            onClick={() => setMode("ordinary")}
          >
            Allow auto-pick
          </button>
        )}
      </div>
      {mode === "manual" && (
        <InputField
          ariaLabel="Note" value={note}
          onChange={setNote}
          placeholder="Optional note (e.g. Sam's spool, reserved for signs)"
          maxLength={120}
        />
      )}
      {err && <p className="printer-error">{err}</p>}
      <div className="tray-specialty-actions">
        <button type="button" className="btn-sm btn-accent" disabled={saving} onClick={save}>
          {saving ? "Saving…" : "Save"}
        </button>
        <button type="button" className="btn-sm btn-ghost" disabled={saving} onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export default function PrinterCard({
  printer,
  status,
  print,
  managesPrinters,
  openReports,
  showPreview = true,
  actions,
}: {
  printer: Printer;
  status: PrinterStatus | undefined;
  /** The FarmSlicer print using this printer, if any. */
  print?: PrintRecord;
  managesPrinters?: boolean;
  /** Open problem reports (admins). */
  openReports?: number;
  /** Show the live low-fps camera preview on the card. */
  showPreview?: boolean;
  /** Admin buttons. */
  actions?: ReactNode;
}) {
  const { label, tone } = describeState(status);
  const cardRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(true);
  const [camera, setCamera] = useState(false);
  const [previewError, setPreviewError] = useState<{ key: string; message: string } | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [reporting, setReporting] = useState(false);
  const [report, setReport] = useState("");
  const [note, setNote] = useState("");
  const [editingSlot, setEditingSlot] = useState<number | null>(null);
  const canEditTrays = !!printer.can_set_equipment || !!managesPrinters;
  const editingTray =
    editingSlot != null ? loadedTrays(status).find((t) => t.slot === editingSlot) ?? null : null;
  // The current or last job's picture (hidden when there is none).
  const job = status?.job_key ?? null;
  const caps = printer.capabilities;
  const [missingPicture, setMissingPicture] = useState<string | null>(null);
  const picture =
    status?.online && job && job !== missingPicture && status.state !== "IDLE"
      ? `/api/printers/${printer.id}/thumbnail?job=${encodeURIComponent(job)}`
      : null;

  const configured = printer.configured;
  const busy = isBusy(status);
  const hasCamera = Boolean(caps?.camera && configured);
  const previewActive = hasCamera && Boolean(status?.online) && showPreview;
  const lens = printerCamera(printer.machine_profile);
  const [swipe, setSwipe] = useState(AT_REST);
  const layers = usePrintLayers(print?.name ? print : null, printer.machine_profile, status, swipe.split < 1);
  const previewKey = `${printer.id}:${status?.online ? 1 : 0}:${retryNonce}`;
  const activePreviewError = previewError?.key === previewKey ? previewError.message : null;
  const previewPriority = busy || tone === "error" || tone === "paused" ? "active" : "idle";

  // Only stream preview snapshots while this card is near/in the viewport.
  useEffect(() => {
    if (!previewActive || typeof IntersectionObserver === "undefined") return;
    const el = cardRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) setInView(entry.isIntersecting);
      },
      { rootMargin: "160px 0px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [previewActive]);

  const sendReport = async () => {
    try {
      await apiJson(`/api/printers/${printer.id}/reports`, "POST", { description: report });
      setReporting(false);
      setReport("");
      setNote("Thanks, an admin will have a look.");
    } catch (e) {
      setNote(errorText(e));
    }
  };

  const heat = async (slot: string) => {
    setNote("");
    try {
      if (slot === "off") {
        await apiJson(`/api/printers/${printer.id}/cooldown`, "POST", {});
        setNote("Cooling down.");
      } else {
        const body = slot.startsWith("material:") ? { material: slot.slice(9) } : { slot: Number(slot) };
        const r = await apiJson<{ nozzle: number; bed: number }>(`/api/printers/${printer.id}/preheat`, "POST", body);
        setNote(`Heating: nozzle ${r.nozzle} °C, bed ${r.bed} °C.`);
      }
    } catch (e) {
      setNote(errorText(e));
    }
  };

  return (
    <div ref={cardRef} className="card printer-card" data-tone={tone}>
      <div className="printer-header">
        <h3>
          {printer.name}
          {printer.dispatch?.send_mode === "yolo" && (
            <InfoTip
              className="send-mode-yolo info-tip-text"
              text={`Sends the next queued plate by itself, without waiting for anyone to say the bed is clear${printer.dispatch.set_by ? ` (set by ${printer.dispatch.set_by})` : ""}`}
            >
              YOLO
            </InfoTip>
          )}
          {printer.dispatch?.send_mode === "confirm" && (
            <InfoTip className="send-mode-confirm info-tip-text" text="Sends the next queued plate once someone says the bed is clear">
              auto
            </InfoTip>
          )}
          <ItemLabels kind="printer" id={printer.id} />
        </h3>
        <span className={`printer-state tone-${tone}`}>
          <span className={`status-dot status-${tone}`} />
          {label}
        </span>
      </div>
      {printer.machine_profile && (
        <p className="hint printer-model">
          {printer.machine_profile}
          {printer.nozzle_diameter && ` · ${printer.nozzle_diameter} mm nozzle`}
          {printer.plate_type && ` · ${plateLabel(printer.plate_type)}`}
        </p>
      )}

      {!status && caps && (
        <p className="hint">
          {configured ? "Connecting…" : "Set the printer's address and credentials to connect."}
        </p>
      )}
      {!caps && <p className="hint">FarmSlicer can't talk to {printer.protocol || "these"} printers yet.</p>}
      {status && !status.online && status.connection_error && (
        <p className="printer-error">{status.connection_error}</p>
      )}

      {status?.online && (
        <>
          {previewActive &&
            (activePreviewError ? (
              <div className="printer-camera-unavailable">
                <span className="printer-camera-unavailable-text">
                  <Icon name="camera" size={14} />
                  <span>{activePreviewError}</span>
                </span>
                <button
                  type="button"
                  className="btn-sm btn-ghost btn-icon"
                  onClick={() => {
                    setPreviewError(null);
                    setRetryNonce((n) => n + 1);
                  }}
                  aria-label="Retry camera preview"
                >
                  <Icon name="refresh" size={14} />
                </button>
              </div>
            ) : (
              <div className="printer-camera-preview">
                <CameraView
                  printerId={printer.id}
                  mode="preview"
                  priority={previewPriority}
                  paused={!inView || camera}
                  retryNonce={retryNonce}
                  title={printer.name}
                  onStateChange={(state, message) => {
                    // Passing trouble: the preview says so and reconnects by itself.
                    if (state === "error" && message && isPermanentCameraError(message)) {
                      setPreviewError({ key: previewKey, message });
                    } else if (state === "live") {
                      setPreviewError((prev) => (prev?.key === previewKey ? null : prev));
                    }
                  }}
                />
                <button
                  type="button"
                  className="printer-camera-open"
                  aria-label={`Open ${printer.name} live camera`}
                  onClick={() => setCamera(true)}
                />
                {lens && inView && !camera && (
                  <PlayerCompare view={lens} what={layers} missing={noModel(print, busy)} swipe={swipe} onSwipe={setSwipe} />
                )}
                <span className="printer-camera-expand" aria-hidden="true">
                  <Icon name="expand" size={13} />
                  <span>Watch live</span>
                </span>
              </div>
            ))}

          <div className="printer-temps">
            {status.nozzles.map((n, i) => (
              <TempChip key={i} icon="thermometer" label={status.nozzles.length > 1 ? (i === 0 ? "L" : "R") : "Nozzle"} t={n} />
            ))}
            {status.bed && <TempChip icon="bed" label="Bed" t={status.bed} />}
            {status.chamber != null && status.chamber > 0 && (
              <TempChip icon="box" label="Chamber" t={{ current: status.chamber, target: 0 }} />
            )}
          </div>
          {picture && !previewActive && !busy &&
            (print?.name ? (
              <Link to={printPath(print.id)} aria-label={`Open ${print.name}`}>
                <img className="printer-picture" src={picture} alt="" onError={() => setMissingPicture(job)} />
              </Link>
            ) : (
              <img
                className="printer-picture"
                src={picture}
                alt={status.job_name ?? ""}
                onError={() => setMissingPicture(job)}
              />
            ))}
          {busy && (
            <div className="printer-job">
              <div className="printer-job-head">
                {picture &&
                  (print?.name ? (
                    <Link to={printPath(print.id)} className="printer-job-thumb-link" tabIndex={-1} aria-hidden>
                      <img className="printer-job-thumb" src={picture} alt="" onError={() => setMissingPicture(job)} />
                    </Link>
                  ) : (
                    <img
                      className="printer-job-thumb"
                      src={picture}
                      alt=""
                      onError={() => setMissingPicture(job)}
                    />
                  ))}
                <div className="printer-job-meta">
                  <div className="printer-job-name">
                    {print?.name ? (
                      <Link to={printPath(print.id)}>{print.name}</Link>
                    ) : (
                      (status.job_name ?? status.job_file ?? "Untitled")
                    )}
                    {print?.username && <span className="hint"> · {print.username}</span>}
                  </div>
                  <div className="printer-progress">
                    <span className="printer-percent">{status.percent != null ? `${status.percent}%` : "—"}</span>
                    <span className="printer-progress-facts">
                      {status.remaining_minutes != null && (
                        <span>
                          <Icon name="clock" size={13} /> {formatMinutes(status.remaining_minutes)} left · {finishAt(status.remaining_minutes)}
                        </span>
                      )}
                      {status.total_layers && status.layer != null ? (
                        <span>
                          <Icon name="layers" size={13} /> Layer {status.layer} of {status.total_layers}
                        </span>
                      ) : null}
                    </span>
                  </div>
                </div>
              </div>
              <div className="progress-bar progress-lg">
                <div className="progress-fill" style={{ width: `${status.percent ?? 0}%` }} />
              </div>
              {caps &&
                (print?.can_control ? (
                  <PrintControls print={print} capabilities={caps} status={status} />
                ) : (
                  managesPrinters && (
                    <PrintControls url={`/api/printers/${printer.id}/control`} capabilities={caps} status={status} />
                  )
                ))}
            </div>
          )}
          {print && ["uploading", "starting"].includes(print.status) && (
            <div className="printer-job">
              <div className="printer-job-name">
                {print.status === "uploading" ? "Uploading" : "Starting"} {print.name ?? "a print"}
                {print.username && <span className="hint"> · {print.username}</span>}
              </div>
              {print.status === "uploading" && (
                <div className="progress-bar">
                  <div className="progress-fill" style={{ width: `${print.progress}%` }} />
                </div>
              )}
            </div>
          )}
          {!busy && ["FINISH", "FAILED", "CANCELLED"].includes(status.state ?? "") && status.job_name && (
            <p className="hint">Last print: {status.job_name}</p>
          )}


          {(status.ams.length > 0 || status.external.length > 0) && (
            <>
              <div className="printer-trays">
                {status.ams.map((unit) => (
                  <div key={unit.id} className="ams-unit">
                    {unit.trays.map((t) => (
                      <TraySwatch
                        key={t.slot}
                        tray={t}
                        humidity={unit.humidity}
                        active={status.active_slot === t.slot}
                        selected={editingSlot === t.slot}
                        onSelect={
                          canEditTrays && t.material
                            ? () => setEditingSlot((cur) => (cur === t.slot ? null : t.slot))
                            : undefined
                        }
                      />
                    ))}
                  </div>
                ))}
                {status.external.map((t) => (
                  <div key={t.slot} className="ams-unit external">
                    <TraySwatch
                      tray={t}
                      active={status.active_slot === t.slot}
                      selected={editingSlot === t.slot}
                      onSelect={
                        canEditTrays && t.material
                          ? () => setEditingSlot((cur) => (cur === t.slot ? null : t.slot))
                          : undefined
                      }
                    />
                  </div>
                ))}
              </div>
              {editingTray && (
                <TraySpecialtyEditor
                  key={`${printer.id}:${editingTray.slot}`}
                  printerId={printer.id}
                  tray={editingTray}
                  onClose={() => setEditingSlot(null)}
                />
              )}
            </>
          )}

          {status.message && <p className="printer-error">{status.message}</p>}
          {status.print_error != null && (
            <p className="printer-error">
              {status.print_error_message ?? "Print error"}{" "}
              <span className="printer-error-code">{printErrorCode(status.print_error)}</span>
            </p>
          )}
          {status.hms.map((h) => (
            <p key={`${h.attr}-${h.code}`} className="printer-error">
              {h.message && <>{h.message} </>}
              <a className="printer-error-code" href={hmsHelpUrl(h)} target="_blank" rel="noreferrer">
                Bambu's help for HMS {hmsCode(h)}
              </a>
            </p>
          ))}
        </>
      )}

      {status?.online &&
        caps?.heat &&
        !busy &&
        !print &&
        (loadedTrays(status).length > 0 ||
          !caps.filament_mapping ||
          status.nozzles.some((n) => n.target > 0) ||
          (status.bed?.target ?? 0) > 0) && (
        <span className="preheat">
          <Icon name="flame" size={15} />
          <ActionMenu
            label="Pre-heat for…"
            ariaLabel="Pre-heat"
            onAction={(id) => void heat(id)}
            options={[
              ...loadedTrays(status).map((t) => ({
                id: String(t.slot),
                label: `${t.name ?? t.material} (${t.slot >= 254 ? "external" : `slot ${t.slot + 1}`})${
                  t.remain_g != null || t.remain != null ? ` · ${trayLeft(t)}` : ""
                }`,
              })),
              ...(caps.filament_mapping ? [] : PREHEAT_MATERIALS.map((m) => ({ id: `material:${m}`, label: m }))),
              ...(status.nozzles.some((n) => n.target > 0) || (status.bed?.target ?? 0) > 0
                ? [{ id: "off", label: "Cool down" }]
                : []),
            ]}
          />
        </span>
      )}
      {note && <p className="hint">{note}</p>}
      {managesPrinters && !!openReports && (
        <p className="printer-error">
          <Icon name="alert" size={14} /> {openReports} open problem report{openReports === 1 ? "" : "s"}
        </p>
      )}
      {reporting && (
        <div className="report-form">
          <InputField
            ariaLabel="What\'s wrong" value={report}
            onChange={setReport}
            rows={3}
            placeholder="What's wrong? (clogged nozzle, plate missing, odd noise…)"
            maxLength={2000}
          />
          <span className="print-controls">
            <button className="btn-sm" disabled={!report.trim()} onClick={sendReport}>
              Send report
            </button>
            <button className="btn-sm" onClick={() => setReporting(false)}>
              Cancel
            </button>
          </span>
        </div>
      )}

      <div className="printer-actions">
        {caps?.camera && configured && (
          <button className="btn-sm" onClick={() => setCamera(true)}>
            <Icon name="camera" /> Camera
          </button>
        )}
        {!reporting && (
          <button className="btn-sm btn-ghost" onClick={() => setReporting(true)}>
            <Icon name="alert" /> Report a problem
          </button>
        )}
        {actions && <span className="printer-admin-actions">{actions}</span>}
      </div>

      {camera && (
        <CameraModal
          printerId={printer.id}
          printerName={printer.name}
          status={status}
          print={print}
          machineProfile={printer.machine_profile}
          onClose={() => setCamera(false)}
        />
      )}
    </div>
  );
}
