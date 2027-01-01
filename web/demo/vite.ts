// `vite build --mode demo`: the web app, with what answers for its server
// beside it. What it needs first: web/demo/README.md.
import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { join, resolve } from "path";
import { build, type Plugin } from "vite";

const here = import.meta.dirname;
const RECORDING = join(here, "recording");
const WASM = resolve(here, "../../target/wasm32-wasip1/demo/farmslicer_demo.wasm");

/** Every file under `folder`: its text by its path. */
function texts(folder: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const path = join(e.parentPath, e.name);
        return [path.slice(folder.length + 1).replace(/\\/g, "/"), readFileSync(path, "utf8")];
      }),
  );
}

/** `workerPlugins`: for the service worker's own bundle. */
export function demo(workerPlugins: Plugin[]): Plugin {
  let outDir = "";
  return {
    name: "demo",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    buildStart() {
      for (const [path, how] of [
        [join(RECORDING, "recording.json"), "run web/demo/record/record.sh"],
        [WASM, "build crates/demo (web/demo/README.md)"],
      ]) {
        if (!existsSync(path)) this.error(`${path} is missing: ${how}`);
      }
    },
    transformIndexHtml: (html) =>
      html.replace("<title>FarmSlicer</title>", "<title>FarmSlicer demo</title>").replace(
        "<head>",
        `<head>
    <meta name="description" content="Try FarmSlicer, the open source slicer and queue for 3D print farms, in your browser: simulated printers, real slicing." />`,
      ),
    async closeBundle() {
      // In place of the app's own service worker (public/sw.js), under the
      // same name: the app registers it, and there's one per page.
      await build({
        configFile: false,
        publicDir: false,
        logLevel: "warn",
        plugins: workerPlugins,
        build: {
          outDir,
          emptyOutDir: false,
          lib: { entry: join(here, "worker/index.ts"), formats: ["iife"], name: "demo", fileName: () => "sw.js" },
        },
      });
      cpSync(join(here, "public"), outDir, { recursive: true });
      const data = join(outDir, "demo-data");
      cpSync(join(RECORDING, "files"), join(data, "files"), { recursive: true });
      cpSync(join(RECORDING, "recording.json"), join(data, "recording.json"));
      cpSync(WASM, join(data, "farmslicer-demo.wasm"));
      writeFileSync(join(data, "profiles.json"), JSON.stringify(texts(join(RECORDING, "resources/profiles"))));
    },
  };
}
