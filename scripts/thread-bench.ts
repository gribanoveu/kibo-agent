#!/usr/bin/env bun
// The thread bench: metrics of the thread's notes, its fitting the window and
// its "Worked for", taken in a real layout engine from the app's own
// `FollowThread`, `Transcript` and CSS (the bench page in `bench/thread/`,
// the backend stood in for by its state). Key presses and the wheel are sent
// by agent-browser (Chrome over CDP), so the notes are typed into a real
// textarea with a real Enter and the reader scrolls with a real wheel
// (`docs/81-thread-notes-and-fit.md`, TL-5).
//
//     bun scripts/thread-bench.ts
//
// Starts Vite on THREAD_BENCH_PORT (1427) unless a server is already there
// (THREAD_BENCH_URL overrides the address). Needs `agent-browser`
// (`npm i -g agent-browser && agent-browser install`). Prints one line per
// metric and per check; exit code 1 when a check fails.

const PORT = Number(process.env.THREAD_BENCH_PORT ?? 1427);
const BASE = process.env.THREAD_BENCH_URL ?? `http://localhost:${PORT}`;
const SESSION = `thread-bench-${process.pid}`;
const ROOT = new URL("..", import.meta.url).pathname;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function ab(...args: string[]): string {
  const out = Bun.spawnSync(["agent-browser", "--session", SESSION, ...args], { stdout: "pipe", stderr: "pipe" });
  if (out.exitCode !== 0) throw new Error(`agent-browser ${args.join(" ")} failed: ${out.stderr.toString().slice(0, 500)}`);
  return out.stdout.toString();
}

/** JSON has to cross `eval` as a string: the page returns JSON text, the CLI
 *  prints it as a JSON string literal, and the driver parses both layers. */
function evaluate<T>(expr: string): T {
  const raw = ab("eval", `JSON.stringify(${expr})`).trim();
  return JSON.parse(JSON.parse(raw)) as T;
}

type Measure = {
  box: { height: number; width: number; scrollTop: number; scrollHeight: number; endGap: number };
  notes: { id: string; text: string; top: number | null }[];
  tail: { top: number | null; text: string };
  button: boolean;
  worked: { text: string; under: string }[];
  anchor: { text: string; top: number } | null;
};

const measure = () => evaluate<Measure>("window.__bench.measure()");

