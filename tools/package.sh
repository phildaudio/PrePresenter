#!/usr/bin/env bash
# Build dist/PrePresenter-<version>.zip with manifest.json at the top of the zip.
# Unzip it and choose the unzipped folder in Chrome's "Load unpacked".
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
ver="$(node -p "require('$root/extension/manifest.json').version")"
out="$root/dist/PrePresenter-$ver.zip"
mkdir -p "$root/dist"
rm -f "$out"
cd "$root/extension"
zip -qr -X "$out" . -x '.*' -x '*/.*'
unzip -l "$out" | grep -q ' manifest.json$' || { echo "manifest.json is not at the top of the zip" >&2; exit 1; }
echo "$out"
