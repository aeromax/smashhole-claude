#!/bin/bash
# Usage: scripts/menu-art.sh <modes|maps> <id>  — regenerates one menu image from scripts/menu-art.md.
set -euo pipefail
cd "$(dirname "$0")/.."
kind=$1 id=$2
style=$(sed -n 's/^Style (prefixed to every prompt): //p' scripts/menu-art.md)
subject=$(awk -v k="## $kind" -v id="$id" '$0==k{on=1;next} /^## /{on=0} on && $1==id {sub(/^[^|]*\| /,""); print}' scripts/menu-art.md)
[ -n "$subject" ] || { echo "no prompt for $kind/$id" >&2; exit 1; }
tmp=$(mktemp -d)
codex exec -s workspace-write --skip-git-repo-check -C "$tmp" "Use your image generation tool to create one image: $style Subject: $subject. Save the image file as $tmp/out.png and print its path." >/dev/null
mkdir -p "content/graphics/menu/$kind"
cwebp -quiet -q 82 -resize 1280 720 "$tmp/out.png" -o "content/graphics/menu/$kind/$id.webp"
rm -rf "$tmp"
echo "content/graphics/menu/$kind/$id.webp"
