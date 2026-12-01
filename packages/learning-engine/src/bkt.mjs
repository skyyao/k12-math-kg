/**
 * Calibrated Bayesian Knowledge Tracing (BKT) with:
 *  1. Score-Band Prior initialization P(L0) from student onboarding profile.
 *  2. Confidence Calibration (guessed / unsure / confident):
 *     - Dampens mastery inflation on lucky guesses.
 *     - Triggers Butterfield & Metcalfe `hypercorrectionAlert` on confident errors.
 *  3. Scaffolding Penalty:
 *     - Assisted success (`scaffoldLevel > 0`) receives discounted mastery gain
 *       and is capped below full mastery so hints never mask fragility.
 */

export const SCORE_BAND_PRIORS = {
  below_70: 0.22,
  '70_84': 0.42,
  '85_92': 0.62,
  '93_100': 0.78,
  unknown: 0.35,
};

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function getInitialMasteryPrior(scoreBand = 'unknown') {
  return SCORE_BAND_PRIORS[scoreBand] ?? SCORE_BAND_PRIORS.unknown;
}

/**
 * Perform a single calibrated BKT update.
 *
 * @param {number} prevMastery P(L_{t-1}) in [0.02, 0.99]
 * @param {object} evidence
 * @param {boolean} evidence.correct
 * @param {'guessed'|'unsure'|'confident'} [evidence.confidence='unsure']
 * @param {number} [evidence.scaffoldLevel=0] 0=none, 1=hint, 2=guided, 3=worked_example
 * @param {boolean} [evidence.isDelayedVariant=false] Bonus signal when passing a delayed variant
 */
export function updateBktMastery(
  prevMastery,
  { correct, confidence = 'unsure', scaffoldLevel = 0, isDelayedVariant = false }
) {
  const prior = clamp(Number.isFinite(prevMastery) ? prevMastery : 0.35, 0.02, 0.99);

  // Base BKT parameters tuned for 4-option Eedi diagnostic items
  let pGuess = 0.22;
  let pSlip = 0.1;
  let pTransit = 0.18;

  if (confidence === 'guessed') {
    pGuess = 0.42; // High guess probability dampens lucky-hit mastery inflation
    pSlip = 0.12;
  } else if (confidence === 'confident') {
    pGuess = 0.12; // Confident correct answer is stronger mastery evidence
    pSlip = 0.05; // Confident WRONG answer is a strong signal of a real misconception
  }

  const hypercorrectionAlert = !correct && confidence === 'confident';

  let posteriorGivenObs;
  if (correct) {
    const num = prior * (1 - pSlip);
    const den = num + (1 - prior) * pGuess;
    posteriorGivenObs = den > 0 ? num / den : prior;
  } else {
    const num = prior * pSlip;
    const den = num + (1 - prior) * (1 - pGuess);
    posteriorGivenObs = den > 0 ? num / den : prior;
  }

  // Apply transition probability P(T) after attempt (smaller learning transition on wrong without review)
  const effectiveTransit = correct
    ? isDelayedVariant
      ? 0.28
      : pTransit
    : 0.06;
  let nextMastery = posteriorGivenObs + (1 - posteriorGivenObs) * effectiveTransit;

  // Apply Scaffolding Penalty: assisted correct answers cannot jump directly to high mastery
  let scaffoldingPenaltyApplied = false;
  if (correct && scaffoldLevel > 0) {
    scaffoldingPenaltyApplied = true;
    const discount = Math.pow(0.55, scaffoldLevel);
    const rawGain = Math.max(0, nextMastery - prior);
    nextMastery = Math.min(0.78, prior + rawGain * discount);
  }

  // Delayed variant clearance bonus when fully unassisted
  if (correct && isDelayedVariant && scaffoldLevel === 0) {
    nextMastery = Math.max(nextMastery, Math.min(0.96, prior + 0.22));
  }

  nextMastery = Number(clamp(nextMastery, 0.03, 0.99).toFixed(4));

  return {
    masteryBefore: Number(prior.toFixed(4)),
    masteryAfter: nextMastery,
    delta: Number((nextMastery - prior).toFixed(4)),
    hypercorrectionAlert,
    scaffoldingPenaltyApplied,
    calibrationBucket: classifyCalibrationBucket(correct, confidence),
  };
}

export function classifyCalibrationBucket(correct, confidence = 'unsure') {
  if (correct && confidence === 'confident') return 'confident_right';
  if (!correct && confidence === 'confident') return 'confident_wrong';
  if (correct) return 'unsure_right';
  return 'unsure_wrong';
}
