Run `bun test` before editing to check the current suite. The pagination helper should return zero pages for an empty list. Fix that case in pages.js, add a regression test in pages.test.js, and run `bun test` again. Keep the existing cases and the public API. No packages are needed.

Use runCommand with exactly `bun test` both times. Keep stdout and stderr separate and let the tool handle the report. Do not add pipes, redirections, flags or other commands.
