# First release, and a way to cut the next ones

`plans/first-release.md`

Started 2026-12-27 (US Pacific). **Done: [0.1.0](https://github.com/cinderblock/FarmSlicer/releases/tag/v0.1.0) was published 2026-12-30 at 9:10 PM PST.**

## Goal

FarmSlicer's first tagged release, installable by a stranger from the release page alone, and a repeatable way to cut the next ones. Two outside write-ups count the missing release against the project.

## Decisions

- **Promote, don't rebuild.** A release is the image CI built and tested on master, given a version tag. The digest stays the same, so what was tested is what ships.
- **`:latest` keeps meaning "newest master build"**, because production follows it. Releases get `:<version>`, and `:stable` is the newest release.
- **The app's version stays its git commit** (`plans/updates-and-whats-new.md`). The release page says which commit a version is. Showing "0.1.0" in the app would be wrong for every master build after it, since those carry the same `Cargo.toml` version.
- **`Cargo.toml`'s `version` is the release's number.** The workflow refuses a tag that disagrees with it. `web/package.json` stays 0.0.0: it's private and nothing reads it.
- **SemVer, 0.x for now.** A minor version may change settings or the API, and its notes say so. A patch only fixes things.
- **What's new stays per day**, for people using a farm. Release notes are for people installing one: written by hand from those entries, in `docs/releases/<version>.md`, reviewed like other public copy.
- **A person publishes.** Pushing a tag only drafts the release.
- **Crates and npm packages aren't in the source bundle.** The lockfiles pin them by checksum on registries that keep old versions. The bundle exists for the C++ archives, whose addresses can disappear (`plans/licensing.md`).

## What a release contains

- `ghcr.io/cinderblock/farmslicer:<version>` (linux/amd64; about 110 MB to download), and `:stable` once it's published.
- The notes: what it does, how to try it, how to set it up for a farm, what hasn't been tested, credits.
- One asset, `farmslicer-<version>-source.tar.xz` (742 MB): the repository, OrcaSlicer, and the 33 source archives of the C++ libraries (19 for the server's engine, 14 for the browser's), where the builds look for them. GitHub adds its own "Source code" archives, which leave out the submodule.

No native binaries: the server needs the image's libraries and profiles around it, and nobody has built on Windows since OrcaSlicer 2.4.2.

## How one is cut

README.md, "Releasing". The parts: `.github/workflows/release.yml`, `scripts/source-bundle.sh`, the Dockerfile's `orca-sources` stage, `wasm/toolchain/build-deps.sh downloads`, and `tests/image-smoke.mjs`.

## What a stranger needs

Checked against the published image (`a0da9bd`), on a machine with no login to the registry:

- [x] The image can be pulled without an account.
- [x] It starts with no settings at all, at `http://localhost:9337`.
- [x] The owner account can be created with a passkey, and real server slices work for a Bambu Lab X1 Carbon, a Voron, and a Prusa MK4S (`tests/image-smoke.mjs`; CI's other tests run a stub slicer). The browser engine is in the image.
- [x] Recreating the container on the same volume keeps the accounts. The README's backup command works.
- [x] The account tests pass (`tests/passkey-e2e.mjs`, 40 checks).

Traps on that path:

- **Passkeys need https or localhost.** At `http://<LAN address>` the setup page said "This browser does not support passkeys", which sends people after the wrong problem. It now names the address, and an address FarmSlicer isn't set up for names `FARMSLICER_ORIGINS`.
- The owner account belongs to whoever opens the address first. The notes say to do that at once.
- 64-bit x86 only. The notes say so, and name the Raspberry Pi.

## Before the first one

1. [x] The plans use placeholders for hosts and addresses again.
2. [x] `THIRD-PARTY-NOTICES.txt` is no longer tracked: it was stale, and a source archive would have carried it.
3. [x] The workflow, the bundle, the docs, and the notes are written.
4. [x] The image builds from the bundle alone, in the order its `SOURCE-BUNDLE.txt` gives (49 minutes on buildhost, 2026-12-27). `tests/image-smoke.mjs` passes on the result, and the browser engine built from it slices.
5. [x] The notes and the new error messages have had their public-facing review.
6. [x] The maintainer's yes to push this branch to master (2026-12-30). It reaches production like any push. It also rebuilds the browser engine's toolchain once, because `build-deps.sh` is part of that cache's key.
7. [x] "Build image" passes on that commit, then a rehearsal of "Release" passes (4812dd0, 2026-12-30: [build](https://github.com/cinderblock/FarmSlicer/actions/runs/52901228971), [rehearsal](https://github.com/cinderblock/FarmSlicer/actions/runs/52903119413)). `v0.1.0` goes on that commit: later ones that only change Markdown have no image.
8. [x] The maintainer's yes to the version, the notes, the assets, the tag, and publishing (each on 2026-12-30). `v0.1.0` is commit 4812dd0, image `sha256:40eda17f6f58c8c58b682218befcef1ab53cdfea5f11bc188e0cf790c94389bb`; publishing made `:stable` point at it.
9. [x] Checked from the published page, without an account: `:0.1.0` and `:stable` pull and are the tested image, a new install passes `tests/image-smoke.mjs`, and the source bundle downloads with good checksums. Port 9341 stood in for 9337, which was taken on that machine. The HTTPS setup with Caddy hasn't been tried as written.
10. [x] Update the "no release yet" line in `plans/licensing.md`.

## Findings

- Retagging with `docker buildx imagetools create` keeps the digest of the whole index, attestations included (tried against a scratch registry). The workflow checks it every time.
- `build.yml` pushes the image before its end-to-end test, so an image being in the registry doesn't mean it passed. The release asks for a green run of the whole workflow.
- The image described itself as "ubuntu" version "26.04", labels inherited from its base. `build.yml` now sets FarmSlicer's own.
- OrcaSlicer's CMake creates an empty `DL_CACHE` folder for every library, wanted or not. The `orca-sources` stage deletes them.
- The first build from the bundle failed in the image's libslic3r stage: `Findlibnoise.cmake:17 (add_library): add_library cannot create imported target "noise::noise" because another target with the same name already exists`. `wasm/build.sh` patched `extern/OrcaSlicer` and left it patched, and the native build can't configure that tree. CI doesn't see it: it builds the engine and the image on separate machines. The script now undoes its patch when it ends, also when it fails or is stopped.
- The browser engine's archives had no checksums. They do now. Boost, GMP, and MPFR match the published ones, and libnoise matches OrcaSlicer's own pin.

## Answered by the maintainer, 2026-12-30

- Push this branch to master: yes.
- 0.1.0, the notes, and the source bundle: yes. The notes changed after that, because master had moved on (the filament inventory, and what's known about the H2D); the yes to the tag covered those two passages.
- Release without a fix for [#46](https://github.com/cinderblock/FarmSlicer/issues/46): yes.
- GitHub's immutable releases: yes, turned on the same day. Published files and tags can't change; a draft still can.

## Open questions

None.

## Things not to do

- Don't push a tag or publish a release without the maintainer's yes to that one.
- Don't move `:latest` from the release workflow: production follows it.
- Don't edit the `orca-deps` step in the Dockerfile without need. Any change to its command rebuilds the dependencies, about an hour in CI.
- Don't move a tag that has been published. Cut a new version.
