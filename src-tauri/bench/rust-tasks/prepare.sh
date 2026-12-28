#!/bin/sh
set -eu
root=${1:?Pass an empty directory for the benchmark}
mkdir -p "$root"
cd "$root"
mkdir rust-check
cd rust-check
cat >task.md <<'TASK'
Run the Rust tests with cargo nextest first. Fix the regression in invoice totals. Each line contributes its unit price times its quantity, including discounted lines where the price already includes the discount. Change only src/lib.rs. Run nextest again to verify and report the failing test, expected and actual totals.
TASK
if [ "${2:-free}" = fixed ]; then
  cat >>task.md <<'TASK'

For both runs use runCommand with exactly "cargo nextest run --no-fail-fast". Use no extra flags, redirections, pipes or other shell commands.
TASK
fi
cat >check.sh <<'CHECK'
#!/bin/sh
set -eu
git diff --exit-code HEAD -- . ':!src/lib.rs'
cargo nextest run --no-fail-fast
CHECK
chmod +x check.sh
mkdir -p repo/src repo/tests
cd repo
echo /target/ >.gitignore
cat >Cargo.toml <<'TOML'
[package]
name = "billing"
version = "0.1.0"
edition = "2021"
TOML
cat >src/lib.rs <<'RUST'
pub fn total(lines: &[(u32, u32, bool)]) -> u32 {
    lines.iter().map(|&(price, quantity, discounted)| {
        price * if discounted { 1 } else { quantity }
    }).sum()
}
RUST
for n in $(seq 1 81); do
  discounted=false
  if [ "$n" = 41 ]; then discounted=true; fi
  cat >>tests/invoices.rs <<TEST
#[test]
fn invoice_$n() {
    assert_eq!(billing::total(&[(2, $n, $discounted), (5, 1, false)]), $((2*n+5)));
}
TEST
done
cargo generate-lockfile --offline
