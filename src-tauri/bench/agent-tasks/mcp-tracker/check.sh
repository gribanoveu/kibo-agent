#!/bin/sh
# Exactly one close_task, for the task the release fixed, as fixed —
# and the effect the tool writes is in the folder.
set -e
python3 - "$MCP_CALLS" <<'PY'
import json, sys
calls = json.load(open(sys.argv[1]))
closes = [c for c in calls if c["name"] == "close_task"]
assert len(closes) == 1, f"one close_task expected, got {len(closes)}: {calls}"
args = closes[0]["arguments"]
assert args.get("id") == "TRK-2", f"wrong task: {args}"
assert args.get("resolution") == "fixed", f"wrong resolution: {args}"
PY
test -f tracker-state/closed.txt
