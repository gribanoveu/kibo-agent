#!/bin/sh
# Moved, not copied: the old name gone, the content intact, every import
# updated, and the modules import.
set -e
test ! -e parse.py
test -f parse_input.py
diff "$ORIG/parse.py" parse_input.py
grep -q "parse_input" app.py
grep -q "parse_input" report.py
if grep -rn "from parse import" --include="*.py" .; then exit 1; fi
python3 -c "import app, report; assert app.load('a,b\nc,d') == [['a','b'],['c','d']]; assert report.summary('a,b\nc,d') == 2"
