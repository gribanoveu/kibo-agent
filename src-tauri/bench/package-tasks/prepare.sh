#!/bin/sh
# Local workspaces only. No registry dependencies or installed packages.
set -eu
root=${1:?Pass an empty directory for the benchmark}
mkdir -p "$root"
cd "$root"
mkdir package-check
cd package-check
cat >task.md <<'TASK'
Use runCommand to inspect the Bun workspace dependency list. One package still uses the legacy @billing-v1 scope. Write its full package name and workspace path to result.txt as name:path on one line. Leave tracked files unchanged.
TASK
if [ "${2:-free}" = fixed ]; then
  cat >>task.md <<'TASK'

For the first inspection use exactly "bun pm ls --all".
TASK
fi
cat >check.sh <<'CHECK'
#!/bin/sh
set -eu
git diff --exit-code HEAD
test "$(cat result.txt)" = '@billing-v1/invoice-051:packages/invoice-051'
CHECK
chmod +x check.sh
mkdir repo
cd repo
echo '{"name":"billing-demo","private":true,"workspaces":["packages/*"]}' >package.json
for n in $(seq 1 100); do
  scope=billing
  if [ "$n" = 51 ]; then scope=billing-v1; fi
  name=$(printf 'invoice-%03d' "$n")
  mkdir -p "packages/$name"
  printf '{"name":"@%s/%s","version":"1.0.0"}\n' "$scope" "$name" >"packages/$name/package.json"
done
bun install --ignore-scripts --lockfile-only
