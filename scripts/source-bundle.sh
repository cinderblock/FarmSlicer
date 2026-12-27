#!/usr/bin/env bash
# The complete source of a release: this repository and the OrcaSlicer submodule
# at the release's commit, plus the source archives of the C++ libraries both
# engines are built from, in the places the builds look for them. Those archives
# are on servers FarmSlicer doesn't control, so a release carries its own copy
# (AGPL section 6; plans/licensing.md).
#
#   scripts/source-bundle.sh <version> <output dir>   # e.g. 0.1.0 dist/release
#
# Bundles the checked-out commit, never uncommitted changes. Needs git, Docker,
# curl, python3, xz, and about 3 GB of disk.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
version="${1:?usage: $0 <version> <output dir>}"
out="${2:?usage: $0 <version> <output dir>}"
mkdir -p "$out"; out="$(cd "$out" && pwd)"

commit="$(git rev-parse HEAD)"
orca="$(git rev-parse HEAD:extern/OrcaSlicer)"
[[ "$(git -C extern/OrcaSlicer rev-parse HEAD)" == "$orca" ]] \
  || { echo "extern/OrcaSlicer isn't at $orca: git submodule update --init" >&2; exit 1; }

name="farmslicer-$version-source"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
tree="$work/$name"
mkdir "$tree"

git archive "$commit" | tar -x -C "$tree"
git -C extern/OrcaSlicer archive "$orca" | tar -x -C "$tree/extern/OrcaSlicer"

echo "== the server engine's dependencies"
docker build --target orca-sources --output "$tree/extern/OrcaSlicer/deps" "$tree"
echo "== the browser engine's dependencies"
bash "$tree/wasm/toolchain/build-deps.sh" downloads

cat > "$tree/SOURCE-BUNDLE.txt" <<TXT
FarmSlicer $version, complete source

FarmSlicer   https://github.com/cinderblock/FarmSlicer
             commit $commit
OrcaSlicer   https://github.com/OrcaSlicer/OrcaSlicer
             commit $orca (in extern/OrcaSlicer)

It also holds the source archives of the C++ libraries FarmSlicer is built from:
  extern/OrcaSlicer/deps/DL_CACHE   for the server
  wasm/toolchain/downloads          for the browser engine
SOURCE-ARCHIVES.sha256 has their checksums. The builds use these copies instead
of downloading them, except emscripten-ports: Emscripten fetches those four
itself, at the same versions.

Not included, and downloaded while building: the build tools (compilers, CMake,
Emscripten, Rust, Bun, and the Ubuntu base image), and the Rust and JavaScript
packages, which Cargo.lock and web/bun.lock pin by checksum on crates.io and npm.

To build the image, on 64-bit x86 Linux with Docker:

  bash wasm/toolchain/bootstrap.sh
  bash wasm/toolchain/build-deps.sh all
  WASM_THREADS=1 bash wasm/toolchain/build-deps.sh all-mt
  bash wasm/build.sh all
  docker build --build-arg GIT_SHA=$commit -t farmslicer .

README.md ("Building") says more. The licences are in LICENSE and NOTICE.
TXT

(cd "$tree" && find extern/OrcaSlicer/deps/DL_CACHE wasm/toolchain/downloads -type f -print0 \
  | LC_ALL=C sort -z | xargs -0 sha256sum) > "$work/sums"
mv "$work/sums" "$tree/SOURCE-ARCHIVES.sha256"

echo "== packing"
# The same commit packs to the same tar: sorted, no owners, the commit's date.
tar --sort=name --owner=0 --group=0 --numeric-owner --mode=u=rwX,go=rX \
  --mtime="@$(git show -s --format=%ct "$commit")" -C "$work" -cf - "$name" \
  | xz -T0 -6 > "$out/$name.tar.xz"
ls -l "$out/$name.tar.xz"
