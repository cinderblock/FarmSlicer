// One print: its plate's G-code preview following the printer while it
// prints (components/preview/live.ts says how close that can be per
// printer), one player for the live camera and what the printer recorded, or
// both (components/PrintWatch.tsx), under the printer's status and controls.

import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { formatDuration, localDateTime, useJson } from "../api";
import CameraModal from "../components/CameraModal";
import Icon from "../components/Icon";
import OutcomeDialog from "../components/OutcomeDialog";
import PrintControls from "../components/PrintControls";
import PrintWatch from "../components/PrintWatch";
import { usePrintLayers } from "../components/preview/usePrintLayers";
import { previewPath } from "../links";
import { cameraOf, printerCamera } from "../printerCameras";
import { ACTIVE_PRINT, outcomeText, usePrinterStatuses, type Printer, type PrintRecord } from "../printers";

const STATUS_LABELS: Record<PrintRecord["status"], string> = {
  pending_approval: "Waiting for approval",
  rejected: "Not approved",
  uploading: "Uploading",
  starting: "Starting",
  printing: "Printing",
  paused: "Paused",
  finished: "Finished",
  failed: "Failed",
  cancelled: "Cancelled",
};

export default function PrintPage() {
  const { id = "" } = useParams();
  const [rev, setRev] = useState(0);
  const [recording, setRecording] = useState(false);
  const [cameraModal, setCameraModal] = useState(false);
  const { data: print, error, status: httpStatus } = useJson<PrintRecord>(`/api/prints/${id}`, rev);
  const active = !!print && (ACTIVE_PRINT.includes(print.status) || print.status === "pending_approval");
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setRev((r) => r + 1), 5000);
    return () => clearInterval(t);
  }, [active]);

  const printers = useJson<Printer[]>("/api/printers").data;
  const printer = printers?.find((p) => p.id === print?.printer_id) ?? null;
  const statuses = usePrinterStatuses();
  const status = print?.printer_id ? statuses[print.printer_id] : undefined;

  const layers = usePrintLayers(print, cameraOf(printer), status);
  const printing = print?.status === "printing" || print?.status === "paused";

  if (!print) {
    return (
      <div className="page">
        <p className="breadcrumb">
          <Link to="/prints">Prints</Link>
        </p>
        {httpStatus === 404 ? (
          <p className="empty-state">This print doesn't exist, or you can't see it.</p>
        ) : error ? (
          <p className="login-error">{error}</p>
        ) : (
          <p className="hint">Loading…</p>
        )}
      </div>
    );
  }

  const name = print.name ?? "A print you can't see";
  const remaining = printing ? status?.remaining_minutes : null;
  const camera = !!printer?.capabilities?.camera && printer.configured && ACTIVE_PRINT.includes(print.status);
  const recordings = !!printer?.capabilities?.recordings && !!print.started_at;

  return (
    <div className="page job-page">
      <p className="breadcrumb">
        <Link to="/prints">Prints</Link> / {name}
        {print.plate > 1 && ` · plate ${print.plate}`}
      </p>
      <div className="job-header">
        <h2>
          {name}
          {print.plate > 1 && <span className="hint"> · plate {print.plate}</span>}
        </h2>
        <span className={`status-badge print-${print.status}`}>{STATUS_LABELS[print.status] ?? print.status}</span>
        <div className="job-actions">
          {print.can_control && printing && (
            <PrintControls print={print} capabilities={printer?.capabilities} status={status} onChange={() => setRev((r) => r + 1)} />
          )}
          {print.can_record_outcome && (
            <button className="btn-sm" onClick={() => setRecording(true)}>
              {print.outcome ? "Change outcome" : "How did it go?"}
            </button>
          )}
          {!camera && printer?.capabilities?.camera && printer.configured && status?.online && (
            <button className="btn-sm" onClick={() => setCameraModal(true)}>
              <Icon name="camera" /> Printer now
            </button>
          )}
          {print.job_id && print.name && (
            <Link className="btn-sm" to={previewPath(print.job_id, print.plate)}>
              Job details
            </Link>
          )}
        </div>
      </div>

      <dl className="job-facts">
        <div>
          <dt>Printer</dt>
          <dd>{print.printer_name}</dd>
        </div>
        <div>
          <dt>Progress</dt>
          <dd>
            {print.status === "finished" ? "100%" : `${printing && status?.percent != null ? status.percent : print.progress}%`}
            {printing && status?.layer != null && status.total_layers ? ` · layer ${status.layer} of ${status.total_layers}` : ""}
          </dd>
        </div>
        {remaining != null && (
          <div>
            <dt>Left</dt>
            <dd>{formatDuration(remaining * 60)}</dd>
          </div>
        )}
        <div>
          <dt>By</dt>
          <dd>{print.username ?? "—"}</dd>
        </div>
        <div>
          <dt>Sent</dt>
          <dd>{localDateTime(print.created_at)}</dd>
        </div>
        {print.started_at && (
          <div>
            <dt>Started</dt>
            <dd>{localDateTime(print.started_at)}</dd>
          </div>
        )}
        {print.finished_at && (
          <div>
            <dt>Ended</dt>
            <dd>{localDateTime(print.finished_at)}</dd>
          </div>
        )}
        {(print.outcome || print.status === "finished") && (
          <div>
            <dt>Outcome</dt>
            <dd>{outcomeText(print)}</dd>
          </div>
        )}
      </dl>

      {print.error && <p className="login-error">{print.error}</p>}

      <PrintWatch key={print.id} print={print} camera={camera} recordings={recordings} layers={layers} lens={printerCamera(printer?.machine_profile)} />

      {cameraModal && print.printer_id && (
        <CameraModal
          printerId={print.printer_id}
          printerName={printer?.name ?? print.printer_name}
          status={status}
          machineProfile={printer?.machine_profile}
          initialLarge
          onClose={() => setCameraModal(false)}
        />
      )}

      {recording && (
        <OutcomeDialog
          print={print}
          onClose={() => setRecording(false)}
          onSaved={() => {
            setRecording(false);
            setRev((r) => r + 1);
          }}
        />
      )}
    </div>
  );
}
