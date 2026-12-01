"""Unit tests for the 5-layer k12-math-kg CI validator."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

PIPELINE_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(PIPELINE_DIR))

from validate import find_cycles, validate_repository


def _make_valid_concept(guid: str, prereqs: list[dict] | None = None, hk_title: str = "線性方程") -> dict:
    return {
        "guid": guid,
        "domain": "ALG",
        "subdomain": "test",
        "version": "0.1.0",
        "estimated_mastery_minutes": 20,
        "bloom_level": "apply",
        "typical_grade_span": {"CN": "G7", "HK": "S1", "US_STD": "G8", "US_ACC": "G7"},
        "i18n": {
            "zh-Hans": {"title": "线性方程", "summary": "解一元一次方程的基本方法。", "key_terms": ["方程"]},
            "zh-Hant-HK": {"title": hk_title, "summary": "解一元一次方程的基本方法。", "key_terms": ["方程"]},
            "en-US": {"title": "Linear Equations", "summary": "Solving single-variable linear equations.", "key_terms": ["equation"]},
            "en-HK": {"title": "Linear Equations", "summary": "Solving linear equations in one unknown.", "key_terms": ["equation"]},
        },
        "prerequisites": prereqs or [],
        "misconceptions": [
            {
                "misconception_id": f"M-MATH-{guid.split('.')[-1].upper()}-01",
                "i18n_label": {
                    "zh-Hans": "移项忘记变号",
                    "zh-Hant-HK": "移項忘記變號",
                    "en-US": "Forgetting to invert sign when moving terms",
                    "en-HK": "Forgetting to change sign when transposing terms",
                },
                "wrong_example": "x + 3 = 7 => x = 10",
                "right_example": "x + 3 = 7 => x = 4",
                "root_prereq_guid": None,
                "socratic_probe": {
                    "zh-Hans": "等式两边同时减去 3 后，左边剩下什么？",
                    "en-US": "What happens when you subtract 3 from both sides of the equation?",
                },
            },
            {
                "misconception_id": f"M-MATH-{guid.split('.')[-1].upper()}-02",
                "i18n_label": {
                    "zh-Hans": "系数除法颠倒",
                    "zh-Hant-HK": "係數除法顛倒",
                    "en-US": "Inverting numerator and denominator when dividing by coefficient",
                    "en-HK": "Dividing the coefficient by the constant instead",
                },
                "wrong_example": "4x = 2 => x = 2",
                "right_example": "4x = 2 => x = 1/2",
                "root_prereq_guid": None,
                "socratic_probe": {
                    "zh-Hans": "把 x = 2 代回 4x = 2，左边等于多少？",
                    "en-US": "If x = 2, what does 4x equal?",
                },
            },
        ],
        "standard_refs": [
            {"region": "US", "framework": "US-CCSS-M", "code": "8.EE.C.7"},
            {"region": "CN", "framework": "CN-MOE-2022", "code": "CN-G7-ALG-1"},
            {"region": "HK", "framework": "HK-EDB-KS3", "code": "HK-S1-ALG-1"},
        ],
        "symbolic_grading": {"engine": "cortexjs", "equivalence_mode": "equation"},
    }


class TestValidator(unittest.TestCase):
    def test_cycle_detector_catches_cycle(self) -> None:
        cycles = find_cycles({"a": ["b"], "b": ["c"], "c": ["a"]})
        self.assertTrue(len(cycles) >= 1)

    def test_rejects_simplified_chinese_in_hk_locale(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            core = root / "packages" / "kg-data" / "core"
            core.mkdir(parents=True)
            mod = {
                "module_id": "M01_test",
                "domain": "ALG",
                "version": "0.1.0",
                "i18n_title": {
                    "zh-Hans": "测试",
                    "zh-Hant-HK": "測試",
                    "en-US": "Test",
                    "en-HK": "Test",
                },
                "concepts": [_make_valid_concept("core.math.alg.eq1", hk_title="勾股定理")],
            }
            (core / "M01_test.json").write_text(json.dumps(mod, ensure_ascii=False), encoding="utf-8")
            report = validate_repository(root)
            self.assertFalse(report.ok)
            self.assertTrue(any("畢氏定理" in e for e in report.errors))

    def test_rejects_prerequisite_cycle(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            core = root / "packages" / "kg-data" / "core"
            core.mkdir(parents=True)
            c1 = _make_valid_concept(
                "core.math.alg.node_a",
                prereqs=[
                    {
                        "target_guid": "core.math.alg.node_b",
                        "strength": "hard",
                        "encompassing_weight": 0.5,
                        "rationale": {"zh-Hans": "依赖 B", "en-US": "Depends on B"},
                    }
                ],
            )
            c2 = _make_valid_concept(
                "core.math.alg.node_b",
                prereqs=[
                    {
                        "target_guid": "core.math.alg.node_a",
                        "strength": "hard",
                        "encompassing_weight": 0.5,
                        "rationale": {"zh-Hans": "依赖 A", "en-US": "Depends on A"},
                    }
                ],
            )
            mod = {
                "module_id": "M01_cycle",
                "domain": "ALG",
                "version": "0.1.0",
                "i18n_title": {
                    "zh-Hans": "环测试",
                    "zh-Hant-HK": "環測試",
                    "en-US": "Cycle Test",
                    "en-HK": "Cycle Test",
                },
                "concepts": [c1, c2],
            }
            (core / "M01_cycle.json").write_text(json.dumps(mod, ensure_ascii=False), encoding="utf-8")
            report = validate_repository(root)
            self.assertFalse(report.ok)
            self.assertTrue(any("DAG Cycle" in e for e in report.errors))

    def test_real_repo_passes_all_validation_layers(self) -> None:
        core_dir = REPO_ROOT / "packages" / "kg-data" / "core"
        if not core_dir.exists() or not list(core_dir.glob("*.json")):
            self.skipTest("Core KG data not yet populated")
        report = validate_repository(REPO_ROOT)
        self.assertTrue(report.ok, msg="\n".join(report.errors))
        self.assertEqual(
            report.stats.get("probe_covered_concepts"),
            report.stats.get("concepts"),
            msg="Expected 100% Eedi diagnostic probe coverage across all canonical concepts",
        )


if __name__ == "__main__":
    unittest.main()
