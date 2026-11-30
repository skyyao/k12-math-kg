# `k12-math-kg` — Tri-Region Four-Locale K-12 Mathematics Knowledge Graph

**`k12.kai.sarl` 核心数学知识图谱底座（中国大陆 / 中国香港 / 美国加州湾区）**

> An open, commercially permissive (**MIT**), engineering-grade K-12 Mathematics Knowledge Graph designed to power adaptive prerequisite diagnosis, Graph-Aware FSRS spaced repetition, Eedi-grade misconception tracking, and LearnLM-aligned Gemini API tutoring across **Mainland China (`CN`)**, **Hong Kong (`HK`)**, and the **United States / California Bay Area (`US`)**.

---

## Why This Knowledge Graph Is Different

Most open-source math taxonomies stop at flat topic names or a single country's textbook outline. `k12-math-kg` is engineered around **6 foundational pillars**:

1. **One Canonical Concept DAG, Multi-Track Textbook Projections ("一核多轨")**:
   - Language- and textbook-agnostic atomic math concepts (`core.math.*`, 10–45 min cognitive grain) form a single strictly acyclic prerequisite DAG.
   - Regional textbook editions and school acceleration tracks (**BISV Accelerated Integrated**, **California Big Ideas Math**, **Cupertino CUSD CPM**, **Mainland China PEP 人教版 & BNU 北师大版**, **Hong Kong EDB / Pearson *Mathematics in Action***) are clean, copyright-safe JSON projections over the *same* canonical GUIDs.
2. **Authentic 4-Locale Native Mathematical Terminology (`zh-Hans` / `zh-Hant-HK` / `en-US` / `en-HK`)**:
   - First-class regional fidelity enforced by automated CI linting — e.g., `勾股定理` (`zh-Hans`) ↔ `畢氏定理` (`zh-Hant-HK`) ↔ `Pythagorean Theorem` (`en-US`) ↔ `Pythagoras' Theorem` (`en-HK`); `因式分解 / Factoring / Factorization`; `二元一次方程组 / 聯立二元一次方程 / Systems of Linear Equations / Simultaneous Linear Equations`.
3. **Eedi-Grade Misconception Engineering Built Into Every Concept**:
   - Every single concept ships with **≥ 2 classroom-proven misconceptions (`M-MATH-*`)**, each paired with concrete `wrong_example` vs. `right_example`, upstream `root_prereq_guid`, and a **LearnLM-aligned Socratic probe** (guiding questions that never give away the answer).
4. **Graph-Aware FSRS Encompassing Weights**:
   - Every prerequisite edge carries `strength` (`hard` | `soft`) and `encompassing_weight` (`0.0–1.0`) so reviewing an advanced composite skill (e.g., *Logarithmic Equations* or *Quadratic Formula*) propagates fractional implicit-review credit to mastered foundational nodes.
5. **Symbolic Grading & Delayed Variant Readiness**:
   - Every node specifies its grading engine (`cortexjs`, `sympy`, `mcq_diagnostic`, `proof_rubric`) and mathematical equivalence mode, plus Eedi diagnostic probes where every distractor maps 1-to-1 to a canonical `misconception_id`.
6. **5-Layer Zero-Defect CI Pipeline**:
   - Automated Draft 2020-12 JSON Schema conformance, Tarjan/DFS DAG cycle detection, cross-file referential integrity, 4-locale regional terminology linting, and SHA-256 manifest verification.

---

## Wave 0 Scope (Current Release `v0.1.0`)

Wave 0 delivers complete, end-to-end depth across the critical middle-to-high-school bridge (**Pre-Algebra Guardrails → Algebra I → Euclidean Geometry & Proofs → Algebra II Bridge + CA Data Science + AMC 8/10 Enrichment**):

- **9 Canonical Modules (`packages/kg-data/core/M00..M08.json`)**: 96 atomic concepts, 192+ Eedi-grade misconceptions, tri-region standards (`US-CCSS-M`, `US-CA-CMF-2023`, `US-AOPS-AMC`, `CN-MOE-2022/2017`, `HK-EDB-KS3`, `HK-DSE-C`).
- **6 Tri-Region Textbook & Curriculum Tracks (`packages/kg-data/tracks/`)**:
  - `us-ca-bisv-g7-alg1-to-alg2` (BASIS Independent Silicon Valley Grade 7–8 + Pre-Comp/Comp milestones)
  - `us-ca-big-ideas-alg1-geo-alg2` (California Big Ideas Math AGA)
  - `us-ca-cusd-cpm-cc3-alg1` (Cupertino CUSD CPM Core Connections 3 & Algebra)
  - `cn-pep-junior-high-g7-g9` (中国人教版七–九年级全册)
  - `cn-bnu-junior-high-g7-g9` (中国北师大版七–九年级对照轨)
  - `hk-edb-pearson-s1-s4` (香港 EDB / Pearson *Mathematics in Action* S1–S4)
- **Diagnostic Probe Bank (`packages/kg-data/diagnostic_items/`)**: Eedi-style 4-choice misconception probes with SymPy variant hints.

---

## Quick Start

Zero external dependencies required to validate, test, analyze, and explore locally (Python 3.10+):

```bash
# 1. Run 5-layer CI validator (Schema + DAG acyclicity + Refs + 4-Locale Lint + Quality Gates)
python3 packages/kg-pipeline/validate.py

# 2. Run unit tests
python3 -m unittest discover -s packages/kg-pipeline/tests -v

# 3. Run graph analytics, refresh SHA-256 manifest, and build interactive HTML explorer
python3 packages/kg-pipeline/analyze.py
# Open outputs/kg_explorer.html in your browser!
```

### Optional: Full Strict Draft 2020-12 Schema & Gemini Scaling Pipeline

```bash
pip install -e ".[dev,gemini]"
python3 packages/kg-pipeline/validate.py --strict-schema

# Scale to new modules (e.g., Precalculus / AP Calculus / Elementary K-5) using Gemini Structured Outputs + Auto-CI:
export GEMINI_API_KEY="your-key"
python3 packages/kg-pipeline/gemini/enrich.py \
  --module-id M09_precalculus_trig \
  --domain ALG \
  --scope "Unit circle, radian measure, trig graphs, trig identities, Law of Sines & Cosines"
```

---

## Repository Structure

```text
k12-math-kg/
├── packages/
│   ├── kg-schema/         # Draft 2020-12 JSON Schemas + strict TypeScript interfaces
│   ├── kg-pipeline/       # 5-layer CI validator, analytics/HTML explorer, CN/HK/US ingestors, Gemini enricher, tests
│   └── kg-data/           # Versioned canonical math DAG, 4-locale glossary, tri-region tracks, diagnostic probes, manifest
└── .github/workflows/     # Automated GitHub Actions CI
```

## Roadmap

- **Wave 0 (`v0.1.0` — Done)**: Pre-Algebra Guardrails → Algebra I → Geometry & Proofs → Algebra II Bridge + 6 Tri-Region Tracks + CI + Interactive Explorer.
- **Wave 1 (`v0.2.0`)**: Complete K–5 Elementary Math (Singapore Math / CN PEP G1–G6 / HK P1–P6 / US Bridges & IM) + Senior High (`Precalculus`, `AP Calculus AB/BC`, `AP Statistics`, `HKDSE M1/M2`, `CN 高中必修+选必`).
- **Wave 2 (`v0.3.0`)**: Full Eedi-grade diagnostic bank (≥ 3 probes/concept) + SymPy automated isomorphic variant generator.

## License

MIT License. Official curriculum codes are referenced purely as metadata pointers; no copyrighted textbook prose or exercises are stored in this repository.
