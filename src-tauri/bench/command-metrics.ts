// OC-25: only counters and observable actions. Do not copy model text,
// internal reasoning, shell arguments or workspace paths to the report.
type Round = { round: number; reasoningTokens?: number; reasoningChars?: number };
type Call = { round: number; tool: string; args?: { args?: { command?: string; originalCommand?: string; path?: string } } };
type Run = {
  task: string;
  commandVariant: string;
  ended: string;
  passed: boolean;
  rounds: number;
  tokensIn: number;
  tokensOut: number;
  perRound: Round[];
  trace: Call[];
};

const checks: Record<string, RegExp> = {
  "react-check": /^(?:(?:npx|bunx)\s+)?vitest\b|^(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?test\b/,
  "rust-check": /^cargo\s+(?:nextest\s+run|test)\b/,
  "java-check": /^(?:mvn|\.\/mvnw)\b.*\b(?:verify|test)\b/,
};

export function summarize(run: Run) {
  const pattern = checks[run.task];
  if (!pattern) throw new Error("Expected an OC-25 Java, React or Rust task");
  const rounds = run.perRound;
  const requested = (c: Call) => c.args?.args?.originalCommand ?? c.args?.args?.command ?? "";
  const attempts = run.trace.filter(c =>
    c.tool === "runCommand" && pattern.test(requested(c).trim())
  );
  const first = attempts[0]?.round;
  const final = rounds.at(-1);
  // A zero in Kibo can mean the provider omitted the counter. Avoid
  // treating an entirely unreported run as a zero-cost one.
  const available = rounds.length === run.rounds &&
    rounds.some(r => (r.reasoningTokens ?? 0) > 0) &&
    rounds.every(r => r.reasoningTokens != null && !(r.reasoningChars && !r.reasoningTokens));
  const sum = (rs: Round[]) => available
    ? rs.reduce((acc, r) => acc + (r.reasoningTokens ?? 0), 0)
    : null;
  const pipe = /\|\s*(?:head|tail)\b/;
  const piped = (c: Call) => pipe.test(requested(c));
  return {
    task: run.task, variant: run.commandVariant,
    completed: run.ended === "done" && rounds.length > 0, passed: run.passed,
    rounds: run.rounds, input: run.tokensIn, output: run.tokensOut,
    reasoning: sum(rounds),
    afterFirstAttempt: first == null ? null : sum(rounds.filter(r => r.round > first)),
    lastRound: final ? sum([final]) : null,
    checks: attempts.length,
    pipedChecks: attempts.filter(piped).length,
    executedPipedChecks: attempts.filter(c => pipe.test(c.args?.args?.command ?? "")).length,
    preparedTails: attempts.filter(c => /\|\s*tail\b/.test(c.args?.args?.originalCommand ?? "")).length,
    firstPiped: attempts.length ? piped(attempts[0]) : null,
    logAccesses: run.trace.filter(c => {
      const args = c.args?.args;
      return /command-output[\\/]/.test(args?.path ?? args?.command ?? "");
    }).length,
  };
}

if (import.meta.main) {
  if (Bun.argv.length < 3) throw new Error("Pass one or more agent bench JSONL files");
  for (const path of Bun.argv.slice(2)) {
    for (const line of (await Bun.file(path).text()).split("\n")) {
      if (line.trim()) console.log(JSON.stringify(summarize(JSON.parse(line))));
    }
  }
}
