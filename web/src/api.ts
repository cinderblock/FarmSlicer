// Loading JSON from the API in components. `useJson(url, rev)` refetches
// when the URL or `rev` changes, so a mutation followed by `setRev(r => r + 1)`
// reloads without calling setState inside an effect body.
import { useEffect, useRef, useState } from "react";

export interface Loaded<T> {
  /** undefined while the first request is in flight. */
  data: T | undefined;
  /** The server's {error} message (or HTTP status) when the request failed. */
  error: string;
  /** HTTP status of the last response (0 = network failure). */
  status: number;
}

export function useJson<T>(url: string | null, rev = 0): Loaded<T> {
  const [state, setState] = useState<Loaded<T> & { key: string }>({
    data: undefined,
    error: "",
    status: 0,
    key: "",
  });
  const key = `${url}#${rev}`;
  const wanted = useRef(url);
  const asked = useRef(0);
  const shown = useRef(0);
  useEffect(() => {
    wanted.current = url;
    if (!url) return;
    const n = ++asked.current;
    // Answers out of order are dropped, but not one that only comes after the
    // next request went out: a page slower than its poll would never change.
    const late = () => {
      if (wanted.current !== url || n < shown.current) return true;
      shown.current = n;
      return false;
    };
    const kept = (prev: { key: string; data: T | undefined }) => (prev.key.startsWith(`${url}#`) ? prev.data : undefined);
    fetch(url, { cache: "no-store" })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (late()) return;
        if (res.ok) setState({ data: body as T, error: "", status: res.status, key });
        else
          setState((prev) => ({
            data: kept(prev),
            error: (body && typeof body === "object" && "error" in body && String(body.error)) || `HTTP ${res.status}`,
            status: res.status,
            key,
          }));
      })
      .catch((err) => {
        if (!late()) setState((prev) => ({ data: kept(prev), error: String(err), status: 0, key }));
      });
  }, [url, key]);
  // Data from a different URL is stale: don't show it.
  const fresh = url !== null && state.key.startsWith(`${url}#`);
  return {
    data: fresh ? state.data : undefined,
    error: fresh ? state.error : "",
    status: fresh ? state.status : 0,
  };
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** SQLite "YYYY-MM-DD HH:MM:SS" (UTC) → local date string. */
export function localDate(sqlite: string | null | undefined): string {
  if (!sqlite) return "—";
  const d = new Date(sqlite.replace(" ", "T") + "Z");
  return Number.isNaN(d.getTime()) ? sqlite : d.toLocaleDateString();
}

export function localDateTime(sqlite: string | null | undefined): string {
  if (!sqlite) return "—";
  const d = new Date(sqlite.replace(" ", "T") + "Z");
  return Number.isNaN(d.getTime()) ? sqlite : d.toLocaleString();
}

/** The same without seconds, and without the year when it's this one. */
export function shortDateTime(sqlite: string): string {
  const d = new Date(sqlite.replace(" ", "T") + "Z");
  if (Number.isNaN(d.getTime())) return sqlite;
  const year = d.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return d.toLocaleString(undefined, { year, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function formatDuration(sec: number | null | undefined): string {
  if (sec == null) return "—";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}
