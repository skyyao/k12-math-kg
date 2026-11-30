#!/usr/bin/env python3
"""
Adapter for ingesting US K-12 Math Standards (CCSS-M, California Math Framework)
from open machine-readable CASE / Common Standards Project / standardX JSON feeds.

Outputs normalized standard-reference catalogs ready for Gemini-assisted concept
alignment in `packages/kg-pipeline/gemini/enrich.py`.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any
from urllib.request import Request, urlopen

COMMON_STANDARDS_CCSS_MATH_URL = (
    "https://api.commonstandardsproject.com/api/v1/standard_sets/"
    "49F41F39B38748EE9C5C84608B35B41C"
)


def normalize_case_cfpackage(cf_package: dict[str, Any], framework: str = "US-CCSS-M") -> list[dict[str, Any]]:
    """Normalize a 1EdTech CASE CFPackage JSON document into flat standard refs."""
    items = cf_package.get("CFItems", [])
    normalized = []
    for item in items:
        code = item.get("humanCodingScheme") or item.get("identifier")
        statement = item.get("fullStatement", "").strip()
        if not code or not statement:
            continue
        normalized.append(
            {
                "region": "US",
                "framework": framework,
                "guid": item.get("identifier"),
                "code": code,
                "statement": statement,
                "education_level": item.get("educationLevel", []),
            }
        )
    return normalized


def fetch_json(url: str, api_key: str | None = None) -> dict[str, Any]:
    headers = {"User-Agent": "k12-math-kg-ingestor/0.1"}
    if api_key:
        headers["Api-Key"] = api_key
    req = Request(url, headers=headers)
    with urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main() -> int:
    parser = argparse.ArgumentParser(description="Normalize US CASE / Common Standards math JSON.")
    parser.add_argument("--input-case-json", type=Path, help="Local 1EdTech CASE CFPackage JSON file")
    parser.add_argument("--output", type=Path, required=True, help="Output normalized JSON path")
    parser.add_argument("--framework", default="US-CCSS-M")
    args = parser.parse_args()

    if not args.input_case_json:
        raise SystemExit("Provide --input-case-json pointing to a downloaded 1EdTech CASE CFPackage JSON.")

    raw = json.loads(args.input_case_json.read_text(encoding="utf-8"))
    out = normalize_case_cfpackage(raw, framework=args.framework)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(out, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Normalized {len(out)} US standard items -> {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
