#!/usr/bin/env python3
"""Прогон мутаций: ломаем свой код по одной правке и смотрим, кто это заметит.

Метод описан в docs/11-mutation-testing.md — там же про то, что считать
мутацией и что делать с выжившей. Здесь — механика прогона.

    python3 scripts/mutate.py план.json [-k] [--only N]

План (запускать из корня репозитория):

    {
      "test": "cargo test resolve",          // команда, без оболочки
      "cwd": "src-tauri",                    // откуда её запускать
      "timeout": 600,                        // секунд на мутанта
      "mutants": [
        {"file": "src-tauri/src/services/agents/ai_tools/resolve.rs",
         "find":  "if !p.starts_with(root)",
         "replace": "if false",
         "note": "снятая проверка выхода за корень"}
      ]
    }

`find` должен встречаться в файле ровно один раз — иначе прогон не начнётся.
Оригиналы лежат вне репозитория; путь печатается в начале, restore из них идёт
`cp`-ом, а не `git checkout` (в дереве бывают и другие правки).
"""

import json
import os
import re
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.stdout.reconfigure(line_buffering=True)

CAUGHT, SURVIVED, HUNG, BROKEN = "пойман", "ВЫЖИЛ", "пойман (завис)", "НЕ СОБРАЛСЯ"

# cargo печатает это, когда ждёт чужую сборку в том же target-dir. Такой прогон
# ничего не сказал о мутанте: тесты или не начинались, или ждали неизвестно
# сколько, и по таймауту его легко принять за зависший тест.
LOCK_WAIT = "Blocking waiting for file lock"

# Мутант, лежащий в дереве прямо сейчас, и его процесс: обработчик сигнала
# возвращает оригинал и добивает тесты, если прогон прервали.
inflight: dict | None = None
child: subprocess.Popen | None = None
restore_refused = False


class Busy(Exception):
    """Прогон не сказал ничего о мутанте: цель ждала чужую сборку."""


def restore() -> None:
    """Возвращает оригинал из бэкапа, если в файле всё ещё наш мутант.

    Если содержимое не совпало — файл правил кто-то другой (соседний чат,
    редактор), и `cp` затёр бы чужую правку: тогда оригинал остаётся в бэкапе."""
    global inflight, restore_refused
    m, inflight = inflight, None
    if m is None:
        return
    src: Path = m["src"]
    if not src.exists() or src.read_text() != m["mutated"]:
        restore_refused = True
        print(f"!! {src} изменён во время прогона — не возвращаю, оригинал в {m['bak']}")
        return
    # Contents back, but the time now: copy2 restores the original's mtime,
    # older than the last mutant's build, and cargo would go on testing that
    # mutant after the run.
    shutil.copy2(m["bak"], src)
    os.utime(src)


def on_signal(signum: int, _frame) -> None:
    """Прерывание: тесты идут в своей сессии и сами не умрут, а мутант остался
    бы в дереве — `finally` при SIGTERM не выполняется."""
    if child is not None and child.poll() is None:
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    restore()
    sys.exit(128 + signum)


def run(cmd: list[str], cwd: Path, timeout: float | None) -> tuple[int, str]:
    """Запускает тесты своей группой процессов: по таймауту убивается всё дерево.

    Мутант умеет не только ронять тест, но и подвешивать его навсегда —
    достаточно испортить ожидание дочернего процесса."""
    global child
    p = subprocess.Popen(
        cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, errors="replace", start_new_session=True,
    )
    child = p
    try:
        out, _ = p.communicate(timeout=timeout)
        return p.returncode, out
    except subprocess.TimeoutExpired:
        os.killpg(p.pid, signal.SIGKILL)
        out, _ = p.communicate()
        return -signal.SIGKILL, out
    finally:
        child = None


def waited_on_lock(out: str) -> bool:
    """Ждал чужую сборку и до тестов не дошёл.

    Если тесты всё же запускались (`running N tests`), вердикт по ним честный,
    сколько бы ни ждала блокировка до этого."""
    return LOCK_WAIT in out and not re.search(r"^running \d+ tests?", out, re.M)


def tests_ran(out: str) -> bool:
    """Прошёл ли в прогоне с кодом 0 хоть один тест.

    Фильтр, не совпавший ни с одним тестом (`cargo test опечатка`, `bun test
    не/тот/файл`), выходит нулём и печатает ноль — принять это за зелёный
    базовый прогон значит объявить выжившими все мутанты."""
    for m in re.finditer(r"test result: \w+\. (\d+) passed", out):
        if int(m.group(1)):
            return True
    for m in re.finditer(r"^\s*(\d+) pass\b", out, re.M):  # bun test
        if int(m.group(1)):
            return True
    return False


