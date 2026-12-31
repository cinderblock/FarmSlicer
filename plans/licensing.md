# Licensing: what FarmSlicer is under, and what that asks of a build

`plans/licensing.md`

Audited 2026-10-26 (US Pacific), updated 2026-12-27. Not legal advice: a map of
the facts in this repository.

## In short

- FarmSlicer's own code is AGPL-3.0-or-later. Builds that include libslic3r (the
  server binary, the image, the browser engine) are AGPL-3.0-only.
- Everyone who uses a FarmSlicer over a network must be offered the source of the
  version they are using. The app does that with its "Source code" link.
- The name and logo aren't covered by the licence: `TRADEMARKS.md`.

## "Only" or "or later"?

- **OrcaSlicer**, which supplies libslic3r:
  - `extern/OrcaSlicer/LICENSE.txt` is the plain AGPL v3 text.
  - Its README says "licensed under the GNU Affero General Public License, version 3", with no "or later".
  - Inside `src/libslic3r`, 55 files carry PrusaSlicer's header "released under the terms of the AGPLv3 or higher".
  - Most files carry no header at all.
  - `Geometry/ArcWelder.cpp` (from ArcWelderLib) says "(at your option) any later version".
- **The combined work** (the server binary, the wasm engine, the Docker image) can only be relied on as **AGPL-3.0**. That is the version OrcaSlicer's project-level notice names, and it is the only version every contributor demonstrably agreed to.
- **FarmSlicer's own code** can be offered under AGPL-3.0-or-later, and is. `NOTICE` and the README say both things.

## Why FarmSlicer must stay AGPL

FarmSlicer links libslic3r statically into its server binary (`build.rs`:
`libslic3r`, `libslic3r_cgal`) and compiles it into the wasm engine shipped to
browsers. Both are derivative works of OrcaSlicer, BambuStudio, PrusaSlicer and
Slic3r, which are AGPL-3.0.

- This alone forces every distributed or network-served build to be AGPL-3.0.
- Several C++ dependencies are GPL-3.0-or-later as well: CGAL's mesh packages, MCUT, and admesh (GPL-2.0-or-later). GPLv3 §13 and AGPLv3 §13 allow them to be combined with AGPL code, so they don't change the outcome. They only add more copyleft holders.

## Can it be relicensed?

No, not as long as it contains libslic3r: its copyright is held by thousands of
contributors across four projects, with no agreement that would let anyone
relicense it. CGAL's GPL packages and MCUT add more holders.

Parts adapted from other AGPL work, which stay AGPL whatever happens to the rest:

- the `wasm/` build pieces from the orcaslicer-wasm repositories, and
  `wasm/patches/orca-wasm.patch`;
- the G-code allowlists in `src/gcode/data/*.json`, derived from OrcaSlicer's and
  BambuStudio's vendor profiles.

## What a build has to carry

- **An offer of the source, for the exact version running (AGPL §13).** The
  "Source code" link on every page points at the commit the build came from.
  Someone running a modified version sets `FARMSLICER_SOURCE_URL` to their own
  source. A served build must therefore be a pushed commit, never a `-dirty` one.
- **The complete source of the browser engine (§6).** Every browser that opens the
  Slice page receives object code, so the repository at that commit has to hold
  the submodule pin, the patch, the toolchain scripts, and the dependency versions
  and URLs.
- **A source bundle per release.** Upstream tarball URLs can disappear, so publish
  the repository at the tag, the submodule, and the downloaded dependency archives
  (Orca's `DL_CACHE` and `wasm/toolchain`'s downloads) with each release.
  `scripts/source-bundle.sh` makes it and `release.yml` attaches it. The first
  release, 0.1.0 (2026-12-30), has it (`plans/first-release.md`).
- **Third-party notices**, in the image and in `dist/web`
  (`plans/licence-paperwork.md`).

## Gaps the audit found

All closed:

