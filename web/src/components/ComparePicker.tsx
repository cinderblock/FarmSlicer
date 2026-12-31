// "Compare with…" on a job's page: which other sliced job to put next to it.
// Other slices of the same model first, each with what it changes; the rest
// are found by name. The comparing itself is preview/SliceCompare.tsx.

import { useEffect, useMemo, useState } from "react";
import { formatDuration, shortDateTime, useJson } from "../api";
import { changesText, comparableJobs, type ComparableJob } from "../jobCompare";
import { packagePlates } from "../jobConfig";
import { SearchField } from "./FormFields";
import Icon from "./Icon";

interface Row extends ComparableJob {
  printer_name: string | null;
  print_time_sec: number | null;
  filament_used_g: number | null;
}

/** Jobs of other models shown before searching. */
const SHOWN = 8;

export default function ComparePicker({
  job,
  plate,
  onPick,
  onClose,
}: {
  job: ComparableJob;
  /** The plate on screen: only jobs that have it can be compared. */
  plate: number;
  onPick: (jobId: string) => void;
  onClose: () => void;
}) {
  const { data: jobs, error } = useJson<Row[]>("/api/jobs");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const found = useMemo(() => comparableJobs(job, jobs ?? [], plate), [job, jobs, plate]);
  const wanted = search.trim().toLowerCase();
  const matches = (j: Row) => !wanted || `${j.model_name} ${j.printer_name ?? ""} ${changesText(job, j)}`.toLowerCase().includes(wanted);
  const same = found.same.filter(matches);
  const others = found.others.filter(matches);
  const total = found.same.length + found.others.length;

  const list = (rows: Row[], detail: (j: Row) => string) => (
    <ul className="compare-list">
      {rows.map((j) => (
        <li key={j.id}>
          <button className="compare-pick" onClick={() => onPick(j.id)}>
            {packagePlates(j.package_json)[0]?.has_thumbnail ? (
              <img className="job-thumb" src={`/api/jobs/${j.id}/thumbnail`} alt="" loading="lazy" />
            ) : (
              <span className="job-thumb" />
            )}
            <span className="compare-what">
              <strong>{detail(j)}</strong>
              <span className="hint">
                {[shortDateTime(j.created_at), j.printer_name].filter(Boolean).join(" · ")}
              </span>
            </span>
            <span className="compare-stats">
              {formatDuration(j.print_time_sec)} · {(j.filament_used_g ?? 0).toFixed(1)} g
            </span>
          </button>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-label={`Compare ${job.model_name} with another job`} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Compare with…</h3>
          <button className="btn-sm btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </div>
        {error && <p className="login-error">{error}</p>}
        {!jobs && !error && <p className="hint">Loading…</p>}
        {jobs && total === 0 && (
          <p className="empty-state">
            There's no other sliced job{plate > 1 ? ` with a plate ${plate}` : ""} yet. Re-slice this one with other settings, then compare the two.
          </p>
        )}
        {total > SHOWN && <SearchField label="Find a job" value={search} onChange={setSearch} placeholder="Find a job, printer or setting…" />}
        {same.length > 0 && (
          <>
            <h4>Other slices of {job.model_name}</h4>
            {list(same, (j) => changesText(job, j) || "Uploaded")}
          </>
        )}
        {others.length > 0 && (
          <>
            <h4>Other models</h4>
            {list(wanted ? others : others.slice(0, SHOWN), (j) => j.model_name)}
            {!wanted && others.length > SHOWN && <p className="hint">{others.length - SHOWN} more: search for them.</p>}
          </>
        )}
        {total > 0 && same.length + others.length === 0 && <p className="hint">No job matches “{search}”.</p>}
      </div>
    </div>
  );
}
