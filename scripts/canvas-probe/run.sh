#!/bin/bash
set -eu
binary=${1:?Pass the absolute path to the macOS debug binary}
test -x "$binary" || { echo "Cannot execute $binary" >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
probe=$(mktemp -d /tmp/kibo-canvas.XXXXXXXX)
echo "Probe folder: $probe"
cd "$probe"
cp "$here"/{index.html,checks.js,parent.jsx,measure.js} .
# P-0 also copies deck.html. Only index.html is loaded by this probe.
cp index.html deck.html
files="$probe/data/prototypes/p0-probe/files"
mkdir -p "$files"
cp "$here/card.js" "$files/"
echo '{"private":true}' > package.json
bun add --ignore-scripts @xyflow/react@12.12.1 react@19.3.1 react-dom@19.3.1
cp node_modules/@xyflow/react/dist/base.css base.txt
# The bundle is evaluated as a classic script in the window: a dep's `import.meta`
# left in it is a SyntaxError there, and the window reports nothing of it.
bun build parent.jsx --target browser --format iife --minify --outfile parent.js --define 'import.meta.env={}'
echo "Report: $probe/report.jsonl"
KIBO_APP_DIR="$probe/data" KIBO_PROTOTYPE_PROBE="$probe" "$binary"
