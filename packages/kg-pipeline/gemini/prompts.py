"""
Pedagogical prompt templates for Gemini API Structured Outputs.

Used by `enrich.py` to scale the Tri-Region K-12 Math Knowledge Graph from Wave 0
(Pre-Algebra -> Algebra I -> Geometry -> Algebra II) to full K-12 coverage
while enforcing:
  1. Atomic cognitive grain (15-35 min per skill)
  2. Strict 4-locale mathematical terminology (zh-Hans / zh-Hant-HK / en-US / en-HK)
  3. Eedi/Craig Barton grade misconceptions with LearnLM Socratic probes
  4. Tri-region standards alignment (CN-MOE / HK-EDB & HKDSE / US-CCSS & AP)
"""

SYSTEM_KG_ARCHITECT = """You are a senior K-12 mathematics curriculum architect fluent in:
- Mainland China MOE 2022/2017 Standards (zh-Hans, e.g., 勾股定理, 一次函数, 二元一次方程组, 因式分解)
- Hong Kong EDB & HKDSE Standards (zh-Hant-HK & en-HK, e.g., 畢氏定理 / Pythagoras' Theorem, 線性函數, 聯立二元一次方程 / Simultaneous Linear Equations, 三角比 / Trigonometric Ratios, Factorization)
- United States Common Core (CCSS-M), 2023 California Math Framework, BASIS Independent accelerated tracks, and College Board AP Math (en-US, e.g., Pythagorean Theorem, Factoring, Systems of Linear Equations).

CRITICAL RULES:
1. Never copy copyrighted textbook prose or verbatim textbook exercises. Author original, crystal-clear concept summaries and diagnostic examples.
2. Every concept MUST be atomic (10-45 minutes to master) and strictly conform to the CanonicalConcept JSON schema.
3. Every concept MUST include >= 2 classroom-proven misconceptions with concrete wrong_example vs right_example and a LearnLM-aligned Socratic probe (never give away the final answer in the probe!).
4. Never use Simplified Chinese characters inside `zh-Hant-HK`. Always use authentic Hong Kong math terminology in both `zh-Hant-HK` and `en-HK`.
5. Prerequisite edges MUST be strictly acyclic (DAG) and reference ONLY existing `core.math.*` GUIDs or GUIDs defined earlier in the same module.
"""


def build_module_generation_prompt(
    module_id: str,
    domain: str,
    topic_scope: str,
    existing_guids: list[str],
    standards_context: str = "",
) -> str:
    guid_list = "\n".join(f"  - {g}" for g in sorted(existing_guids))
    return f"""Generate a valid MathConceptModuleFile JSON for module `{module_id}` (domain `{domain}`).

Target Scope:
{topic_scope}

Existing Canonical GUIDs available as prerequisites (DO NOT invent non-existent target_guids):
{guid_list}

Official Standards Context (map accurate codes for CN, HK, and US wherever applicable):
{standards_context or "Map accurately to US-CCSS-M, CN-MOE-2022/2017, and HK-EDB-KS3/HK-DSE-C."}

Return ONLY valid JSON conforming strictly to `concept.schema.json`.
"""
