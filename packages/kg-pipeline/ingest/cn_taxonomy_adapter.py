#!/usr/bin/env python3
"""
Commercial-safe adapter for ingesting Mainland China K-12 Math micro-topics from
ODbL-1.0 / CC-BY-SA-4.0 repositories (e.g., `goralcao/china-skill-taxonomy` /
`LiXizhi/CnK12Taxonomy`) and verifying license compliance before alignment.

IMPORTANT: Explicitly rejects CC-BY-NC sources (such as `cn-math-taxonomy`) to keep
`k12-math-kg` commercially clean.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

ALLOWED_LICENSES = {"MIT", "Apache-2.0", "BSD-3-Clause", "CC0-1.0", "ODbL-1.0", "CC-BY-SA-4.0", "ODbL-1.0 AND CC-BY-SA-4.0"}


def adapt_cn_taxonomy(topics_path: Path, deps_path: Path | None, declared_license: str) -> dict[str, Any]:
    if declared_license not in ALLOWED_LICENSES:
        raise ValueError(
            f"Refusing to ingest source with license '{declared_license}'. "
            f"Allowed commercially compatible licenses: {sorted(ALLOWED_LICENSES)}"
        )
    topics = json.loads(topics_path.read_text(encoding="utf-8"))
    deps = json.loads(deps_path.read_text(encoding="utf-8")) if deps_path and deps_path.exists() else []

    math_topics = [
        t for t in topics
        if str(t.get("subject", "")).lower() in {"math", "mathematics", "数学"}
    ]
    return {
        "source_license": declared_license,
        "region": "CN",
        "topic_count": len(math_topics),
        "dependency_count": len(deps),
        "topics": math_topics,
        "dependencies": deps,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Ingest commercially safe CN K-12 math taxonomy.")
    parser.add_argument("--topics", type=Path, required=True)
    parser.add_argument("--deps", type=Path, default=None)
    parser.add_argument("--license", required=True, help="Verified SPDX license of the source repo")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()

    result = adapt_cn_taxonomy(args.topics, args.deps, args.license)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Adapted {result['topic_count']} CN math topics (license={args.license}) -> {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