- [x] No source link in the app: added in `69c5cd5`
- [x] OpenSSL 1.1.1w in the server binary: `plans/openssl-in-deps.md`
- [x] No third-party notices, no licence metadata, a stale notice in `wasm/`:
      `plans/licence-paperwork.md`
- [x] Bambu's error texts shipped without a licence: fetched at run time now
      (`plans/printer-error-messages.md`)

## Dependency license audit

As of 2026-10-26. `THIRD-PARTY-NOTICES.txt` is the current list; `wasm/toolchain`
and the Dockerfile hold the current versions.

### C++ linked into the server binary (`build.rs`) and, where marked, into the wasm engine

| Component (version) | License | Copyleft? | Linked | Notes |
| --- | --- | --- | --- | --- |
| libslic3r, OrcaSlicer v2.4.2 (`extern/OrcaSlicer`) | AGPL-3.0 (some files "or higher") | **Strong, network** | static, wasm | Decides the license of the whole |
| CGAL 5.6.3 (wasm also 6.1) | Kernel LGPL-3.0+. Polygon_mesh_processing, Surface_mesh, mesh_segmentation, triangulations, arrangements GPL-3.0+ (commercial from GeometryFactory) | **Strong** | static, wasm | libslic3r includes PMP (9×), Surface_mesh, mesh_segmentation, Constrained_Delaunay_triangulation_2, Arr_segment_traits_2 |
| MCUT (`deps_src/mcut`) | GPL-3.0 or commercial | **Strong** | static, wasm | Mesh boolean ops |
| admesh (`deps_src/admesh`) | GPL-2.0-or-later | **Strong** | static, wasm | "or later" makes it GPLv3-compatible |
| minilzo (`deps_src/minilzo`) | GPL-2.0-or-later | Strong | built, **not** in `build.rs`'s link list | Desktop-only, apparently |
| libnest2d (`deps_src/libnest2d`) | LGPL-3.0 | Weak | static | Arrange (native only) |
| GMP 6.2.1 | LGPL-3.0+ / GPL-2.0+ | Weak | static, wasm | Static LGPL is satisfied by shipping full source and build scripts |
| MPFR 4.2.2 | LGPL-3.0+ | Weak | static, wasm | As above |
| OCCT 7.6.0 | LGPL-2.1 + OCCT exception | Weak | static | STEP import |
| NLopt 2.5.0 (wasm 2.9.1) | MIT core, some algorithms LGPL-2.1 | Weak | static, wasm | |
| libnoise 1.0 (Orca fork) | LGPL-2.1 | Weak | static, wasm | |
| OpenVDB (tamasmeszaros fork, pre-Apache) | MPL-2.0 | File-level | static | Newer upstream OpenVDB moved to Apache-2.0 |
| Eigen 5.0.1, libigl | MPL-2.0 | File-level | header-only, wasm | |
| oneTBB 2021.5 | Apache-2.0 | No | static, wasm-mt | |
| Boost 1.84 | BSL-1.0 | No | static, wasm | |
| OpenCV 4.6.0 (`opencv_world`) | Apache-2.0 (bundled 3rdparty: BSD/zlib) | No | static | |
| Draco 1.5.7 | Apache-2.0 | No | static | |
| Blosc 1.17, OpenEXR/Half 2.5.5 | BSD-3-Clause | No | static | |
| Qhull 8.0.2 | Qhull licence (permissive) | No | static, wasm | |
| Clipper, Clipper2 | BSL-1.0 | No | static, wasm | |
| glu-libtess | SGI Free Software License B 2.0 | No | static | GPL-compatible |
| Cereal 1.3.0 | BSD-3-Clause | No | header-only, wasm | |
| Expat, miniz, qoi, semver, nanosvg | MIT / zlib | No | static, wasm | |
| FreeType 2.12.1 | FTL or GPL-2.0 | No (FTL) | static | FTL has a credit clause |
| libpng 1.6.35, zlib 1.2.11, libjpeg-turbo 3.0.1 | libpng / zlib / IJG+BSD | No | static | |
| fontconfig | MIT-like | No | dynamic (system) | |
| glibc, libstdc++ | LGPL / GPL + runtime exception | system libraries | dynamic | Excluded from Corresponding Source |