const checks: { ok: boolean; label: string; detail: string }[] = [];
const metric = (label: string, value: unknown) => console.log(`  ${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
const check = (label: string, ok: boolean, detail: string) => {
  checks.push({ ok, label, detail });
  console.log(`${ok ? "ok  " : "FAIL"} ${label} — ${detail}`);
};
const near = (a: number | null | undefined, b: number | null | undefined, within = 1.5) =>
  a !== null && a !== undefined && b !== null && b !== undefined && Math.abs(a - b) <= within;

function open(query: string, ready: string) {
  ab("open", `${BASE}/bench/thread/index.html?${query}`);
  ab("wait", "--fn", ready);
}

/** The Markdown of the answers lands a moment after the page's first frame: the
 *  bench waits for the thread's scroll height to stop moving. */
async function settleHeight() {
  let last = -1;
  for (let i = 0; i < 40; i++) {
    await sleep(150);
    const { scrollHeight } = measure().box;
    if (scrollHeight === last) return;
    last = scrollHeight;
  }
}

/** The follower glides: the bench waits for scrollTop to stop moving. */
async function settleScroll() {
  let last = -1;
  let same = 0;
  for (let i = 0; i < 50; i++) {
    await sleep(200);
    const { scrollTop } = measure().box;
    same = scrollTop === last ? same + 1 : 0;
    last = scrollTop;
    if (same >= 3) return;
  }
}

/** A note typed into the bench's box and sent with Enter — real keystrokes. */
function typeNote(text: string) {
  const snap = ab("snapshot", "-i");
  const line = snap.split("\n").find((l) => l.includes("textbox"));
  const ref = line?.match(/ref=(e\d+)/)?.[1];
  if (!ref) throw new Error("the bench page has no note textbox");
  ab("type", `@${ref}`, text);
  ab("press", "Enter");
}

async function notes() {
  console.log("\n## notes: two notes in a long answer (docs/81 TL-1; review items 5, 6)");
  open("scenario=notes&box=600", "window.__bench && window.__bench.ready === true && window.__bench.scenario === 'notes'");
  await settleHeight();
  for (const text of ["note A", "note B"]) {
    typeNote(text);
    await settleScroll();
  }

  const before = await measure();
  const a0 = before.notes.find((n) => n.text === "note A");
  const b0 = before.notes.find((n) => n.text === "note B");
  metric("note A top, px from the box's top", a0?.top);
  metric("note B top, px from the box's top", b0?.top);
  metric("tail top and text", before.tail);
  check(
    "the newest note starts the tail, under the clock",
    b0 !== undefined && near(b0.top, before.tail.top) && before.tail.text.includes("note B"),
    `B top ${b0?.top}, tail top ${before.tail.top}, tail "${before.tail.text}"`,
  );
  check("the note steered before it is above the box", a0 !== undefined && (a0.top ?? 0) < 0, `A top ${a0?.top}`);
  evaluate(`(__bench.mark('a', 'note A'), __bench.mark('b', 'note B'), 1)`);

  // A round reads the first note: it becomes a steer block where it stood.
  evaluate(`(__bench.confirm('n0'), 1)`);
  await sleep(700);
  const afterA = await measure();
  const b1 = afterA.notes.find((n) => n.text === "note B");
  const shiftA = Math.round(((b1?.top ?? 0) - (b0?.top ?? 0)) * 10) / 10;
  const sameA = evaluate<boolean>("__bench.same('a', 'note A')");
  const sameB = evaluate<boolean>("__bench.same('b', 'note B')");
  metric("note B shift after the round read A, px", shiftA);
  metric("note A and B kept their elements", [sameA, sameB]);
  metric("tail top and text after A", afterA.tail);
  check("reading the first note does not move the newest", Math.abs(shiftA) <= 1.5, `shift ${shiftA} px`);
  check("the first note keeps its element when it is read", sameA, `same element ${sameA}`);
  check("the newest note keeps its element when the other is read", sameB, `same element ${sameB}`);
  check("the newest note still starts the tail", near(afterA.tail.top, b1?.top) && afterA.tail.text.includes("note B"), `tail top ${afterA.tail.top}, B top ${b1?.top}`);

  // A round reads both: each steer block is still a turn of its own and the
  // spacer is under the second, which keeps its element.
  evaluate(`(__bench.confirmAll(), 1)`);
  await sleep(700);
  const afterAll = await measure();
  const sameBAll = evaluate<boolean>("__bench.same('b', 'note B')");
  const shiftAll = Math.round(((afterAll.tail.top ?? 0) - (b1?.top ?? 0)) * 10) / 10;
  metric("tail top and text after both", afterAll.tail);
  check("both notes read, the second still starts the tail", afterAll.tail.text.includes("note B") && Math.abs(shiftAll) <= 1.5, `tail top ${afterAll.tail.top}, was ${b1?.top}: shift ${shiftAll} px`);
  check("the second note keeps its element after both are read", sameBAll, `same element ${sameBAll}`);
}

async function resize() {
  console.log("\n## resize: the box shrinks under a follower and under a reader (docs/81 TL-3; review item 8)");
  const ready = "window.__bench && window.__bench.ready === true && window.__bench.scenario === 'resize'";

  // A follower: the end of a long answer stays in view when the box shrinks.
  open("scenario=resize&box=600", ready);
  await settleHeight();
  await settleScroll();
  const r0 = await measure();
  metric("end gap at start, px", r0.box.endGap);
  check("opens at the end", r0.box.endGap <= 2, `end gap ${r0.box.endGap}, box ${r0.box.height}`);

  evaluate(`(__bench.resize(420), 1)`);
  await sleep(600);
  const r1 = await measure();
  metric("end gap after the shrink under a follower, px", r1.box.endGap);
  metric("box height and scrollTop after the shrink", { height: r1.box.height, scrollTop: r1.box.scrollTop });
  check(
    "a follower keeps the end of the answer in view when the box shrinks",
    r1.box.endGap <= 2 && r1.box.height < r0.box.height,
    `end gap ${r0.box.endGap} → ${r1.box.endGap}, box ${r0.box.height} → ${r1.box.height}`,
  );

  // A reader up the thread: a real wheel turned up; then the box grows back.
  ab("mouse", "move", "380", "300");
  ab("mouse", "wheel", "-300");
  await sleep(600);
  const r2 = await measure();
  metric("end gap after a wheel up, px", r2.box.endGap);
  metric("reader's line before the box changes", r2.anchor);
  check("a reader away from the end sees the button back", r2.button && r2.box.endGap > 70, `end gap ${r2.box.endGap}, button ${r2.button}`);

  evaluate(`(__bench.resize(520), 1)`);
  await sleep(600);
  const r3 = await measure();
  metric("end gap after the box grew back, px", r3.box.endGap);
  metric("reader's line after the box grew back", r3.anchor);
  check(
    "a reader's line stays where it was when the box changes height",
    r2.anchor !== null && r3.anchor !== null && r2.anchor.text === r3.anchor.text && near(r3.anchor.top, r2.anchor.top),
    `"${r2.anchor?.text}" at ${r2.anchor?.top} → "${r3.anchor?.text}" at ${r3.anchor?.top}`,
  );
  check("a reader is not carried to the end when the box grows", r3.box.endGap > 70 && r3.button, `end gap ${r3.box.endGap}, button ${r3.button}`);

  // A reader a few pixels from the end — inside the button's zone, not
  // following: the box shrinks away from them and the button must say so.
  open("scenario=resize&box=600", ready);
  await settleHeight();
  await settleScroll();
  ab("mouse", "move", "380", "300");
  ab("mouse", "wheel", "-40");
  await sleep(600);
  const r4 = await measure();
  metric("end gap, a few pixels from the end, px", r4.box.endGap);
  check("a reader a few pixels from the end has no button", !r4.button && r4.box.endGap <= 70, `end gap ${r4.box.endGap}, button ${r4.button}`);
  evaluate(`(__bench.resize(420), 1)`);
  await sleep(600);
  const r5 = await measure();
  metric("end gap after the box shrank away from them, px", r5.box.endGap);
  check("the button appears when the box shrinks away from that reader", r5.button && r5.box.endGap > 70, `end gap ${r4.box.endGap} → ${r5.box.endGap}, button ${r5.button}`);
}

async function worked() {
  console.log("\n## worked: Worked for once, under the turn's last answer (docs/81 TL-2; review item 7)");
  const cases: [string, string][] = [
    ["a", "the answer"],
    ["b", "second answer"],
    ["c", "the answer"],
  ];
  for (const [kase, under] of cases) {
    open(
      `scenario=worked&case=${kase}&box=600`,
      `window.__bench && window.__bench.ready === true && window.__bench.scenario === 'worked' && window.__bench.case === '${kase}'`,
    );
    await settleHeight();
    const m = await measure();
    metric(`case ${kase}: the lines`, m.worked);
    check(
      `case ${kase}: one "Worked for 1m 23s"`,
      m.worked.length === 1 && m.worked[0]?.text === "Worked for 1m 23s",
      `${m.worked.length} line(s): ${JSON.stringify(m.worked.map((w) => w.text))}`,
    );
    check(`case ${kase}: under "${under}"`, Boolean(m.worked[0]?.under.includes(under)), `under "${m.worked[0]?.under}"`);
    if (kase === "b")
      check("case b: not under the answer the note interrupted", !m.worked[0]?.under.includes("first answer"), `under "${m.worked[0]?.under}"`);
    if (kase === "c") {
      const before = evaluate<boolean>("__bench.order('Worked for', 'the app says what it did')");
      check("case c: before the notice", before, `clock before notice ${before}`);
    }
  }
}

async function reachable() {
  try {
    const res = await fetch(`${BASE}/bench/thread/index.html`);
    return res.ok;
  } catch {
    return false;
  }
}

let vite: ReturnType<typeof Bun.spawn> | null = null;
try {
  if (!(await reachable())) {
    vite = Bun.spawn(["node", "node_modules/vite/bin/vite.js", "--port", String(PORT), "--strictPort"], {
      cwd: ROOT,
      stdout: "ignore",
      stderr: "inherit",
    });
    let up = false;
    for (let i = 0; i < 60 && !up; i++) {
      await sleep(500);
      up = await reachable();
    }
    if (!up) throw new Error(`Vite did not answer on ${BASE}`);
  }
  await notes();
  await resize();
  await worked();
} finally {
  try {
    ab("close");
  } catch {
    // the browser may never have started
  }
  vite?.kill();
}

const failed = checks.filter((c) => !c.ok);
console.log(`\nthread-bench: ${checks.length} checks, ${failed.length} failed`);
process.exit(failed.length > 0 ? 1 : 0);
