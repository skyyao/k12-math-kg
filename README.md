# `k12-math-kg` & `k12.kai.sarl` — Tri-Region Four-Locale K-12 Math Knowledge Graph & Traceable Learning Platform

**`k12.kai.sarl` 开源核心底座：覆盖中国大陆 / 中国香港 / 美国加州湾区 K–12 全学段的四语数学知识图谱、图感知 FSRS/BKT/KST 引擎与 Gemini 苏格拉底导师**

> An open, commercially permissive (**MIT**) full-stack K–12 Mathematics Knowledge Graph and traceable learning/review platform designed for **Mainland China (`CN`)**, **Hong Kong (`HK`)**, and the **United States / California Bay Area (`US`)** — launching with **Pilot #0** tailored for **BASIS Independent Silicon Valley (BISV) Grade 7 (Algebra I → Algebra II)**.

---

## Core Architecture & Evidence-Backed Pillars

1. **Full K–12 Canonical Concept DAG ("一核多轨" — One Core, Multi-Track)**:
   - **14 Modules (`M00`–`M13`) · 154 Atomic Concepts · 244 Prerequisite Edges · 308 Eedi Misconceptions · Max DAG Depth 21**, spanning **Kindergarten Base-10 Place Value** all the way through **AP Calculus BC (Taylor Series), AP Statistics (Hypothesis Testing & Chi-Square), and HKDSE M1/M2**.
   - **10 Tri-Region Textbook & Curriculum Tracks** mapped cleanly onto the same canonical GUIDs (copyright-safe structural pointers, zero textbook prose):
     - **US California Bay Area**: `us-ca-bisv-g7-alg1-to-alg2` (BISV G7–G8 + Jan Pre-Comp / May Comp), `us-ca-k5-elementary-singapore-im` (Singapore Math / IM K–5), `us-ca-big-ideas-alg1-geo-alg2` (Big Ideas AGA), `us-ca-cusd-cpm-cc3-alg1` (CUSD CPM CC3 & Alg 1), `us-ap-precalc-calc-bc-stats` (AP Precalc / Calc AB & BC / AP Stats).
     - **Mainland China (`CN`)**: `cn-pep-k6-and-senior-high` (人教版小学 1–6 + 高中必修/选必), `cn-pep-junior-high-g7-g9` (人教版七–九年级), `cn-bnu-junior-high-g7-g9` (北师大版七–九年级).
     - **Hong Kong (`HK`)**: `hk-edb-primary-and-dse-m1-m2` (EDB 小一至小六 + HKDSE M1/M2), `hk-edb-pearson-s1-s4` (EDB / Pearson *Mathematics in Action* S1–S4).
2. **Authentic 4-Locale Native Mathematical Terminology (`zh-Hans` / `zh-Hant-HK` / `en-US` / `en-HK`)**:
   - CI-linted regional fidelity: `勾股定理` ↔ `畢氏定理` ↔ `Pythagorean Theorem` ↔ `Pythagoras' Theorem`; `一次函数` ↔ `線性函數`; `二元一次方程组` ↔ `聯立二元一次方程`; `锐角三角函数` ↔ `三角比`; `箱线图` ↔ `框線圖`.
3. **100% Concept Coverage Eedi Diagnostic Probe Bank (`162` Verified 4-Choice Probes)**:
   - Every single concept (`154 / 154 = 100%`) has ≥ 1 mathematically verified 4-choice diagnostic item where **all 3 distractors map 1-to-1 to registered `M-MATH-*` misconceptions** with bilingual targeted feedback.
