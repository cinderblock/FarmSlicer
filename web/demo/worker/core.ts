// The part of the backend the server does in Rust, compiled to WebAssembly
// (crates/demo): profiles, checking and reading what the slicer wrote, how a
// plate suits a printer. JSON in, JSON out; files go through its file system,
// which is in memory.
import { ConsoleStdout, Directory, File, type Inode, OpenFile, PreopenDirectory, WASI } from "@bjorn3/browser_wasi_shim";

/** What `crates/demo` answers; see its `Ask`. */
export interface Core {
  /** `files`: what's at the paths the question names. */
  ask<T>(question: Record<string, unknown>, files?: Record<string, Uint8Array>): Promise<T>;
  /** The same, for a question that writes a file: its bytes. */
  askFile(question: Record<string, unknown>, files: Record<string, Uint8Array>): Promise<{ answer: unknown; bytes: Uint8Array }>;
}

/** What it refuses, in words for the visitor. */
export class CoreError extends Error {}

interface Exports {
  memory: WebAssembly.Memory;
  demo_alloc(len: number): number;
  demo_free(ptr: number, len: number): void;
  demo_call(ptr: number, len: number): bigint;
}

/** OrcaSlicer's profiles, those the demo's printers need: text by path. */
export type Profiles = Record<string, string>;

function folder(files: Profiles): Directory {
  const root = new Directory(new Map());
  const encoder = new TextEncoder();
  for (const [path, text] of Object.entries(files)) {
    const parts = path.split("/");
    const name = parts.pop() ?? "";
    let at = root;
    for (const part of parts) {
      let next = at.contents.get(part);
      if (!(next instanceof Directory)) {
        next = new Directory(new Map());
        at.contents.set(part, next);
      }
      at = next as Directory;
    }
    at.contents.set(name, new File(encoder.encode(text), { readonly: true }));
  }
  return root;
}

async function start(module: WebAssembly.Module, profiles: Profiles) {
  const work = new Map<string, Inode>();
  const root = new PreopenDirectory("/", new Map<string, Inode>([["profiles", folder(profiles)], ["work", new Directory(work)]]));
  const std = [
    new OpenFile(new File([])),
    ConsoleStdout.lineBuffered((line) => console.log(line)),
    ConsoleStdout.lineBuffered((line) => console.warn(line)),
  ];
  // Unless told not to, it logs every file it opens.
  const wasi = new WASI([], [], [...std, root], { debug: false });
  const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: wasi.wasiImport });
  const wasm = instance.exports as unknown as Exports;
  wasi.initialize({ exports: { memory: wasm.memory, _initialize: instance.exports._initialize as (() => unknown) | undefined } });

  const call = <T>(question: Record<string, unknown>): T => {
    const bytes = new TextEncoder().encode(JSON.stringify(question));
    const at = wasm.demo_alloc(bytes.length);
    new Uint8Array(wasm.memory.buffer).set(bytes, at);
    // Both halves of the answer's place are unsigned.
    const place = BigInt.asUintN(64, wasm.demo_call(at, bytes.length));
    const [ptr, len] = [Number(place & 0xffff_ffffn), Number(place >> 32n)];
    const text = new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, ptr, len));
    wasm.demo_free(ptr, len);
    const answer = JSON.parse(text) as { ok: T } | { error: string };
    if ("error" in answer) throw new CoreError(answer.error);
    return answer.ok;
  };
  call({ do: "load", profiles: "/profiles" });
  return { call, work };
}

/** `source` is asked for its files the first time something needs them. */
export function core(source: () => Promise<{ module: WebAssembly.Module; profiles: Profiles }>): Core {
  let started: ReturnType<typeof start> | undefined;
  const run = async <T>(question: Record<string, unknown>, files: Record<string, Uint8Array>) => {
    started ??= source().then((s) => start(s.module, s.profiles));
    const { call, work } = await started.catch((e: unknown) => {
      started = undefined;
      throw e;
    });
    // One question at a time: from here on nothing waits.
    for (const [path, bytes] of Object.entries(files)) work.set(path, new File(bytes, { readonly: true }));
    try {
      const answer = call<T>(question);
      const out = work.get(OUT);
      return { answer, bytes: out instanceof File ? out.data : new Uint8Array() };
    } finally {
      work.clear();
    }
  };
  return {
    ask: async <T>(question: Record<string, unknown>, files = {}) => (await run<T>(question, files)).answer,
    askFile: (question, files) => run({ ...question, to: `/work/${OUT}` }, files),
  };
}

const OUT = "out";