def classify(code: int, out: str) -> str:
    if code == -signal.SIGKILL:
        return HUNG
    # Несобравшийся мутант — не убитый: тесты его даже не видели. Пустой вывод
    # красных тестов легко принять за поимку, поэтому смотрим на текст сборки.
    if any(k in out for k in ("error[E", "error: could not compile", "Unhandled error between tests")):
        return BROKEN
    return CAUGHT if code != 0 else SURVIVED


def first_failure(out: str) -> str:
    """Строка провалившегося теста — «поймано», под которым не падает ни один
    тест, это баг прогона, а не убийство."""
    for line in out.splitlines():
        if "(fail)" in line or line.strip().endswith("FAILED") or "panicked at" in line:
            return line.strip()[:120]
    return ""


def main() -> int:
    global inflight
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    plan = json.loads(Path(sys.argv[1]).read_text())
    keep_going = "-k" in sys.argv
    only = int(sys.argv[sys.argv.index("--only") + 1]) if "--only" in sys.argv else None

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)

    cmd = shlex.split(plan["test"])
    cwd = Path(plan.get("cwd", ".")).resolve()
    timeout = plan.get("timeout", 600)
    mutants = plan["mutants"]
    if only is not None:
        mutants = [mutants[only - 1]]

    for m in mutants:
        src = Path(m["file"])
        hits = src.read_text().count(m["find"])
        if hits != 1:
            sys.exit(f"{src}: «{m['find'][:60]}» встречается {hits} раз, нужно ровно один")
        if m["replace"] == m["find"]:
            sys.exit(f"{src}: «replace» совпадает с «find» — мутация ничего не меняет")

    backups = Path(tempfile.mkdtemp(prefix="mutate-"))
    print(f"оригиналы: {backups}")

    print(f"базовый прогон: {' '.join(cmd)} (в {cwd})")
    t = time.monotonic()
    code, out = run(cmd, cwd, timeout)
    if code == -signal.SIGKILL:
        print(out[-4000:])
        sys.exit(f"базовый прогон не уложился в таймаут {timeout} c — это не красное дерево")
    if code != 0:
        print(out[-4000:])
        if waited_on_lock(out):
            sys.exit("базовый прогон ждал чужую сборку в том же target-dir — повторите, когда она кончится")
        sys.exit("дерево красное до мутаций — сначала зелёный базовый прогон")
    if not tests_ran(out):
        print(out[-4000:])
        sys.exit(f"фильтр «{' '.join(cmd)}» не запустил ни одного теста — все мутанты «выжили» бы")
    print(f"базовый прогон зелёный, {time.monotonic() - t:.0f} c\n")

    results = []
    for i, m in enumerate(mutants, 1):
        src = Path(m["file"])
        bak = backups / f"{i}-{src.name}"
        shutil.copy2(src, bak)
        print(f"[{i}/{len(mutants)}] {m.get('note') or m['find'][:60]}  ({src})")
        try:
            mutated = src.read_text().replace(m["find"], m["replace"], 1)
            inflight = {"src": src, "bak": bak, "mutated": mutated}
            src.write_text(mutated)
            t = time.monotonic()
            code, out = run(cmd, cwd, timeout)
            if waited_on_lock(out):
                raise Busy
            verdict = classify(code, out)
            why = first_failure(out) if verdict == CAUGHT else ""
        except Busy:
            print("    цель занята другой сборкой — прогон остановлен")
            return 2
        finally:
            restore()
        if restore_refused:
            print("    прогон остановлен: файл в дереве изменён не нами — сверьте его с бэкапом")
            break
        print(f"    {verdict}, {time.monotonic() - t:.0f} c" + (f" — {why}" if why else ""))
        results.append((i, verdict, m.get("note", "")))
        if verdict not in (CAUGHT, HUNG) and not keep_going:
            print("\nостановлен на первом не-убийстве (-k чтобы дойти до конца)")
            break

    print("\n| # | итог | мутация |")
    print("|---|---|---|")
    for i, verdict, note in results:
        print(f"| {i} | {verdict} | {note} |")
    bad = [r for r in results if r[1] not in (CAUGHT, HUNG)]
    print(f"\nвсего {len(results)}, не поймано {len(bad)}")
    if not bad and not restore_refused:
        shutil.rmtree(backups, ignore_errors=True)
    return 1 if bad or restore_refused else 0


if __name__ == "__main__":
    sys.exit(main())
