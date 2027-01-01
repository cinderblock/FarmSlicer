// What web/demo/record/record.sh saves, as the demo's service worker reads it.

/** One answer of the real server's. */
export interface Answer {
  status: number;
  body: unknown;
}

/** A download, stored in /demo-data/files. */
export interface SavedFile {
  file: string;
  type: string;
  disposition: string | null;
  /** Its size as the server sent it. */
  bytes: number;
  /** Stored gzipped. */
  gzip: boolean;
}

/** When each layer of a plate starts, by our own clock, and where in the file. */
export interface Timeline {
  /** Seconds, one per layer. */
  start: number[];
  /** Bytes into the file, one per layer. */
  offset: number[];
  /** The whole print. */
  seconds: number;
  bytes: number;
}

export interface Recording {
  /** ISO time: every time in the answers is moved by how long ago this was. */
  recorded_at: string;
  /** The prints under way, and on which printers. */
  running: { print: string; printer: string }[];
  /** The seeded jobs, by the name web/demo/record/farm.mjs gives them. */
  job_keys: Record<string, string>;
  /** By path and query. */
  answers: Record<string, Answer>;
  files: Record<string, SavedFile>;
  /** By job. */
  timelines: Record<string, Timeline>;
}
