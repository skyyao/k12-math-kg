/**
 * Graph-Aware FSRS v5 (Free Spaced Repetition Scheduler) DSR Memory Model.
 *
 * Implements:
 *  - Power-law forgetting curve: R(t, S) = (1 + FACTOR * t / S) ^ DECAY
 *    where DECAY = -0.5 and FACTOR = 19/81 so R(S, S) === 0.90 exactly.
 *  - Difficulty (D in [1, 10]) and Stability (S in days) updates.
 *  - Exam Horizon Mode: boosts target retention from 0.90 up to 0.94 when an
 *    exam milestone (e.g., BISV Jan Pre-Comp / May Comp) is within 21 days.
 *  - Graph-Aware Implicit Review Credit (FIRe-style): successful unassisted
 *    mastery on an advanced concept propagates fractional stability credit to
 *    encompassed prerequisite nodes, returning an auditable credit trail.
 */

export const FSRS_DECAY = -0.5;
export const FSRS_FACTOR = 19 / 81;
export const DEFAULT_RETENTION = 0.9;
export const EXAM_SPRINT_RETENTION = 0.94;
export const MS_PER_DAY = 86_400_000;

// Calibrated FSRS-5 inspired parameters (initial stabilities for ratings 1..4)
const INIT_STABILITY = { 1: 0.4, 2: 1.2, 3: 3.1, 4: 7.5 };
const INIT_DIFFICULTY = { 1: 7.4, 2: 6.1, 3: 4.8, 4: 3.4 };

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

/**
 * Retrievability R(t, S) in [0, 1].
 * @param {number} elapsedDays
 * @param {number} stabilityDays
 */
export function computeRetrievability(elapsedDays, stabilityDays) {
  if (!Number.isFinite(stabilityDays) || stabilityDays <= 0) return 0;
  const t = Math.max(0, elapsedDays);
  return Math.pow(1 + (FSRS_FACTOR * t) / stabilityDays, FSRS_DECAY);
}

/**
 * Next optimal review interval (days) for a desired retention target.
 * Inverse of R(t, S) = targetRetention.
 * @param {number} stabilityDays
 * @param {number} [targetRetention=0.9]
 */
export function computeOptimalIntervalDays(stabilityDays, targetRetention = DEFAULT_RETENTION) {
  if (!Number.isFinite(stabilityDays) || stabilityDays <= 0) return 1;
  const r = clamp(targetRetention, 0.7, 0.98);
  const raw = (stabilityDays / FSRS_FACTOR) * (Math.pow(r, 1 / FSRS_DECAY) - 1);
  return clamp(Number(raw.toFixed(2)), 0.25, 365);
}

/**
 * Determine target retention taking Exam Horizon (e.g. BISV Pre-Comp/Comp) into account.
 * @param {string|null|undefined} examDateIso
 * @param {number} nowMs
 */
export function computeTargetRetention(examDateIso, nowMs = Date.now()) {
  if (!examDateIso) return DEFAULT_RETENTION;
  const examMs = Date.parse(examDateIso);
  if (!Number.isFinite(examMs)) return DEFAULT_RETENTION;
  const daysToExam = (examMs - nowMs) / MS_PER_DAY;
  if (daysToExam > 0 && daysToExam <= 21) {
    return EXAM_SPRINT_RETENTION;
  }
  if (daysToExam > 21 && daysToExam <= 45) {
    return 0.92;
  }
  return DEFAULT_RETENTION;
}

/**
 * Derive FSRS grade (1=Again, 2=Hard, 3=Good, 4=Easy) from observable learning telemetry.
 */
export function deriveFsrsRating({
  correct,
  confidence = 'unsure',
  scaffoldLevel = 0,
  latencyMs = null,
  expectedSeconds = 35,
}) {
  if (!correct) return 1; // Again
  if (scaffoldLevel > 0 || confidence === 'guessed') return 2; // Hard (assisted or lucky guess)
  const fast =
    Number.isFinite(latencyMs) &&
    latencyMs > 0 &&
    latencyMs <= expectedSeconds * 1000 * 0.85;
  if (confidence === 'confident' && fast) return 4; // Easy
  if (confidence === 'unsure') return 3; // Good
  return 3; // Good
}

/**
 * Update a concept's FSRS memory state after a direct review event.
 */
