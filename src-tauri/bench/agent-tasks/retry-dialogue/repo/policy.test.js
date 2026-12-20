import { expect, test } from "bun:test"
import { delay } from "./policy.js"

test("default first delay", () => expect(delay(0)).toBe(250))
