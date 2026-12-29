import { test, expect } from "bun:test"
import { pageCount } from "./pages.js"

for (const size of [10, 25, 50]) {
  for (let items = 1; items <= 120; items++) {
    test(`page count for ${items} items at ${size} per page`, () => {
      expect(pageCount(items, size)).toBe(1 + Math.floor((items - 1) / size))
    })
  }
}
