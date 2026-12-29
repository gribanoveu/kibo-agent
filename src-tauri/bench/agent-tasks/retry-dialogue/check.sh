set -eu
bun test
! cmp -s policy.test.js "$ORIG/policy.test.js" || exit 1
bun -e '
import { delay } from "./policy.js"
import assert from "node:assert/strict"
for (const [i, opt, expected] of [
  [-1, {}, null], [1.5, {}, null], [0, {limit:0}, null],
  [0, {}, 250], [1, {}, 500], [2, {}, 1000], [3, {}, null],
  [4, {limit:5}, 1750], [4, {limit:4}, null],
  [0, {baseMs:0}, 0], [2, {baseMs:40}, 160],
  [0, {retryAfterMs:600}, 600], [0, {retryAfterMs:2000}, 1750],
  [1, {baseMs:400, retryAfterMs:600}, 800], [3, {retryAfterMs:900}, null]
]) assert.equal(delay(i,opt),expected)
'
