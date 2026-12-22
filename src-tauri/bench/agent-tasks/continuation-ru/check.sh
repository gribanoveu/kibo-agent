set -eu
bun test
if cmp -s merge.test.js "$ORIG/merge.test.js"; then exit 1; fi
bun -e '
import { mergeTasks } from "./merge.js"
import assert from "node:assert/strict"
const a=Object.freeze({ id: 0, title:"X", extra:1 })
const b=Object.freeze({ id: 9, title:"X" })
const c=Object.freeze({ title:"X" })
const left=Object.freeze([b,a,c])
const right=Object.freeze([{id:0,title:"Y"},c,b,{id:5,title:"X"}])
assert.deepEqual(mergeTasks(left,right),[b,a,c,c,{id:5,title:"X"}])
assert.deepEqual(mergeTasks([],[]),[])
'
