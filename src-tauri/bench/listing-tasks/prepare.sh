#!/bin/sh
# One unusually short export in a directory of equally named daily reports.
set -eu
root=${1:?Pass an empty directory for the benchmark}
mkdir -p "$root"
cd "$root"
mkdir listing-check
cd listing-check
cat >task.md <<'TASK'
Use runCommand to compare line counts for the CSV exports under reports. Find the only export shorter than the others. Write its relative path and line count to result.txt as path:count on a single line. Leave all exports unchanged.
TASK
if [ "${2:-free}" = fixed ]; then
  cat >>task.md <<'TASK'

For the first comparison use exactly "wc -l reports/enterprise/billing/reconciliation/monthly/production/*.csv".
TASK
fi
dir=reports/enterprise/billing/reconciliation/monthly/production
mkdir -p "repo/$dir"
for n in $(seq 1 120); do
  file=$(printf 'invoice-%03d.csv' "$n")
  rows=12
  if [ "$n" = 61 ]; then rows=7; fi
  seq 1 "$rows" >"repo/$dir/$file"
done
cat >check.sh <<'CHECK'
#!/bin/sh
set -eu
git diff --exit-code HEAD
test "$(cat result.txt)" = 'reports/enterprise/billing/reconciliation/monthly/production/invoice-061.csv:7'
CHECK
chmod +x check.sh
