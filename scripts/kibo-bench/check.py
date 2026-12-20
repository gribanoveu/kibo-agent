"""Run only the candidate's production changes against the original fixture."""
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory

TASK = Path(os.environ["TASK"])
ORIG = Path(os.environ["ORIG"])
spec = json.loads((TASK / "spec.json").read_text())


def files(root):
    return {p.relative_to(root) for p in root.rglob("*")
            if p.relative_to(root).parts[0] not in {".git", "target"} and (p.is_file() or p.is_symlink())}


def run(*cmd):
    subprocess.run(cmd, check=True, timeout=100, stdin=subprocess.DEVNULL)


def bun(test):
    run("bun", "test", "--no-install", "--preload", "./setup.ts", test)


def check():
    if spec["name"] == "rust-search":
        run("cargo", "test", "--offline", "--quiet", "--lib")
        return
    if spec["name"] == "usage-bridge":
        with open("rows.json", "w") as rows:
            subprocess.run(["cargo", "run", "--offline", "--quiet"], check=True, timeout=100,
                           stdin=subprocess.DEVNULL, stdout=rows)
        bun("src/__tests__/bridge.test.ts")
        run("cargo", "test", "--offline", "--quiet")
    if spec["name"] == "config-shared":
        # The contract explicitly requires importing all four existing helpers.
        import re
        entries = Path("src/lib/configEntries.ts").read_text()
        snippets = Path("src/lib/configSnippets.ts").read_text()
        imports = re.findall(r"""import\s*(?:type\s*)?\{([^{}]+)\}\s*from\s*["']\./configSnippets["']""", entries)
        for name in ("Json", "isObject", "parseFile", "stringify"):
            declaration = rf"\b(?:type|function|const|let|var)\s+{name}\b"
            if (not re.search(rf"\b{name}\b", " ".join(imports)) or
                    re.search(declaration + r"\s*[=(:]", entries) or not re.search(declaration, snippets)):
                raise SystemExit("duplicated config helper: " + name)
    for test in spec["tests"]:
        bun("src/__tests__/" + test)


def main():
    allowed = {Path(p) for p in spec["sources"]}
    original = files(ORIG)
    candidate = files(Path("."))
    if original != candidate:
        raise SystemExit(f"Unexpected files: {original ^ candidate}")
    for path in candidate:
        if path.is_symlink() or (path not in allowed and path.read_bytes() != (ORIG / path).read_bytes()):
            raise SystemExit(f"Out-of-scope change: {path}")
    with TemporaryDirectory() as work:
        root = Path(work)
        shutil.copytree(ORIG, root, dirs_exist_ok=True)
        for path in allowed:
            data = path.read_bytes()
            if path.suffix == ".rs":
                marker = b"#[cfg(test)]"
                if data.partition(marker)[1:] != (ORIG / path).read_bytes().partition(marker)[1:]:
                    raise SystemExit("Embedded Rust tests changed")
            (root / path).write_bytes(data)
        for test in TASK.glob("*.test.ts"):
            shutil.copyfile(test, root / "src/__tests__" / test.name)
        os.chdir(root)
        if spec["name"] == "rust-search":
            source = Path(spec["sources"][0])
            with source.open("a") as out:
                out.write((TASK / "hidden.rs").read_text())
        os.environ["CARGO_TARGET_DIR"] = str(TASK / "build")
        check()


try:
    main()
except subprocess.CalledProcessError:
    raise SystemExit(1)
