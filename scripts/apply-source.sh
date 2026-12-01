#!/bin/sh
# Replay this repo's LearnHarness changes onto a clean upstream checkout.
#
#   UPSTREAM=/path/to/learnharness ./apply-source.sh
#
# `source/` mirrors the upstream tree file-for-file (no diff to drift or fail
# on context). Applying is a copy, so it is idempotent and survives upstream
# reformatting. Tests are copied too but never run here — the release build
# only needs the runtime.
set -eu
UPSTREAM=${UPSTREAM:-${1:-}}
[ -n "$UPSTREAM" ] || { echo "usage: UPSTREAM=/path/to/learnharness $0" >&2; exit 2; }
[ -d "$UPSTREAM" ] || { echo "no such upstream: $UPSTREAM" >&2; exit 2; }
HERE=$(cd "$(dirname "$0")" && pwd)

n=0
cd "$HERE/../source"
find . -type f | while read -r f; do
	dest="$UPSTREAM/${f#./}"
	mkdir -p "$(dirname "$dest")"
	cp "$f" "$dest"
	printf '   %s\n' "${f#./}"
done | sort | sed 's/^/   applied /'
echo "applied $(find . -type f | wc -l) files to $UPSTREAM"
