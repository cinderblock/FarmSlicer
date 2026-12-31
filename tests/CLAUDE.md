# tests: API end-to-end tests

`run-e2e.sh` builds the stub server (`FARMSLICER_SKIP_CXX=1`) and runs every
`*-e2e.mjs` against a fresh instance (HOST=127.0.0.1, port 9339). CI runs it
too. `lib.mjs` has the software passkey authenticator and the cookie client.

- `run-e2e.sh` prints no summary of its own: check its exit code, not the last
  suite's "ALL PASSED".
- From Windows, run it on buildhost: tar
  `Cargo.* build.rs .cargo crates src tests web/src/data` (src includes a JSON from
  there) to a home dir there and run with `CARGO_TARGET_DIR` set and
  `~/.cargo/bin` on PATH: a plain `ssh` command doesn't have it.
- A test asks for extra server environment with a `// e2e-env: K=V` line.
  `{ROOT}` in the value is the repo root.
- Tests that need profiles use the tiny tree in `fixtures/profiles/` (H2D,
  X1C): `ORCA_RESOURCES_DIR={ROOT}/tests/fixtures`.
- The stub slicer fails every server slice.
