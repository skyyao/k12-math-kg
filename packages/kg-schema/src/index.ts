/**
 * Strict TypeScript definitions mirroring packages/kg-schema/schemas/*.schema.json
 * for k12.kai.sarl Tri-Region Four-Locale K-12 Math Knowledge Graph.
 */

export type Locale = 'zh-Hans' | 'zh-Hant-HK' | 'en-US' | 'en-HK';
export type Region = 'CN' | 'HK' | 'US';
export type MathDomain = 'NUM' | 'ALG' | 'GEO' | 'STAT' | 'CALC' | 'DISC';
export type BloomLevel =
  | 'remember'
  | 'understand'
  | 'apply'
  | 'analyze'
  | 'evaluate'
  | 'create';

export type StandardFramework =
  | 'CN-MOE-2022'
  | 'CN-MOE-2017'
  | 'HK-EDB-KS2'
  | 'HK-EDB-KS3'
  | 'HK-DSE-C'
  | 'HK-DSE-M1'
  | 'HK-DSE-M2'
  | 'US-CCSS-M'
  | 'US-CA-CMF-2023'
  | 'US-AP-CED'
  | 'US-AOPS-AMC';

export type LocaleText = Record<Locale, string>;

export interface BilingualBrief {
  'zh-Hans': string;
  'en-US': string;
}

export interface ConceptLocaleEntry {
  title: string;
  summary: string;
  key_terms: string[];
}

export interface PrerequisiteEdge {
  target_guid: string;
  strength: 'hard' | 'soft';
  /** Fractional implicit-review credit [0.0, 1.0] propagated in Graph-Aware FSRS. */
  encompassing_weight: number;
  rationale: BilingualBrief;
}

export interface Misconception {
  misconception_id: string;
  i18n_label: LocaleText;
  wrong_example: string;
  right_example: string;
  root_prereq_guid?: string | null;
  socratic_probe: BilingualBrief;
}

export interface StandardRef {
  region: Region;
  framework: StandardFramework;
  code: string;
}

export interface TypicalGradeSpan {
  CN: string;
  HK: string;
  US_STD: string;
  US_ACC: string;
}

export interface SymbolicGradingSpec {
  engine: 'cortexjs' | 'sympy' | 'mcq_diagnostic' | 'proof_rubric';
  equivalence_mode:
    | 'numeric'
    | 'algebraic'
    | 'set_interval'
    | 'equation'
    | 'coordinate_graph'
    | 'geometric_proof'
    | 'categorical';
}

export interface CanonicalConcept {
  guid: string;
  domain: MathDomain;
  subdomain: string;
  version: string;
  estimated_mastery_minutes: number;
  bloom_level: BloomLevel;
  typical_grade_span: TypicalGradeSpan;
  i18n: Record<Locale, ConceptLocaleEntry>;
  prerequisites: PrerequisiteEdge[];
  misconceptions: Misconception[];
  standard_refs: StandardRef[];
  symbolic_grading: SymbolicGradingSpec;
}

export interface MathConceptModuleFile {
  $schema?: string;
  module_id: string;
  domain: MathDomain;
  version: string;
  i18n_title: LocaleText;
  concepts: CanonicalConcept[];
}

export type TrackDepth =
  | 'foundation'
  | 'standard'
  | 'honors'
  | 'ap_dse_extended'
  | 'competition';

export type ProblemStyle =
  | 'procedural'
  | 'word_problem'
  | 'graphing'
  | 'two_column_proof'
  | 'diagram_reasoning'
  | 'parametric_discussion'
  | 'visual_inquiry'
  | 'competition_problem';

export interface ConceptMapping {
  concept_guid: string;
  target_depth: TrackDepth;
  required_styles: ProblemStyle[];
  calculator_policy: 'none' | 'scientific' | 'graphing';
  textbook_ref?: string;
}

export interface TrackUnit {
  unit_code: string;
  grade_label: string;
  sequence_order: number;
  i18n_title: LocaleText;
  concept_mappings: ConceptMapping[];
}

export interface ExamMilestone {
  milestone_id: string;
  i18n_label: LocaleText;
  typical_month: number;
  cumulative: boolean;
}

export interface TextbookTrackProjection {
  $schema?: string;
  track_id: string;
  version: string;
  region: Region;
  subject: 'math';
  publisher: string;
  series_name: string;
  edition_year: number;
  default_locale: Locale;
  supported_locales: Locale[];
  grade_band: string[];
  pacing_tier: 'standard' | 'accelerated' | 'honors_integrated' | 'competition';
  i18n_name: LocaleText;
  exam_milestones: ExamMilestone[];
  units: TrackUnit[];
}

export interface McqOption {
  key: 'A' | 'B' | 'C' | 'D';
  content: string;
  is_correct: boolean;
  misconception_id: string | null;
  targeted_feedback: BilingualBrief;
}

export interface DiagnosticItem {
  item_id: string;
  concept_guid: string;
  difficulty_irt: number;
  estimated_seconds: number;
  item_type: 'mcq_diagnostic' | 'symbolic_input' | 'two_column_proof_fill';
  i18n_stem: LocaleText;
  options?: McqOption[];
  symbolic_answer_latex?: string;
  variant_generator_hint?: string;
}

export interface DiagnosticItemBankFile {
  $schema?: string;
  bank_id: string;
  version: string;
  items: DiagnosticItem[];
}
