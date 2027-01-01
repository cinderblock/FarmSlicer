#!/usr/bin/env bash
# Record the demo's data from a FarmSlicer image (web/demo/README.md):
#
#   web/demo/record/record.sh ghcr.io/cinderblock/farmslicer:latest [folder]
#
# The folder defaults to web/demo/recording (gitignored). Needs Docker and
# Bun; takes a few minutes, mostly slicing.
#
# The server and the fake printers share one network namespace on a network
# of their own with no way out (--internal), so they can't reach, or find, a
# real printer. The server's data is a new volume, gone at the end.
set -euo pipefail

image="${1:?which image?}"
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
out="${2:-$repo/web/demo/recording}"
name="farmslicer-demo-$$"
url="http://localhost:9337"

cleanup() {
  code=$?
  if [ "$code" -ne 0 ]; then
    echo "--- the server's log ---" >&2
    docker logs --tail 60 "$name-app" >&2 || true
  fi
  docker rm -f "$name-app" "$name-bambu" "$name" >/dev/null 2>&1 || true
  docker volume rm "$name" "$name-orca" >/dev/null 2>&1 || true
  docker network rm "$name" >/dev/null 2>&1 || true
  exit "$code"
}
trap cleanup EXIT

mkdir -p "$out/models" "$out/resources" "$out/files"
find "$out/files" -name '*.bin' -delete
(cd "$repo/web" && bun demo/record/models.ts "$out/models")

# Only the profiles the demo needs, from the image itself: a new volume
# starts with what the image has at its path.
docker volume create "$name-orca" >/dev/null
docker run --rm --entrypoint true -v "$name-orca:/app/extern/OrcaSlicer/resources" "$image"
docker run --rm --network none -u "$(id -u):$(id -g)" -v "$repo:/repo:ro" -v "$name-orca:/orca:ro" -v "$out:/out" \
  node:24 node /repo/web/demo/record/profiles.mjs /orca /out/resources

docker network create --internal "$name" >/dev/null
docker volume create "$name" >/dev/null
# First mounted by the image itself, so the volume gets its owner.
docker run --rm --entrypoint true -v "$name:/app/data" "$image"
docker build -q -t farmslicer-demo-bambu ${FARMSLICER_DEMO_LABEL:+--label "$FARMSLICER_DEMO_LABEL"} "$repo/tests/fake-printer" >/dev/null
# Owns the network namespace, and runs the scripts.
docker run -d --name "$name" --network "$name" --init \
  -v "$repo:/repo:ro" -v "$out:/out" -v "$name:/data" \
  node:24 sleep infinity >/dev/null
docker run -d --name "$name-bambu" --network "container:$name" farmslicer-demo-bambu >/dev/null
docker run -d --name "$name-app" --network "container:$name" \
  -e ORCA_RESOURCES_DIR=/resources -v "$out/resources:/resources:ro" -v "$name:/app/data" \
  "$image" >/dev/null

run() { docker exec "$name" node --disable-warning=ExperimentalWarning "/repo/web/demo/record/$1" "${@:2}"; }
healthy() {
  for _ in $(seq 1 120); do
    docker exec "$name" curl -sf "$url/api/health" >/dev/null && return
    sleep 0.5
  done
  echo "the server doesn't start" >&2
  return 1
}

healthy
run seed.mjs "$url" /out/models /tmp/notes.json
docker stop "$name-app" >/dev/null
docker exec -u "$(docker exec "$name" stat -c %u /data/farmslicer.db)" "$name" \
  node --disable-warning=ExperimentalWarning /repo/web/demo/record/backdate.mjs /data/farmslicer.db /tmp/notes.json
docker start "$name-app" >/dev/null
healthy
run capture.mjs "$url" /tmp/notes.json /out
docker exec "$name" chown -R "$(id -u):$(id -g)" /out
(cd "$repo/web" && bun demo/record/finish.ts "$out")
du -sh "$out"
