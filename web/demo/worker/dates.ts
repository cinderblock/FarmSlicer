// Times, as the server writes them. The recording's are moved so that it was
// made just now.

/** SQLite's `datetime('now')`: "YYYY-MM-DD HH:MM:SS", UTC. */
export const sqlTime = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

/** What `sqlTime` writes, back to milliseconds. */
export const fromSql = (text: string): number => Date.parse(`${text.replace(" ", "T")}Z`);

const DAY = 86_400_000;
/** A whole JSON string that is a UTC time ("2026-10-20 11:00:00", RFC 3339) or a day. */
const TIMES = /"(\d{4}-\d\d-\d\d)(?:([ T])(\d\d:\d\d:\d\d)(\.\d+)?(Z|\+00:00)?)?"/g;

/** `json` with every time in it moved by `by` ms. Days move by whole days. */
export function shiftTimes(json: string, by: number): string {
  return json.replace(TIMES, (_, day: string, sep?: string, time?: string, fraction = "", zone = "") => {
    if (!sep || !time) return `"${new Date(Date.parse(day) + Math.round(by / DAY) * DAY).toISOString().slice(0, 10)}"`;
    const moved = new Date(Date.parse(`${day}T${time}Z`) + by).toISOString();
    return `"${moved.slice(0, 10)}${sep}${moved.slice(11, 19)}${fraction}${zone}"`;
  });
}
