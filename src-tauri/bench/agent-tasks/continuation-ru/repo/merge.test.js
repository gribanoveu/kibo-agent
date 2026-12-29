import { test, expect } from "bun:test"
import { mergeTasks } from "./merge.js"

test("deduplicate tasks across lists", () => {
  const t = { id: 1, title: "Work" }
  expect(mergeTasks([t], [t])).toEqual([t])
})
