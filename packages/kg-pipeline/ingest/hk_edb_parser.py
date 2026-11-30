#!/usr/bin/env python3
"""
Parser for Hong Kong EDB Recommended Textbook List (RTL) CSV/TSV exports and
HKDSE / KS2 / KS3 Mathematics curriculum syllabus outlines.

Converts tabular EDB book metadata into clean publisher/series registries for
building `tracks/hk/*.json` projections without copying copyrighted text.
"""

from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path
from typing import Any


def parse_edb_rtl_csv(csv_path: Path, subject_filter: str = "Mathematics") -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    with csv_path.open("r", encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            subj = (row.get("Subject") or row.get("科目") or "").strip()
            if subject_filter.lower() not in subj.lower() and "數學" not in subj:
                continue
            records.append(
                {
                    "region": "HK",
                    "subject": subj,
                    "level": (row.get("Level") or row.get("級別") or "").strip(),
                    "title": (row.get("Book Title") or row.get("書名") or "").strip(),
                    "publisher": (row.get("Publisher") or row.get("出版社") or "").strip(),
                    "medium": (row.get("Medium") or row.get("教學語言") or "EMI/CMI").strip(),
                    "edition_year": (row.get("Edition") or row.get("版次") or "").strip(),
                }
            )
    return records


def main() -> int:
    parser = argparse.ArgumentParser(description="Parse HK EDB Recommended Textbook List CSV.")
    parser.add_argument("--csv", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()

    out = parse_edb_rtl_csv(args.csv)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(out, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Parsed {len(out)} HK EDB math textbook records -> {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