export function updateFsrsState(prevState, rating, reviewedAtMs, examDateIso = null) {
  const targetRetention = computeTargetRetention(examDateIso, reviewedAtMs);
  const prevS = prevState?.stabilityDays ?? 0;
  const prevD = prevState?.difficulty ?? 5.0;
  const prevReps = prevState?.reps ?? 0;
  const prevLapses = prevState?.lapses ?? 0;

  let stabilityDays;
  let difficulty;
  let reps = prevReps + 1;
  let lapses = prevLapses;

  if (prevReps === 0 || prevS <= 0) {
    stabilityDays = INIT_STABILITY[rating] ?? 2.0;
    difficulty = INIT_DIFFICULTY[rating] ?? 5.0;
    if (rating === 1) lapses += 1;
  } else {
    const elapsedDays = Math.max(
      0,
      (reviewedAtMs - (prevState.lastReviewedAtMs ?? reviewedAtMs)) / MS_PER_DAY
    );
    const r = computeRetrievability(elapsedDays, prevS);

    // Difficulty update with gentle mean-reversion toward 5.0
    const deltaD = -(rating - 3) * 0.55;
    difficulty = clamp(0.92 * (prevD + deltaD) + 0.08 * 5.0, 1.0, 10.0);

    if (rating === 1) {
      // Lapse: sharp stability reset preserving partial savings
      lapses += 1;
      stabilityDays = clamp(
        0.35 * Math.pow(difficulty, -0.25) * Math.pow(prevS + 1, 0.35) * Math.exp(0.35 * (1 - r)),
        0.25,
        Math.max(0.5, prevS * 0.45)
      );
    } else {
      // Successful recall: spacing bonus scales with (1 - r) and lower difficulty
      const hardPenalty = rating === 2 ? 0.65 : 1.0;
      const easyBonus = rating === 4 ? 1.35 : 1.0;
      const difficultyFactor = (11 - difficulty) / 5.5; // ~0.18..1.82
      const spacingGain = Math.exp(0.95 * (1 - r)) - 0.15;
      const growthFactor =
        1 + 0.85 * difficultyFactor * Math.pow(prevS, -0.15) * spacingGain * hardPenalty * easyBonus;
      stabilityDays = clamp(prevS * Math.max(1.08, growthFactor), 0.4, 365);
    }
  }

  let intervalDays = computeOptimalIntervalDays(stabilityDays, targetRetention);
  if (rating === 1) {
    intervalDays = Math.min(intervalDays, 0.5); // Re-test within 12h after lapse
  }

  // Cap interval if approaching an exam milestone so key nodes are reviewed pre-exam
  if (examDateIso) {
    const examMs = Date.parse(examDateIso);
    const daysToExam = (examMs - reviewedAtMs) / MS_PER_DAY;
    if (Number.isFinite(daysToExam) && daysToExam > 2 && daysToExam <= 21) {
      intervalDays = Math.min(intervalDays, Math.max(1, Number((daysToExam * 0.45).toFixed(2))));
    }
  }

  return {
    stabilityDays: Number(stabilityDays.toFixed(3)),
    difficulty: Number(difficulty.toFixed(3)),
    reps,
    lapses,
    lastReviewedAtMs: reviewedAtMs,
    dueAtMs: Math.round(reviewedAtMs + intervalDays * MS_PER_DAY),
    intervalDays,
    targetRetention,
  };
}

/**
 * Graph-Aware Implicit Review Credit (FIRe-style):
 * When a student solves an advanced concept correctly without scaffolding (rating >= 3),
 * propagate fractional stability reinforcement to its encompassed prerequisite nodes.
 *
 * Returns a list of traceable implicit credit records applied to `stateMap`.
 */
export function propagateImplicitReviewCredit(
  kg,
  stateMap,
  conceptGuid,
  rating,
  reviewedAtMs,
  examDateIso = null
) {
  if (rating < 3) return [];
  const edges = kg.prereqsOf.get(conceptGuid) || [];
  const applied = [];
  const targetRetention = computeTargetRetention(examDateIso, reviewedAtMs);

  for (const edge of edges) {
    const w = Number(edge.encompassing_weight ?? 0);
    if (w < 0.2) continue;
    const prereqState = stateMap.get(edge.target_guid);
    if (!prereqState || !prereqState.fsrs || prereqState.fsrs.reps === 0) {
      // Only reinforce already-seen prerequisites so unseen nodes are never falsely inflated
      continue;
    }
    const prevFsrs = prereqState.fsrs;
    const elapsedDays = Math.max(
      0,
      (reviewedAtMs - (prevFsrs.lastReviewedAtMs ?? reviewedAtMs)) / MS_PER_DAY
    );
    const currentR = computeRetrievability(elapsedDays, prevFsrs.stabilityDays);
    const boostFraction = clamp(w * (rating === 4 ? 0.35 : 0.25) * (1.15 - currentR * 0.5), 0.04, 0.3);
    const newStability = clamp(
      Number((prevFsrs.stabilityDays * (1 + boostFraction)).toFixed(3)),
      prevFsrs.stabilityDays,
      365
    );
    const intervalDays = computeOptimalIntervalDays(newStability, targetRetention);

    prereqState.fsrs = {
      ...prevFsrs,
      stabilityDays: newStability,
      lastReviewedAtMs: reviewedAtMs,
      dueAtMs: Math.round(reviewedAtMs + intervalDays * MS_PER_DAY),
      intervalDays,
    };
    prereqState.implicitCreditCount = (prereqState.implicitCreditCount || 0) + 1;

    applied.push({
      source_concept_guid: conceptGuid,
      target_concept_guid: edge.target_guid,
      encompassing_weight: w,
      stability_before: prevFsrs.stabilityDays,
      stability_after: newStability,
      delta: Number((newStability - prevFsrs.stabilityDays).toFixed(3)),
    });
  }

  return applied;
}