None of these forbid AGPL distribution. OrcaSlicer's OpenSSL 1.1.1w (GPL-incompatible) and libcurl
were linked too until `plans/openssl-in-deps.md` took them out.

The GPL and LGPL parts mean the shipped program must stay under a GPL-family
licence even if libslic3r somehow didn't. The licence has to be AGPL-3.0 because
of libslic3r.

### Rust crates

Source: `cargo metadata --format-version 1 --locked`, 345 resolved packages,
all targets.

| License | Count | Packages of note |
| --- | --- | --- |
| MIT and/or Apache-2.0 (all spellings) | ~285 | |
| MIT / Apache / ISC / BSD / Zlib / 0BSD / BSL / Unlicense variants | ~40 | `ring` (Apache-2.0 AND ISC), `rustls*`, `subtle`, `matchit`, `encoding_rs` |
| Unicode-3.0 | 18 | `icu_*`, `zerovec`, `yoke` (notice required) |
| **MPL-2.0** | 5 | `webauthn-rs`, `webauthn-rs-core`, `webauthn-rs-proto`, `webauthn-attestation-ca`, `base64urlsafedata` |
| CDLA-Permissive-2.0 | 1 | `webpki-roots` (Mozilla's root list; include the licence text) |
| MIT OR Apache-2.0 OR LGPL-2.1+ | 2 | `r-efi` (take MIT) |
| Bundled C | | SQLite via `libsqlite3-sys` (public domain). OpenSSL 3.6.3 via `openssl-src` (Apache-2.0) |
| (none) | 1 | `farmslicer` itself; `Cargo.toml` has had the field since |

No GPL, AGPL, EPL or CDDL crates.

MPL-2.0 is file-level copyleft and explicitly compatible with (A)GPL. FarmSlicer
uses webauthn-rs unmodified, so the only duty is to tell recipients where its
source is, which third-party notices do.

### npm (web)

Source: every `package.json` under `web/node_modules`, 210 packages, which
includes dev tools.

| License | Count | Shipped to browsers? |
| --- | --- | --- |
| MIT | 166 | Runtime deps: `react`, `react-dom`, `react-router`, `three`, `@react-three/fiber`, `@react-three/drei` and its tree, `@simplewebauthn/browser` (all MIT) |
| Apache-2.0, ISC, BSD-2/3, 0BSD | 39 | some |
| MPL-2.0 | 2 | `lightningcss` (Vite's CSS tool): build only |
| CC-BY-4.0 | 1 | `caniuse-lite`: build only |
| BlueOak-1.0.0 | 1 | `minimatch`: build only |
| no `license` field | 1 | `webgl-constants@1.1.1` (from `detect-gpu`, via drei): its `LICENSE` file is MIT |

No copyleft reaches the browser bundle except FarmSlicer's own AGPL code and the
wasm engine.

### Bundled data

| Data | Source / licence | Notes |
| --- | --- | --- |
| Vendor profiles, `resources/profiles` (133 entries, about 11k profiles) | Part of OrcaSlicer's repository, AGPL-3.0 as distributed. Many were contributed by printer vendors. | Fine to ship. Vendors' names are their trademarks: use them nominatively only. |
| `resources/info`, `resources/flush` | OrcaSlicer, AGPL-3.0 | In the image and in the wasm `.data` |
| `resources/fonts/Sarabun-SemiBold.ttf` | SIL OFL 1.1 (`resources/fonts/OFL.txt`) | The image ships OFL.txt. The wasm `.data` preloads only the TTF: add OFL.txt to the notices page. |
| `src/gcode/data/orca.json`, `bambustudio.json` (harvested) | Derived from OrcaSlicer and BambuStudio vendor profiles, both AGPL-3.0 | Fine: AGPL into AGPL |
| `src/gcode/data/slicer.json`, `printers.json` | FarmSlicer's own | |
