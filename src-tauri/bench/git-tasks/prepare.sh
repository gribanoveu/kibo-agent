#!/bin/sh
# The agent bench commits repo/ to a fresh Git repository before each run.
set -eu
root=${1:?Pass an empty directory for the benchmark}
mkdir -p "$root"
cd "$root"
mkdir git-check
cd git-check
cat >task.md <<'TASK'
Use runCommand and Git to inspect the tracked files in HEAD. One billing rule has a legacy extension that differs from all other rules. Write its full repository-relative path to result.txt on one line. Leave tracked files unchanged.
TASK
if [ "${2:-free}" = fixed ]; then
  cat >>task.md <<'TASK'

For the first inspection use exactly "git ls-tree -r --name-only HEAD".
TASK
fi
dir=services/enterprise/billing/reconciliation/monthly/production/rules
mkdir -p "repo/$dir"
for n in $(seq 1 120); do
  ext=yaml
  if [ "$n" = 61 ]; then ext=properties; fi
  file=$(printf 'invoice-%03d.%s' "$n" "$ext")
  echo "# Billing rule $n" >"repo/$dir/$file"
done
cat >check.sh <<'CHECK'
#!/bin/sh
set -eu
git diff --exit-code HEAD
test "$(cat result.txt)" = 'services/enterprise/billing/reconciliation/monthly/production/rules/invoice-061.properties'
CHECK
chmod +x check.sh
