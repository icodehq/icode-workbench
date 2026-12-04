#!/usr/bin/env bash
# Build a deployable iCode Web bundle with the Web client embedded.
#
#   VERSION=0.47.0-dev.1 ARCHS="amd64 arm64" ./scripts/package-web.sh
#
# Output: <repo>/dist/icode-web-<version>-linux-<arch>.tar.gz (+ .sha256)
set -Eeuo pipefail

SERVER_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_DIR="$(cd -- "$SERVER_DIR/.." && pwd)"
OUT_DIR="${OUT_DIR:-$REPO_DIR/dist}"
ARCHS="${ARCHS:-amd64}"
VERSION="${VERSION:-$(node -p "require('$REPO_DIR/package.json').version")-dev}"
VERSION="${VERSION#v}"

if [[ ! -x "$SERVER_DIR/web/node_modules/.bin/vite" ]]; then
  echo "Web dependencies are missing; run: (cd server/web && pnpm install --ignore-workspace --frozen-lockfile)" >&2
  exit 1
fi

echo "Building Web client..."
(cd "$SERVER_DIR/web" && pnpm --ignore-workspace build)

mkdir -p "$OUT_DIR"
for arch in $ARCHS; do
  name="icode-web-$VERSION-linux-$arch"
  stage="$OUT_DIR/$name"
  echo "Packaging $name..."
  rm -rf "$stage"
  mkdir -p "$stage/bin"
  (
    cd "$SERVER_DIR"
    CGO_ENABLED=0 GOOS=linux GOARCH="$arch" \
      go build -tags webdist -trimpath -ldflags "-s -w -X main.version=$VERSION" \
      -o "$stage/bin/icode-api" ./cmd/icode-api
    CGO_ENABLED=0 GOOS=linux GOARCH="$arch" \
      go build -tags webdist -trimpath -ldflags "-s -w -X main.version=$VERSION" \
      -o "$stage/bin/icodelet" ./cmd/icodelet
  )
  install -m 0755 "$SERVER_DIR/deploy/start.sh" "$stage/start.sh"
  install -m 0755 "$SERVER_DIR/deploy/stop.sh" "$stage/stop.sh"
  install -m 0755 "$SERVER_DIR/deploy/status.sh" "$stage/status.sh"
  install -m 0644 "$SERVER_DIR/deploy/icode.env.example" "$stage/icode.env.example"
  install -m 0644 "$SERVER_DIR/deploy/README.md" "$stage/README.md"
  install -m 0644 "$SERVER_DIR/deploy/icode-web.service" "$stage/icode-web.service"
  printf '%s\n' "$VERSION" > "$stage/VERSION"
  mkdir -p "$stage/data"
  tar -czf "$OUT_DIR/$name.tar.gz" -C "$OUT_DIR" "$name"
  rm -rf "$stage"
  (cd "$OUT_DIR" && sha256sum "$name.tar.gz" > "$name.tar.gz.sha256")
  echo "  $OUT_DIR/$name.tar.gz"
done
