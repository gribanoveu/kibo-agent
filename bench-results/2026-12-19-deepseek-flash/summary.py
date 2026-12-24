#!/usr/bin/env python3
"""Сводит прогоны kibo и AlfaGen Harness из этой папки.

    python3 summary.py [папка]

Читает kibo.jsonl и alfagen.jsonl, печатает сводку и перезаписывает per-task.csv.
Промпт-токены dsh считает как tokensIn + tokensCached: в его потоке inputTokens —
это только некэшированный вход, а у kibo tokensIn уже включает кэш.
"""

import csv
import json
import statistics as st
import sys
from pathlib import Path


def load(path, prompt):
    rows = []
    for line in Path(path).read_text().splitlines():
        r = json.loads(line)
        r["_prompt"] = prompt(r)
        rows.append(r)
    return rows


def summarize(name, rows):
    n = len(rows)
    prompt = sum(r["_prompt"] for r in rows)
    cached = sum(r["tokensCached"] for r in rows)
    print(f"{name:<10} PASS {sum(r['passed'] for r in rows):>2}/{n}  "
          f"шагов {st.mean(r['rounds'] for r in rows):.1f}  "
          f"вызовов {st.mean(r['calls'] for r in rows):.1f}  "
          f"ошибок инстр. {st.mean(len(r['toolErrors']) for r in rows):.2f}  "
          f"промпт {prompt // n} ({100 * cached // prompt}% кэш)  "
          f"out {st.mean(r['tokensOut'] for r in rows):.0f}  "
          f"{st.mean(r['seconds'] for r in rows):.1f} с")


def main(folder):
    folder = Path(folder)
    runs = {
        "kibo": load(folder / "kibo.jsonl", lambda r: r["tokensIn"]),
        "alfagen": load(folder / "alfagen.jsonl", lambda r: r["tokensIn"] + r["tokensCached"]),
    }
    for name, rows in runs.items():
        summarize(name, rows)
        seen = {}
        for r in rows:
            n = seen[r["task"]] = seen.get(r["task"], -1) + 1
            if not r["passed"]:
                print(f"           провал: {r['task']} #{n}: {r['ended']}")

    tasks = sorted({r["task"] for rows in runs.values() for r in rows})
    with (folder / "per-task.csv").open("w", newline="") as out:
        w = csv.writer(out)
        w.writerow(["task", "harness", "passed", "runs", "mean_steps", "mean_calls", "tool_errors",
                    "mean_prompt_tokens", "mean_out_tokens", "mean_seconds"])
        for task in tasks:
            for name, rows in runs.items():
                mine = [r for r in rows if r["task"] == task]
                if not mine:
                    continue
                w.writerow([task, name, sum(r["passed"] for r in mine), len(mine),
                            f"{st.mean(r['rounds'] for r in mine):.1f}",
                            f"{st.mean(r['calls'] for r in mine):.1f}",
                            sum(len(r["toolErrors"]) for r in mine),
                            f"{st.mean(r['_prompt'] for r in mine):.0f}",
                            f"{st.mean(r['tokensOut'] for r in mine):.0f}",
                            f"{st.mean(r['seconds'] for r in mine):.1f}"])
    print("per-task.csv обновлён")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).resolve().parent)
