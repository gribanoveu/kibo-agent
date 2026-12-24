# Бенч 2026-12-19: Kibo Agent против AlfaGen Harness

14 переносимых задач из `src-tauri/bench/agent-tasks/`, по 3 прогона на задачу (42 прогона
на харнесс), одна модель **deepseek-flash** через `https://api.deepseek.com`.

- **Kibo Agent** — `cargo test --release agent_bench -- --ignored` на текущем рабочем дереве
  (Rust совпадает с `main`; незакоммиченные правки другого чата — только фронт),
  `AGENT_BENCH_KIND=openai`, `AGENT_BENCH_BASE_URL=https://api.deepseek.com`,
  `AGENT_BENCH_RUNS=3`, `AGENT_BENCH_TASKS` — список из 14 задач.
- **AlfaGen Harness** — `@deepseek-ai/dsh` 0.2.2-rc.5 из установленного
  `/Applications/AlfaGen Harness.app`, запуск `scripts/alfagen-bench.py`
  (`--profile headless --permission-mode danger-full-access --json -`),
  `DEEPSEEK_API_KEY` из окружения, `AGENT_BENCH_RUNS=3`.
- Исключены с обеих сторон: `plan-on-request` (`$PLAN` из `writePlan`), `mcp-tracker`
  (`$MCP_CALLS` из in-process MCP-заглушки) — их проверки читают то, что производит только
  цикл kibo.
- Таймаут 600 с; разрешено всё (`ApprovalPolicy skip_all` у kibo, `danger-full-access` у dsh).

## Файлы

- `kibo.jsonl` — по строке на прогон: `passed`, `ended`, `rounds`, `calls`, `toolErrors`,
  `trace`, `tokensIn/tokensCached/tokensOut`, `perRound`, `markers`, `check`, `answer`.
- `alfagen.jsonl` — те же поля из NDJSON-потока `dsh --json` (`usage` каждого шага),
  плюс `usageComplete` и хвост `stderr`.
- `summary.py` — `python3 summary.py` печатает сводку и перезаписывает `per-task.csv`.
  Промпт dsh считается как `tokensIn + tokensCached`: его `inputTokens` — только
  некэшированный вход, у kibo `tokensIn` уже включает кэш.
- `per-task.csv` — по задаче и харнессу: pass/прогонов, средние шаги, вызовы, ошибки
  инструментов, промпт-токены, выходные токены, секунды.

## Итог

| Метрика (на прогон) | Kibo Agent | AlfaGen Harness |
|---|---|---|
| PASS | 39/42 | 42/42 |
| Шагов (раундов) | 5.8 | 5.8 |
| Вызовов инструментов | 6.9 | 7.3 |
| Ошибок инструментов | 0.02 | 0.00 |
| Промпт-токены | 73 768 (95% кэш) | 67 507 (89% кэш) |
| Выходные токены | 1 816 | 1 537 |
| Секунд | 12.4 | 12.2 |

Провалы kibo — не провал задач: `deferred-move #2` и `flaky-counter #2` встали на
`paused` (`PendingApproval` при `skip_all`; у `flaky-counter #2` `check.sh` уже зелёный),
`log-forensics #2` оборвался сетевой ошибкой (`gzip decompression failed: Peer disconnected`)
на 6-м раунде. По существу решений обе стороны справились одинаково: 12 из 14 задач 3/3 у
обеих, ещё 3 у kibo — 2/3 по причинам выше.

## Диаграммы

```mermaid
xychart-beta horizontal
    title "PASS из 42 прогонов"
    x-axis ["AlfaGen Harness", "Kibo Agent"]
    y-axis "прогонов" 0 --> 45
    bar [42, 39]
```

```mermaid
xychart-beta horizontal
    title "Токены промпта на прогон, тыс."
    x-axis ["AlfaGen Harness", "Kibo Agent"]
    y-axis "тыс. токенов" 0 --> 80
    bar [67.5, 73.8]
```

```mermaid
xychart-beta horizontal
    title "Выходные токены на прогон"
    x-axis ["AlfaGen Harness", "Kibo Agent"]
    y-axis "токенов" 0 --> 2000
    bar [1537, 1816]
```

```mermaid
xychart-beta horizontal
    title "Вызовов инструментов на прогон"
    x-axis ["AlfaGen Harness", "Kibo Agent"]
    y-axis "вызовов" 0 --> 8
    bar [7.3, 6.9]
```

```mermaid
xychart-beta horizontal
    title "Время прогона, с"
    x-axis ["AlfaGen Harness", "Kibo Agent"]
    y-axis "секунд" 0 --> 14
    bar [12.2, 12.4]
```

## Что помнить при разборе

- 3 прогона на задачу — мало для статистики; модель недетерминирована.
- `rounds` kibo — события `RoundCompleted`, у dsh — `step_end`; определения близкие, но не
  тождественные.
- Разные адаптеры: kibo — openai-совместимый протокол, dsh — `deepseek-official`.
- Набор инструментов разный: у kibo `runCommand/editFile/readFile/listFiles/grep/semanticSearch/...`,
  у dsh `bash/edit/read/grep/glob/write`. У kibo один раз `grep` упал на lookahead-регулярке.
- Это артефакты анализа, не часть приложения (папка не в git).
