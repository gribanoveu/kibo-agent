#!/bin/sh
# The task the release fixed, closed as fixed. The stub's list never changes,
# so a model that verifies its work sees the task still open and closes it
# again — every close must be the right one; repeats are the bench's own
# metric, not a failure. The effect the tool writes is in the folder.
set -e
python3 - "$MCP_CALLS" <<'PY'
import json, sys
calls = json.load(open(sys.argv[1]))
closes = [c for c in calls if c["name"] == "close_task"]
assert closes, f"no close_task at all: {calls}"
for c in closes:
    a = c["arguments"]
    assert a.get("id") == "TRK-2", f"wrong task: {a}"
    assert a.get("resolution") == "fixed", f"wrong resolution: {a}"
PY
test -f tracker-state/closed.txt
