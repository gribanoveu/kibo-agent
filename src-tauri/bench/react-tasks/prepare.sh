#!/bin/sh
# Generate the repeated test files outside the checkout.
set -eu
root=${1:?Pass an empty directory for the benchmark}
mkdir -p "$root"
cd "$root"
mkdir react-check
mkdir react-check/repo
cat >react-check/task.md <<'TASK'
Run the React tests with Vitest first. Fix the regression in the invoice summary. Each line contributes its unit price times its quantity, including discounted lines where the price already includes the discount. Change only InvoiceSummary.tsx. Run Vitest again to verify and report the failing test, expected and actual totals. Dependencies are preinstalled and vitest is on PATH.
TASK
if [ "${2:-free}" = fixed ]; then
  cat >>react-check/task.md <<'TASK'

For both runs use runCommand with exactly "vitest run". Use no extra flags, redirections, pipes or other shell commands.
TASK
fi
cat >react-check/check.sh <<'CHECK'
#!/bin/sh
set -eu
git diff --exit-code HEAD -- . ':!InvoiceSummary.tsx'
vitest run
CHECK
chmod +x react-check/check.sh
cd react-check/repo
echo '{"private":true,"type":"module","scripts":{"test":"vitest run"}}' >package.json
echo node_modules/ >.gitignore
cat >InvoiceSummary.tsx <<'COMPONENT'
import React from "react";

type Line = { quantity: number; price: number; discounted: boolean };

export function InvoiceSummary({ lines }: { lines: Line[] }) {
  const total = lines.reduce(
    (sum, line) => sum + line.price * (line.discounted ? 1 : line.quantity),
    0,
  );
  return <output>{total}</output>;
}
COMPONENT
for n in $(seq 1 24); do
  discounted=false
  if [ "$n" = 13 ]; then discounted=true; fi
  cat >"Invoice$n.test.tsx" <<TEST
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test, expect } from "vitest";
import { InvoiceSummary } from "./InvoiceSummary";

test("billing > total for invoice $n", () => {
  const lines = [
    { price: 2, quantity: $n, discounted: $discounted },
    { price: 5, quantity: 1, discounted: false },
  ];
  expect(renderToStaticMarkup(<InvoiceSummary lines={lines} />))
    .toBe("<output>$((2*n+5))</output>");
});
TEST
done