4. **Zero-Dependency Learning Science Engine (`packages/learning-engine/`)**:
   - **Graph-Aware FSRS v5 DSR Scheduler**: Power-law forgetting curve $R(t, S) = (1 + \frac{19}{81}\frac{t}{S})^{-1/2}$, **Exam Horizon Mode** (auto-boosts target retention to 94% within 21 days of exams like BISV Pre-Comp/Comp), and **FIRe-style Implicit Review Credit** propagating fractional stability credit along `encompassing_weight` edges.
   - **Calibrated BKT + Scaffolding Penalty**: Score-band priors, lucky-guess dampening, Butterfield & Metcalfe **Hypercorrection alerts** on confident errors, and scaffolding caps so hint-assisted answers never create an illusion of competence.
   - **KST Adaptive Prerequisite-Backtrack Diagnostic**: 12-minute radar that traces errors backward along `root_prereq_guid` / `hard` prerequisites while pruning mastered ancestors.
   - **Rohrer Interleaved Daily Planner & 7-Day Misconception Vault**: Enforces zero back-to-back identical concepts and locks every misconception for 7 days (3 days in Exam Sprint) until cleared unassisted on a delayed variant.
5. **Traceable `k12.kai.sarl` Web MVP (`apps/web/`) + Grounded Gemini Socratic Tutor**:
   - Zero-dependency Node 22 + built-in `node:sqlite` **append-only Event Sourcing ledger** (`learning_events`), COPPA-safe parent/guardian accounts (nickname-only learner profiles), live 4-locale UI switcher, clickable **Open Learner Model Evidence Drawer**, **Parent Weekly Digest**, and a **LearnLM-grounded Gemini API Socratic Tutor** (never spoils answers on Turn 1; gracefully falls back to a deterministic KG-grounded Socratic coach when `GEMINI_API_KEY` is unset).

---

## Quick Start

Zero `npm install` or external Python packages needed! Requires only **Python 3.10+** and **Node.js 22+**.

```bash
# 1. Validate full Knowledge Graph (Schema + DAG + Refs + 4-Locale Lint + 100% Probe Coverage)
npm run validate

# 2. Run KG unit tests, graph analytics, Learning Engine tests & Web MVP E2E tests
npm run check:all

# 3. Start the k12.kai.sarl Web MVP locally on http://localhost:4173
# (Optional: export GEMINI_API_KEY="your-key" to enable live Gemini Socratic Tutoring)
npm run start:web
```

Open `http://localhost:4173` — register a parent account OR click **"Launch 1-Click BISV Grade 7 Pilot Demo"** to explore the live Algebra I → II learner state immediately!

---

## Repository Structure

```text
k12-math-kg/
├── packages/
│   ├── kg-schema/         # Draft 2020-12 JSON Schemas + strict TypeScript interfaces
│   ├── kg-pipeline/       # 5-layer CI validator, analytics/HTML explorer, CN/HK/US ingestors, Gemini enricher, tests
│   ├── kg-data/           # 14 canonical K-12 modules (154 concepts), 10 tracks, 162 Eedi probes, 4-locale glossary, manifest
│   └── learning-engine/   # Pure ESM Graph-Aware FSRS v5, Calibrated BKT, KST Diagnostic, Rohrer Interleaver, Event Replay
├── apps/
│   └── web/               # k12.kai.sarl full-stack MVP (Node 22 + SQLite event ledger + 4-locale SPA + Gemini Socratic Tutor)
└── .github/workflows/     # Automated Python + Node 22 GitHub Actions CI
```

---

## Roadmap

- **Wave 0 (`v0.1.0` — Done)**: Pre-Algebra Guardrails → Algebra I → Geometry → Algebra II Bridge (96 concepts, 6 tracks, 5-layer CI).
- **Wave 1 (`v0.2.0` — Done)**: Full K–12 expansion (K–5 Elementary + Precalculus + AP Calc AB/BC + AP Stats + HKDSE M1/M2 → 154 concepts, 10 tracks), **100% Eedi Diagnostic Probe coverage**, `learning-engine` (FSRS/BKT/KST/Interleaver), and full `k12.kai.sarl` Web MVP with Gemini Socratic Tutor.
- **Wave 2 (`v0.3.0`)**: Multi-variant SymPy/CortexJS symbolic input grader (≥ 3 dynamic variants per concept), interactive SVG/Desmos graphing items, and expansion to Physics & Computer Science KGs.

## License

MIT License. Official curriculum codes are referenced purely as metadata pointers; no copyrighted textbook prose or exercises are stored in this repository.
