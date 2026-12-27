// A new install, as someone following the release notes gets it: the published
// image with its default settings. Creates the owner account with a passkey,
// slices a cube on the server for three makes of printer (the *-e2e tests run
// a stub slicer), and checks that the browser engine is there.
//
//   docker run -d -p 127.0.0.1:9337:9337 ghcr.io/cinderblock/farmslicer:<version>
//   node tests/image-smoke.mjs http://localhost:9337
//
// The server must be new (no accounts). Not named *-e2e: run-e2e.sh's server has
// no libslic3r. Exit code 0 iff all pass.
import { BASE, Client, SoftAuthenticator, check, finish, register } from "./lib.mjs";

const SLICES = [
  ["Bambu Lab X1 Carbon 0.4 nozzle", "0.20mm Standard @BBL X1C", "Bambu PLA Basic @BBL X1C"],
  ["Voron 2.4 350 0.4 nozzle", "0.20mm Standard @Voron", "Generic PLA @System"],
  ["Prusa MK4S 0.4 nozzle", "0.20mm SPEED @MK4S 0.4", "Prusa Generic PLA @MK4S"],
];
const TIMEOUT_MS = 120_000;

/** A cube as a binary STL, `size` mm a side. */
function cubeStl(size) {
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i & 1, (i >> 1) & 1, i >> 2].map((v) => v * size));
  const quads = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ];
  const triangles = quads.flatMap(([a, b, c, d]) => [
    [a, b, c],
    [a, c, d],
  ]);
  const stl = Buffer.alloc(84 + 50 * triangles.length);
  stl.writeUInt32LE(triangles.length, 80);
  triangles.forEach((triangle, t) => {
    triangle.forEach((corner, c) => {
      corners[corner].forEach((v, axis) => stl.writeFloatLE(v, 84 + 50 * t + 12 + 12 * c + 4 * axis));
    });
  });
  return stl;
}

const owner = new Client();
const setup = await register(
  owner,
  new SoftAuthenticator(),
  "/api/auth/setup/start",
  { username: "owner" },
  "/api/auth/setup/finish",
  "smoke",
);
check(setup.status === 200, "the owner account is created with a passkey", JSON.stringify(setup.json));

async function slice([machine, process, filament]) {
  const started = Date.now();
  const created = await owner.form("/api/jobs", {
    source: "server",
    model: [new Blob([cubeStl(20)]), "cube.stl"],
    machine,
    process,
    filament,
  });
  if (created.status !== 201) {
    check(false, `${machine}: sliced on the server`, JSON.stringify(created.json));
    return;
  }
  let job = created.json;
  while (["queued", "slicing"].includes(job.status) && Date.now() - started < TIMEOUT_MS) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    job = (await owner.get(`/api/jobs/${created.json.id}`)).json;
  }
  check(job.status === "done", `${machine}: sliced on the server in ${Date.now() - started} ms`, `${job.status}: ${job.error}`);
}
await Promise.all(SLICES.map(slice));

const status = await owner.get("/api/status");
check(status.json.browser_engine_available === true, "the browser engine is in the image", JSON.stringify(status.json));
const version = await (await fetch(`${BASE}/version.json`)).json();
check(/^[0-9a-f]{40}$/.test(version.commit), `the app names its commit (${version.commit})`);
finish();
