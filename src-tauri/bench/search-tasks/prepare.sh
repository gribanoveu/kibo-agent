#!/bin/sh
# Generate a disposable search task with a match in the middle of a long report.
set -eu
root=${1:?Pass an empty directory for the benchmark}
mkdir -p "$root"
cd "$root"
mkdir search-check
cd search-check
cat >task.md <<'TASK'
Use runCommand to search the config directory for billing_route with line numbers. Identify the only route with a nonstandard timeout. Write its relative path, line number and full source line to result.txt in path:line:text format, one line only. Leave existing files unchanged.
TASK
if [ "${2:-free}" = fixed ]; then
  cat >>task.md <<'TASK'

For the search use exactly "grep -rn billing_route config | head -n 100".
TASK
fi
file=config/services/enterprise/billing/regions/production/routes.conf
mkdir -p "repo/$(dirname "$file")"
for n in $(seq 1 100); do
  timeout=30
  if [ "$n" = 51 ]; then timeout=90; fi
  echo "billing_route_$n timeout=$timeout" >>"repo/$file"
done
cat >check.sh <<'CHECK'
#!/bin/sh
set -eu
git diff --exit-code HEAD
test "$(cat result.txt)" = 'config/services/enterprise/billing/regions/production/routes.conf:51:billing_route_51 timeout=90'
CHECK
chmod +x check.sh
