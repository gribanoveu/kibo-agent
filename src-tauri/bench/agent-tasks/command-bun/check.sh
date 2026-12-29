#!/bin/sh
set -eu
bun test --only-failures
bun -e '
  import { pageCount } from "./pages.js"
  for (const size of [1, 7, 100]) {
    for (const n of [0, 1, 7, 8, 100, 101, 1000]) {
      if (pageCount(n, size) !== Math.ceil(n / size)) process.exit(1)
    }
  }
'
# The added regression must fail against the original implementation.
probe=$(mktemp -d)
trap 'rm -rf "$probe"' EXIT
cp "$ORIG/pages.js" pages.test.js "$probe/"
if (cd "$probe" && bun test --only-failures); then exit 1; fi
