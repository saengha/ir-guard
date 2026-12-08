#!/usr/bin/env bash
# Re-sync the vendored copy of saengha/software-control-ir at a given commit.
#   scripts/sync-vendor.sh 9284ae10db967b0a206f69967f08ec60d4b06fe2
set -euo pipefail

COMMIT="${1:-9284ae10db967b0a206f69967f08ec60d4b06fe2}"
URL="https://github.com/saengha/software-control-ir.git"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/vendor/software-control-ir"
TMP="$(mktemp -d)"

cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

git clone --quiet --no-checkout "$URL" "$TMP"
git -C "$TMP" checkout --quiet "$COMMIT"

rm -rf "$DEST/src" "$DEST/schema"
mkdir -p "$DEST"
cp -R "$TMP/src" "$DEST/src"
cp -R "$TMP/schema" "$DEST/schema"
cp "$TMP/package.json" "$DEST/package.json"
cp "$TMP/README.md" "$DEST/README.md"
cp "$TMP/LICENSE" "$DEST/LICENSE"

printf '%s\n' "$COMMIT" > "$DEST/COMMIT"

echo "vendored software-control-ir @ $COMMIT into $DEST"
echo "run: npm run typecheck && npm test"
