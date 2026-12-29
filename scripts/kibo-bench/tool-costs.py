"""Summarize measured tool traffic in one or more Kibo agent bench JSONL files."""

import argparse
import csv
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path


def summarize(paths):
    groups = defaultdict(Counter)
    for path in paths:
        for line in path.read_text().splitlines():
            if not line.strip():
                continue
            run = json.loads(line)
            for item in run["measurements"]:
                key = (run["toolVariant"], run.get("outputVariant", "default"), run["task"], item["tool"])
                counts = groups[key]
                counts["calls"] += 1
                counts["unseen"] += int(item["firstBytes"] is None)
                for field in ("firstBytes", "firstEst", "sentBytes", "sentEst"):
                    counts[field] += item[field] or 0
                counts["readLines"] += sum(span["lines"] for span in item["reads"])
                counts["repeatedLines"] += sum(span["repeated"] for span in item["reads"])
    return groups


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("paths", nargs="+", type=Path)
    args = parser.parse_args()
    groups = summarize(args.paths)
    columns = ["calls", "unseen", "firstBytes", "firstEst", "sentBytes", "sentEst", "readLines", "repeatedLines"]
    writer = csv.writer(sys.stdout)
    writer.writerow(["tools", "output", "task", "tool", *columns])
    for key, counts in sorted(groups.items()):
        writer.writerow([*key, *(counts[field] for field in columns)])


if __name__ == "__main__":
    main()
