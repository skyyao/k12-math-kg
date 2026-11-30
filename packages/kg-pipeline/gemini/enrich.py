#!/usr/bin/env python3
"""
Gemini API Structured Outputs pipeline for generating, aligning, and enriching
new K-12 Math Knowledge Graph modules with automatic 5-layer CI validation.

Requires:
  pip install google-genai
  export GEMINI_API_KEY=...
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from gemini.prompts import SYSTEM_KG_ARCHITECT, build_module_generation_prompt
from validate import validate_repository


def generate_module(
    repo_root: Path,
    module_id: str,
    domain: str,
    scope: str,
    model: str = "gemini-2.5-pro",
    standards_file: Path | None = None,
) -> Path:
    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        raise SystemExit("Missing GEMINI_API_KEY environment variable.")
    try:
        from google import genai  # type: ignore
        from google.genai import types  # type: ignore
    except ImportError as exc:
        raise SystemExit("Install google-genai first: pip install google-genai") from exc

    core_dir = repo_root / "packages" / "kg-data" / "core"
    existing_guids: list[str] = []
    for fp in sorted(core_dir.glob("*.json")):
        doc = json.loads(fp.read_text(encoding="utf-8"))
        existing_guids.extend(c["guid"] for c in doc.get("concepts", []))

    standards_ctx = standards_file.read_text(encoding="utf-8")[:12000] if standards_file else ""
    prompt = build_module_generation_prompt(module_id, domain, scope, existing_guids, standards_ctx)

    client = genai.Client(api_key=api_key)
    response = client.models.generate_content(
        model=model,
        contents=prompt,
        config=types.GenerateContentConfig(
            system_instruction=SYSTEM_KG_ARCHITECT,
            response_mime_type="application/json",
            temperature=0.2,
        ),
    )

    data = json.loads(response.text)
    out_path = core_dir / f"{module_id}.json"
    out_path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    # Immediately gate with 5-layer CI validator
    report = validate_repository(repo_root)
    if not report.ok:
        print(f"Generated {out_path}, but CI validation flagged {len(report.errors)} errors:")
        for err in report.errors:
            print(f"  [ERROR] {err}")
        raise SystemExit(1)

    print(f"SUCCESS: Generated and validated {out_path} ({len(data.get('concepts', []))} concepts).")
    return out_path


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate & validate a new Math KG module via Gemini API.")
    parser.add_argument("--module-id", required=True, help="e.g., M09_trigonometry_precalc")
    parser.add_argument("--domain", required=True, choices=["NUM", "ALG", "GEO", "STAT", "CALC", "DISC"])
    parser.add_argument("--scope", required=True, help="Natural language scope description")
    parser.add_argument("--model", default="gemini-2.5-pro")
    parser.add_argument("--standards-file", type=Path, default=None)
    parser.add_argument("--repo-root", type=Path, default=Path(__file__).resolve().parents[3])
    args = parser.parse_args()

    generate_module(
        repo_root=args.repo_root,
        module_id=args.module_id,
        domain=args.domain,
        scope=args.scope,
        model=args.model,
        standards_file=args.standards_file,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
