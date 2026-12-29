import { expect, test } from "bun:test";
import { summarize } from "./command-metrics";

const run = {
  task: "rust-check", commandVariant: "system", ended: "done", passed: true,
  rounds: 3, tokensIn: 100, tokensOut: 60,
  perRound: [{ round: 1, reasoningTokens: 10 }, { round: 2, reasoningTokens: 20 }, { round: 3, reasoningTokens: 5 }],
  trace: [
    { round: 1, tool: "runCommand", args: { args: { command: "cargo nextest run 2>&1 | tail -50" } } },
    { round: 2, tool: "runCommand", args: { args: { command: "tail -30 command-output/a.log" } } },
    { round: 2, tool: "runCommand", args: { args: { command: "cargo nextest run" } } },
  ],
};

test("counts the main agent's reasoning and separates log inspection from checks", () => {
  const summary = summarize(run);
  expect(summary).toMatchObject({
    completed: true, checks: 2, pipedChecks: 1, firstPiped: true, logAccesses: 1,
    reasoning: 35, afterFirstAttempt: 25, lastRound: 5,
  });
  expect(JSON.stringify(summary)).not.toContain("a.log");
});

test("incomplete usage and transport failures cannot look like cheap solutions", () => {
  expect(summarize({ ...run, perRound: [] }).reasoning).toBeNull();
  expect(summarize({ ...run, perRound: run.perRound.map(r => ({ ...r, reasoningTokens: 0 })) }).reasoning).toBeNull();
  const failed = summarize({ ...run, ended: "error", passed: false, rounds: 0, perRound: [], trace: [] });
  expect(failed).toMatchObject({ completed: false, reasoning: null, firstPiped: null, lastRound: null });
});

test("Maven and Vitest checks are recognized even on a failed launcher attempt", () => {
  for (const [task, command] of [["java-check", "mvn -o -B -ntp verify"], ["react-check", "npx vitest run | head -40"]]) {
    expect(summarize({ ...run, task, trace: [{ round: 1, tool: "runCommand", args: { args: { command } } }] }).checks).toBe(1);
  }
});

test("prepared tails still count as model choices but no longer run as pipelines", () => {
  const commands = [
    { originalCommand: "vitest run | tail -40", command: "vitest run" },
    { originalCommand: "vitest run", command: "vitest run --reporter=dot" },
    { command: "vitest run | grep -E 'FAIL|PASS' | head -40" },
  ];
  const trace = commands.map((args, i) => ({ round: i + 1, tool: "runCommand", args: { args } }));
  const result = summarize({ ...run, task: "react-check", trace });
  expect(result).toMatchObject({
    checks: 3, firstPiped: true, pipedChecks: 2, executedPipedChecks: 1, preparedTails: 1,
  });
  expect(JSON.stringify(result)).not.toContain("vitest run");
});
