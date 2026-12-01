#!/usr/bin/env python3
"""
5-Layer Zero-Defect CI Validator for k12-math-kg.

Runs with Python 3.10+ stdlib out-of-the-box, and upgrades to full Draft 2020-12
`jsonschema` verification when installed (or enforced via `--strict-schema`).

Validation layers:
  1. Schema conformance (required keys, regex patterns, enums, numeric bounds)
  2. DAG acyclicity (Kahn topological sort + DFS cycle witness on prerequisite edges)
  3. Cross-file referential integrity (GUIDs, Misconception IDs, Tracks, Diagnostic Items)
  4. 4-locale completeness & regional terminology linter (zh-Hans / zh-Hant-HK / en-US / en-HK)
  5. Pedagogical quality gates (atomic timing, min misconceptions, encompassing weights)
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import defaultdict, deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

LOCALES = ("zh-Hans", "zh-Hant-HK", "en-US", "en-HK")
REGIONS = ("CN", "HK", "US")
DOMAINS = ("NUM", "ALG", "GEO", "STAT", "CALC", "DISC")
BLOOM_LEVELS = ("remember", "understand", "apply", "analyze", "evaluate", "create")
FRAMEWORKS = (
    "CN-MOE-2022",
    "CN-MOE-2017",
    "HK-EDB-KS2",
    "HK-EDB-KS3",
    "HK-DSE-C",
    "HK-DSE-M1",
    "HK-DSE-M2",
    "US-CCSS-M",
    "US-CA-CMF-2023",
    "US-AP-CED",
    "US-AOPS-AMC",
)
GRADING_ENGINES = ("cortexjs", "sympy", "mcq_diagnostic", "proof_rubric")
EQUIVALENCE_MODES = (
    "numeric",
    "algebraic",
    "set_interval",
    "equation",
    "coordinate_graph",
    "geometric_proof",
    "categorical",
)
TARGET_DEPTHS = ("foundation", "standard", "honors", "ap_dse_extended", "competition")
PROBLEM_STYLES = (
    "procedural",
    "word_problem",
    "graphing",
    "two_column_proof",
    "diagram_reasoning",
    "parametric_discussion",
    "visual_inquiry",
    "competition_problem",
)

GUID_RE = re.compile(r"^core\.math\.[a-z0-9_]+\.[a-z0-9_]+$")
MISCONCEPTION_RE = re.compile(r"^M-MATH-[A-Z0-9_]+-[0-9]{2,3}$")
ITEM_ID_RE = re.compile(r"^ITEM-MATH-[A-Z0-9_]+-[0-9]{3}$")
MODULE_ID_RE = re.compile(r"^M[0-9]{2}_[a-z0-9_]+$")
SEMVER_RE = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+$")

# Simplified-only characters that should NOT appear in authentic zh-Hant-HK math prose.
SIMPLIFIED_ONLY_CHARS = set(
    "数线图实变体关组义证对积圆边幂质项负标轴离倾补邻转轴对称"
    "开归验换简达围杂计设运解阶断阶递属联标构绘测识归总"
    "学节册编级课标练题误区错发应导规历国"
)
# Whitelist characters that are actually shared between Simplified and Traditional Chinese
SHARED_CJK = set("对" if False else "负")  # placeholder; refine cleanly below
SIMPLIFIED_ONLY_STRICT = set(
    "数线图实变体关组义证对积圆边幂质项负标轴离倾补邻转称"
    "开归验换简达围杂计设运阶断递属联构绘测识总"
    "学节册编级课练题误区错发应导规历国"
) - set("负幂")  # 負 is trad, 负 is simp; 幂/冪 both appear occasionally in HK math

# Mainland-specific phrases that should use HK equivalents in zh-Hant-HK
HK_FORBIDDEN_PHRASES = {
    "勾股定理": "畢氏定理",
    "勾股": "畢氏",
    "一次函数": "線性函數",
    "有理数": "有理數",
    "无理数": "無理數",
    "实数": "實數",
    "因式分解法": "因式分解法",  # allowed if traditional
    "一元二次方程": "一元二次方程",  # same in trad
    "锐角三角函数": "三角比",
    "二元一次方程组": "聯立二元一次方程",
}


@dataclass
class ValidationReport:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    stats: dict[str, int] = field(default_factory=dict)

    @property
    def ok(self) -> bool:
        return len(self.errors) == 0


def load_json(path: Path) -> Any:
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def check_locale_text(obj: Any, ctx: str, report: ValidationReport) -> None:
    if not isinstance(obj, dict):
        report.errors.append(f"{ctx}: expected LocaleText object")
        return
    for loc in LOCALES:
        val = obj.get(loc)
        if not isinstance(val, str) or not val.strip():
            report.errors.append(f"{ctx}: missing or empty locale '{loc}'")
    extra = set(obj.keys()) - set(LOCALES)
    if extra:
        report.errors.append(f"{ctx}: unexpected locale keys {sorted(extra)}")
    # Terminology lint on zh-Hant-HK
    hk_val = obj.get("zh-Hant-HK", "")
    if isinstance(hk_val, str):
        bad_chars = sorted(set(hk_val) & SIMPLIFIED_ONLY_STRICT)
        if bad_chars:
            report.errors.append(
                f"{ctx} [zh-Hant-HK]: contains Simplified Chinese chars {bad_chars} in '{hk_val}'"
            )
        for cn_phrase, hk_pref in HK_FORBIDDEN_PHRASES.items():
            if cn_phrase != hk_pref and cn_phrase in hk_val:
                report.errors.append(
                    f"{ctx} [zh-Hant-HK]: found Mainland term '{cn_phrase}', expected HK term '{hk_pref}'"
                )


def check_bilingual_brief(obj: Any, ctx: str, report: ValidationReport) -> None:
    if not isinstance(obj, dict):
        report.errors.append(f"{ctx}: expected BilingualBrief object")
        return
    for loc in ("zh-Hans", "en-US"):
        val = obj.get(loc)
        if not isinstance(val, str) or not val.strip():
            report.errors.append(f"{ctx}: missing or empty locale '{loc}'")


def validate_with_jsonschema_if_available(
    repo_root: Path,
    module_files: list[Path],
    track_files: list[Path],
    item_files: list[Path],
    strict_schema: bool,
    report: ValidationReport,
) -> None:
    try:
        import jsonschema  # type: ignore
        from referencing import Registry, Resource  # type: ignore
    except ImportError:
        if strict_schema:
            report.errors.append(
                "--strict-schema requested, but `jsonschema` package is not installed. "
                "Install via `pip install jsonschema`."
            )
        return

    schema_dir = repo_root / "packages" / "kg-schema" / "schemas"
    if not schema_dir.exists():
        fallback_dir = Path(__file__).resolve().parents[2] / "packages" / "kg-schema" / "schemas"
        if fallback_dir.exists():
            schema_dir = fallback_dir
        else:
            if strict_schema:
                report.errors.append(f"Schema directory not found: {schema_dir}")
            return
    resources = []
    loaded_schemas: dict[str, Any] = {}
    for sp in sorted(schema_dir.glob("*.schema.json")):
        doc = load_json(sp)
        loaded_schemas[sp.name] = doc
        res = Resource.from_contents(doc)
        if "$id" in doc:
            resources.append((doc["$id"], res))
        resources.append((sp.name, res))
    registry = Registry().with_resources(resources)

    def run_check(schema_name: str, files: list[Path]) -> None:
        validator = jsonschema.Draft202012Validator(
            loaded_schemas[schema_name], registry=registry
        )
        for fp in files:
            data = load_json(fp)
            for err in sorted(validator.iter_errors(data), key=lambda e: list(e.path)):
                loc = ".".join(str(p) for p in err.path) or "<root>"
                report.errors.append(f"[Draft2020-12] {fp.name}:{loc}: {err.message}")

    run_check("concept.schema.json", module_files)
    run_check("track.schema.json", track_files)
    run_check("diagnostic_item.schema.json", item_files)


def find_cycles(adj: dict[str, list[str]]) -> list[list[str]]:
    """Return concrete cycles using DFS coloring (0=unvisited, 1=visiting, 2=done)."""
    color: dict[str, int] = {node: 0 for node in adj}
    stack: list[str] = []
    cycles: list[list[str]] = []

    def dfs(u: str) -> None:
        color[u] = 1
        stack.append(u)
        for v in adj.get(u, []):
            if v not in color:
                continue
            if color[v] == 1:
                idx = stack.index(v)
                cycles.append(stack[idx:] + [v])
            elif color[v] == 0:
                dfs(v)
        stack.pop()
        color[u] = 2

    for n in sorted(adj):
        if color[n] == 0:
            dfs(n)
    return cycles


def validate_repository(repo_root: Path, strict_schema: bool = False) -> ValidationReport:
    report = ValidationReport()
    data_dir = repo_root / "packages" / "kg-data"
    core_dir = data_dir / "core"
    tracks_dir = data_dir / "tracks"
    items_dir = data_dir / "diagnostic_items"

    module_files = sorted(core_dir.glob("*.json")) if core_dir.exists() else []
    track_files = sorted(tracks_dir.rglob("*.json")) if tracks_dir.exists() else []
    item_files = sorted(items_dir.glob("*.json")) if items_dir.exists() else []

    if not module_files:
        report.errors.append(f"No concept module files found in {core_dir}")
        return report

    # Layer 1a: Optional full Draft 2020-12 jsonschema check
    validate_with_jsonschema_if_available(
        repo_root, module_files, track_files, item_files, strict_schema, report
    )

    # Layer 1b + 3 + 4 + 5: Built-in zero-dep deep validation
    concepts_by_guid: dict[str, dict[str, Any]] = {}
    misconceptions_by_id: dict[str, str] = {}  # misconception_id -> concept_guid
    prereq_adj: dict[str, list[str]] = {}  # concept -> list of prerequisites
    hard_edges = 0
    soft_edges = 0

    for fp in module_files:
        try:
            mod = load_json(fp)
        except Exception as exc:
            report.errors.append(f"{fp.name}: invalid JSON ({exc})")
            continue

        mod_id = mod.get("module_id", "")
        if not isinstance(mod_id, str) or not MODULE_ID_RE.match(mod_id):
            report.errors.append(f"{fp.name}: invalid module_id '{mod_id}'")
        if mod.get("domain") not in DOMAINS:
            report.errors.append(f"{fp.name}: invalid domain '{mod.get('domain')}'")
        if not isinstance(mod.get("version"), str) or not SEMVER_RE.match(mod["version"]):
            report.errors.append(f"{fp.name}: invalid version '{mod.get('version')}'")
        check_locale_text(mod.get("i18n_title"), f"{fp.name}.i18n_title", report)

        concepts = mod.get("concepts")
        if not isinstance(concepts, list) or not concepts:
            report.errors.append(f"{fp.name}: 'concepts' must be a non-empty array")
            continue

        for idx, c in enumerate(concepts):
            c_ctx = f"{fp.name}:concepts[{idx}]"
            if not isinstance(c, dict):
                report.errors.append(f"{c_ctx}: concept must be an object")
                continue
            guid = c.get("guid", "")
            if not isinstance(guid, str) or not GUID_RE.match(guid):
                report.errors.append(f"{c_ctx}: invalid guid '{guid}'")
                continue
            c_ctx = f"{fp.name}({guid})"
            if guid in concepts_by_guid:
                report.errors.append(f"{c_ctx}: duplicate concept guid '{guid}'")
            concepts_by_guid[guid] = c
            prereq_adj[guid] = []

            if c.get("domain") not in DOMAINS:
                report.errors.append(f"{c_ctx}: invalid domain '{c.get('domain')}'")
            if c.get("bloom_level") not in BLOOM_LEVELS:
                report.errors.append(f"{c_ctx}: invalid bloom_level '{c.get('bloom_level')}'")
            mins = c.get("estimated_mastery_minutes")
            if not isinstance(mins, int) or not (10 <= mins <= 45):
                report.errors.append(
                    f"{c_ctx}: estimated_mastery_minutes must be integer 10..45 (got {mins})"
                )

            tgs = c.get("typical_grade_span")
            if not isinstance(tgs, dict):
                report.errors.append(f"{c_ctx}: missing typical_grade_span")
            else:
                for k in ("CN", "HK", "US_STD", "US_ACC"):
                    if not isinstance(tgs.get(k), str) or not tgs[k].strip():
                        report.errors.append(f"{c_ctx}: typical_grade_span missing '{k}'")

            i18n = c.get("i18n")
            if not isinstance(i18n, dict):
                report.errors.append(f"{c_ctx}: missing i18n object")
            else:
                # Validate each locale entry + check HK terminology
                title_map = {}
                summary_map = {}
                for loc in LOCALES:
                    entry = i18n.get(loc)
                    if not isinstance(entry, dict):
                        report.errors.append(f"{c_ctx}.i18n: missing locale '{loc}'")
                        continue
                    title_map[loc] = entry.get("title", "")
                    summary_map[loc] = entry.get("summary", "")
                    kt = entry.get("key_terms")
                    if not isinstance(kt, list) or not kt or not all(
                        isinstance(t, str) and t.strip() for t in kt
                    ):
                        report.errors.append(
                            f"{c_ctx}.i18n.{loc}.key_terms: must be non-empty string list"
                        )
                    elif loc == "zh-Hant-HK":
                        for term in kt:
                            bad_chars = sorted(set(term) & SIMPLIFIED_ONLY_STRICT)
                            if bad_chars:
                                report.errors.append(
                                    f"{c_ctx}.i18n.zh-Hant-HK.key_terms: Simplified chars {bad_chars} in '{term}'"
                                )
                if len(title_map) == len(LOCALES):
                    check_locale_text(title_map, f"{c_ctx}.i18n.title", report)
                    check_locale_text(summary_map, f"{c_ctx}.i18n.summary", report)

            prereqs = c.get("prerequisites")
            if not isinstance(prereqs, list):
                report.errors.append(f"{c_ctx}: prerequisites must be a list")
            else:
                seen_targets = set()
                for p_idx, p in enumerate(prereqs):
                    p_ctx = f"{c_ctx}.prerequisites[{p_idx}]"
                    if not isinstance(p, dict):
                        report.errors.append(f"{p_ctx}: must be object")
                        continue
                    t_guid = p.get("target_guid", "")
                    if not isinstance(t_guid, str) or not GUID_RE.match(t_guid):
                        report.errors.append(f"{p_ctx}: invalid target_guid '{t_guid}'")
                    elif t_guid == guid:
                        report.errors.append(f"{p_ctx}: self-loop prerequisite on '{guid}'")
                    elif t_guid in seen_targets:
                        report.errors.append(f"{p_ctx}: duplicate prerequisite '{t_guid}'")
                    else:
                        seen_targets.add(t_guid)
                        prereq_adj[guid].append(t_guid)

                    strength = p.get("strength")
                    if strength == "hard":
                        hard_edges += 1
                    elif strength == "soft":
                        soft_edges += 1
                    else:
                        report.errors.append(f"{p_ctx}: invalid strength '{strength}'")

                    w = p.get("encompassing_weight")
                    if not isinstance(w, (int, float)) or not (0.0 <= float(w) <= 1.0):
                        report.errors.append(
                            f"{p_ctx}: encompassing_weight must be in [0.0, 1.0] (got {w})"
                        )
                    check_bilingual_brief(p.get("rationale"), f"{p_ctx}.rationale", report)

            miscs = c.get("misconceptions")
            if not isinstance(miscs, list) or len(miscs) < 2:
                report.errors.append(
                    f"{c_ctx}: pedagogical gate requires >= 2 misconceptions per concept"
                )
            else:
                for m_idx, m in enumerate(miscs):
                    m_ctx = f"{c_ctx}.misconceptions[{m_idx}]"
                    if not isinstance(m, dict):
                        report.errors.append(f"{m_ctx}: must be object")
                        continue
                    mid = m.get("misconception_id", "")
                    if not isinstance(mid, str) or not MISCONCEPTION_RE.match(mid):
                        report.errors.append(f"{m_ctx}: invalid misconception_id '{mid}'")
                    elif mid in misconceptions_by_id:
                        report.errors.append(
                            f"{m_ctx}: duplicate misconception_id '{mid}' (also in {misconceptions_by_id[mid]})"
                        )
                    else:
                        misconceptions_by_id[mid] = guid
                    check_locale_text(m.get("i18n_label"), f"{m_ctx}.i18n_label", report)
                    for fld in ("wrong_example", "right_example"):
                        if not isinstance(m.get(fld), str) or not m[fld].strip():
                            report.errors.append(f"{m_ctx}: missing '{fld}'")
                    check_bilingual_brief(
                        m.get("socratic_probe"), f"{m_ctx}.socratic_probe", report
                    )

            srefs = c.get("standard_refs")
            if not isinstance(srefs, list) or not srefs:
                report.errors.append(f"{c_ctx}: must have >= 1 standard_refs")
            else:
                regions_seen = set()
                for s_idx, sr in enumerate(srefs):
                    if not isinstance(sr, dict):
                        report.errors.append(f"{c_ctx}.standard_refs[{s_idx}]: must be object")
                        continue
                    if sr.get("region") not in REGIONS:
                        report.errors.append(
                            f"{c_ctx}.standard_refs[{s_idx}]: invalid region '{sr.get('region')}'"
                        )
                    else:
                        regions_seen.add(sr["region"])
                    if sr.get("framework") not in FRAMEWORKS:
                        report.errors.append(
                            f"{c_ctx}.standard_refs[{s_idx}]: invalid framework '{sr.get('framework')}'"
                        )
                    if not isinstance(sr.get("code"), str) or not sr["code"].strip():
                        report.errors.append(f"{c_ctx}.standard_refs[{s_idx}]: empty code")
                if len(regions_seen) < 2:
                    report.warnings.append(
                        f"{c_ctx}: only mapped to {sorted(regions_seen)}; consider tri-region alignment"
                    )

            sg = c.get("symbolic_grading")
            if not isinstance(sg, dict):
                report.errors.append(f"{c_ctx}: missing symbolic_grading")
            else:
                if sg.get("engine") not in GRADING_ENGINES:
                    report.errors.append(f"{c_ctx}: invalid grading engine '{sg.get('engine')}'")
                if sg.get("equivalence_mode") not in EQUIVALENCE_MODES:
                    report.errors.append(
                        f"{c_ctx}: invalid equivalence_mode '{sg.get('equivalence_mode')}'"
                    )

    # Layer 3a: Referential integrity across prerequisites & misconception root_prereq_guid
    out_degree: dict[str, int] = defaultdict(int)
    for guid, c in concepts_by_guid.items():
        for p in c.get("prerequisites", []):
            target = p.get("target_guid")
            if target not in concepts_by_guid:
                report.errors.append(
                    f"{guid}: prerequisite target_guid '{target}' does not exist in core/"
                )
            else:
                out_degree[target] += 1
        for m in c.get("misconceptions", []):
            rguid = m.get("root_prereq_guid")
            if rguid is not None and rguid not in concepts_by_guid:
                report.errors.append(
                    f"{guid} ({m.get('misconception_id')}): root_prereq_guid '{rguid}' does not exist"
                )

    # Layer 2: DAG acyclicity check
    cycles = find_cycles(prereq_adj)
    for cyc in cycles:
        report.errors.append(f"[DAG Cycle] Prerequisite cycle detected: {' -> '.join(cyc)}")

    # Check isolated/orphan nodes (no prerequisites AND nobody depends on it)
    for guid, c in concepts_by_guid.items():
        if not c.get("prerequisites") and out_degree[guid] == 0:
            report.warnings.append(
                f"{guid}: isolated node (0 prerequisites and 0 downstream dependents)"
            )

    # Layer 3b: Validate Tracks
    track_ids = set()
    for tf in track_files:
        try:
            tr = load_json(tf)
        except Exception as exc:
            report.errors.append(f"{tf.name}: invalid JSON ({exc})")
            continue
        tid = tr.get("track_id", "")
        t_ctx = f"{tf.name}({tid})"
        if not tid or tid in track_ids:
            report.errors.append(f"{t_ctx}: missing or duplicate track_id")
        track_ids.add(tid)
        if tr.get("region") not in REGIONS:
            report.errors.append(f"{t_ctx}: invalid region '{tr.get('region')}'")
        check_locale_text(tr.get("i18n_name"), f"{t_ctx}.i18n_name", report)
        for m_idx, ms in enumerate(tr.get("exam_milestones", [])):
            check_locale_text(ms.get("i18n_label"), f"{t_ctx}.exam_milestones[{m_idx}]", report)

        units = tr.get("units", [])
        if not isinstance(units, list) or not units:
            report.errors.append(f"{t_ctx}: must contain >= 1 unit")
        for u_idx, u in enumerate(units):
            u_ctx = f"{t_ctx}.units[{u_idx}]"
            check_locale_text(u.get("i18n_title"), f"{u_ctx}.i18n_title", report)
            mappings = u.get("concept_mappings", [])
            if not mappings:
                report.errors.append(f"{u_ctx}: empty concept_mappings")
            for cm_idx, cm in enumerate(mappings):
                cg = cm.get("concept_guid")
                if cg not in concepts_by_guid:
                    report.errors.append(
                        f"{u_ctx}.concept_mappings[{cm_idx}]: unknown concept_guid '{cg}'"
                    )
                if cm.get("target_depth") not in TARGET_DEPTHS:
                    report.errors.append(
                        f"{u_ctx}.concept_mappings[{cm_idx}]: invalid target_depth '{cm.get('target_depth')}'"
                    )
                styles = cm.get("required_styles", [])
                if not styles or not all(s in PROBLEM_STYLES for s in styles):
                    report.errors.append(
                        f"{u_ctx}.concept_mappings[{cm_idx}]: invalid required_styles {styles}"
                    )

    # Layer 3c: Validate Diagnostic Items
    item_ids = set()
    covered_concepts = set()
    total_items = 0
    for itf in item_files:
        try:
            bank = load_json(itf)
        except Exception as exc:
            report.errors.append(f"{itf.name}: invalid JSON ({exc})")
            continue
        for idx, item in enumerate(bank.get("items", [])):
            total_items += 1
            iid = item.get("item_id", "")
            i_ctx = f"{itf.name}({iid or idx})"
            if not isinstance(iid, str) or not ITEM_ID_RE.match(iid):
                report.errors.append(f"{i_ctx}: invalid item_id '{iid}'")
            elif iid in item_ids:
                report.errors.append(f"{i_ctx}: duplicate item_id '{iid}'")
            item_ids.add(iid)

            cg = item.get("concept_guid")
            if cg not in concepts_by_guid:
                report.errors.append(f"{i_ctx}: unknown concept_guid '{cg}'")
            else:
                covered_concepts.add(cg)
            check_locale_text(item.get("i18n_stem"), f"{i_ctx}.i18n_stem", report)

            if item.get("item_type") == "mcq_diagnostic":
                opts = item.get("options", [])
                if len(opts) != 4:
                    report.errors.append(f"{i_ctx}: mcq_diagnostic requires exactly 4 options")
                correct_count = 0
                for o in opts:
                    if o.get("is_correct") is True:
                        correct_count += 1
                        if o.get("misconception_id") is not None:
                            report.errors.append(
                                f"{i_ctx} option {o.get('key')}: correct option must have misconception_id=null"
                            )
                    else:
                        mid = o.get("misconception_id")
                        if mid not in misconceptions_by_id:
                            report.errors.append(
                                f"{i_ctx} option {o.get('key')}: distractor misconception_id '{mid}' not found"
                            )
                    check_bilingual_brief(
                        o.get("targeted_feedback"),
                        f"{i_ctx}.option[{o.get('key')}].targeted_feedback",
                        report,
                    )
                if correct_count != 1:
                    report.errors.append(
                        f"{i_ctx}: mcq_diagnostic must have exactly 1 correct option (got {correct_count})"
                    )

    report.stats = {
        "modules": len(module_files),
        "concepts": len(concepts_by_guid),
        "edges": hard_edges + soft_edges,
        "hard_edges": hard_edges,
        "soft_edges": soft_edges,
        "misconceptions": len(misconceptions_by_id),
        "tracks": len(track_files),
        "diagnostic_items": total_items,
        "probe_covered_concepts": len(covered_concepts),
    }
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Validate k12-math-kg repository integrity.")
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=Path(__file__).resolve().parents[2],
        help="Path to repository root",
    )
    parser.add_argument(
        "--strict-schema",
        action="store_true",
        help="Require `jsonschema` Draft 2020-12 library to be installed and enforced.",
    )
    parser.add_argument(
        "--require-full-probe-coverage",
        action="store_true",
        help="Fail CI if any canonical concept lacks an Eedi diagnostic probe.",
    )
    args = parser.parse_args(argv)

    report = validate_repository(args.repo_root, strict_schema=args.strict_schema)
    s = report.stats
    cov = s.get("probe_covered_concepts", 0)
    tot = s.get("concepts", 0)
    cov_pct = (cov / tot * 100.0) if tot else 0.0
    if args.require_full_probe_coverage and cov < tot:
        report.errors.append(
            f"Diagnostic probe coverage is {cov}/{tot} ({cov_pct:.1f}%), expected 100%"
        )
    print("=== k12-math-kg CI Validation Summary ===")
    print(
        f"Modules: {s.get('modules', 0)} | Concepts: {tot} | "
        f"Edges: {s.get('edges', 0)} (hard={s.get('hard_edges', 0)}, soft={s.get('soft_edges', 0)}) | "
        f"Misconceptions: {s.get('misconceptions', 0)} | Tracks: {s.get('tracks', 0)} | "
        f"Diagnostic Items: {s.get('diagnostic_items', 0)} (Coverage: {cov}/{tot} = {cov_pct:.1f}%)"
    )
    if report.warnings:
        print(f"\nWarnings ({len(report.warnings)}):")
        for w in report.warnings[:25]:
            print(f"  [WARN] {w}")
        if len(report.warnings) > 25:
            print(f"  ... and {len(report.warnings) - 25} more warnings")
    if report.errors:
        print(f"\nFAILED with {len(report.errors)} error(s):")
        for e in report.errors:
            print(f"  [ERROR] {e}")
        return 1
    print("\nPASSED: All 5 validation layers succeeded with 0 errors.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
