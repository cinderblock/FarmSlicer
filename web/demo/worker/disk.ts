// What the demo keeps in the visitor's browser: rows, by table and id, and
// files. IndexedDB, or memory for tests.

export type Row = [table: string, id: string, value: unknown];

/** A file the visitor's slices made. */
export interface Kept {
  bytes: Uint8Array;
  type: string;
  /** What a download is called. */
  name: string;
}

export interface Disk {
  rows(): Promise<Row[]>;
  put(table: string, id: string, value: unknown): void;
  remove(table: string, id: string): void;
  file(path: string): Promise<Kept | undefined>;
  putFile(path: string, file: Kept): Promise<void>;
  removeFiles(prefix: string): Promise<void>;
  /** Forget everything. */
  clear(): Promise<void>;
}

const wait = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

const over = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });

const ROWS = "rows";
const FILES = "files";

export async function browserDisk(): Promise<Disk> {
  const open = indexedDB.open("farmslicer-demo", 1);
  open.onupgradeneeded = () => {
    open.result.createObjectStore(ROWS);
    open.result.createObjectStore(FILES);
  };
  const db = await wait(open);
  // A tab with a newer demo waits for this.
  db.onversionchange = () => db.close();
  const write = (store: string, change: (s: IDBObjectStore) => void) => {
    const tx = db.transaction(store, "readwrite");
    change(tx.objectStore(store));
    return over(tx);
  };
  /** Rows are written behind the answer: losing one only loses demo state. */
  const behind = (change: (s: IDBObjectStore) => void) =>
    void write(ROWS, change).catch((e) => console.error("The demo can't save its state", e));
  return {
    async rows() {
      const store = db.transaction(ROWS).objectStore(ROWS);
      const [keys, values] = await Promise.all([wait(store.getAllKeys()), wait(store.getAll())]);
      return keys.map((k, i) => {
        const [table, id] = k as [string, string];
        return [table, id, values[i]];
      });
    },
    put: (table, id, value) => behind((s) => s.put(value, [table, id])),
    remove: (table, id) => behind((s) => s.delete([table, id])),
    file: (path) => wait(db.transaction(FILES).objectStore(FILES).get(path)),
    putFile: (path, file) => write(FILES, (s) => s.put(file, path)),
    removeFiles: (prefix) => write(FILES, (s) => s.delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`))),
    async clear() {
      await write(ROWS, (s) => s.clear());
      await write(FILES, (s) => s.clear());
    },
  };
}

export function memoryDisk(): Disk {
  const rows = new Map<string, Row>();
  const files = new Map<string, Kept>();
  return {
    rows: async () => [...rows.values()].map((r) => structuredClone(r)),
    put: (table, id, value) => void rows.set(`${table}/${id}`, structuredClone([table, id, value])),
    remove: (table, id) => void rows.delete(`${table}/${id}`),
    file: async (path) => files.get(path),
    putFile: async (path, file) => void files.set(path, file),
    async removeFiles(prefix) {
      for (const path of files.keys()) if (path.startsWith(prefix)) files.delete(path);
    },
    async clear() {
      rows.clear();
      files.clear();
    },
  };
}

/** A table in memory that writes through to the disk. */
export class Table<T> {
  private readonly rows = new Map<string, T>();
  private readonly name: string;
  private readonly disk: Disk;

  constructor(name: string, disk: Disk) {
    this.name = name;
    this.disk = disk;
  }

  /** A row as read from the disk. */
  load(id: string, row: T) {
    this.rows.set(id, row);
  }

  get(id: string): T | undefined {
    return this.rows.get(id);
  }

  all(): T[] {
    return [...this.rows.values()];
  }

  put(id: string, row: T): T {
    this.rows.set(id, row);
    this.disk.put(this.name, id, row);
    return row;
  }

  /** Change some of a row's fields. */
  set(id: string, change: Partial<T>): T {
    const row = this.rows.get(id);
    if (!row) throw new Error(`${this.name} has no ${id}`);
    return this.put(id, { ...row, ...change });
  }

  delete(id: string) {
    this.rows.delete(id);
    this.disk.remove(this.name, id);
  }

  clear() {
    this.rows.clear();
  }
}
