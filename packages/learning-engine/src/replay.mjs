/**
 * Deterministic Event Sourcing Projection & Auditable Open Learner Model (OLM).
 *
 * Replays an immutable stream of `learning_events` in chronological order to derive:
 *  - Every concept's current mastery P(L), FSRS memory stability S, difficulty D,
 *    live retrievability R(t), implicit review credits, and complete `evidenceEvents[]`.
 *  - Confidence Calibration 2x2 matrix + calibration accuracy score.
 *  - Misconception Vault state (`active` / `pending_clearance` / `cleared`).
 *  - Exam Readiness score & Parent Weekly Digest with concrete auditable citations.
 */

import {
  classifyCalibrationBucket,
  getInitialMasteryPrior,
  updateBktMastery,
} from './bkt.mjs';
import {
  computeRetrievability,
  computeTargetRetention,
  deriveFsrsRating,
  MS_PER_DAY,
  propagateImplicitReviewCredit,
  updateFsrsState,
} from './fsrs.mjs';
import { applyEventToMisconceptionVault } from './planner.mjs';

function classifyConceptStatus(st, nowMs, targetRetention) {
  if (st.attempts === 0 && st.implicitCreditCount === 0) return 'unseen';
  if (st.mastery < 0.48 || (st.lastCorrect === false && st.mastery < 0.62)) return 'gap';
  const elapsedDays = st.fsrs.lastReviewedAtMs
    ? Math.max(0, (nowMs - st.fsrs.lastReviewedAtMs) / MS_PER_DAY)
    : 0;
  const rNow = st.fsrs.reps > 0 ? computeRetrievability(elapsedDays, st.fsrs.stabilityDays) : 0.85;
  if (st.mastery >= 0.8 && rNow >= targetRetention - 0.05) return 'mastered';
  if (st.fsrs.reps > 0 && (st.fsrs.dueAtMs <= nowMs || rNow < targetRetention - 0.05)) {
    return 'needs_review';
  }
  return 'in_progress';
}

/**
 * Deterministically replay all learning events for a learner into a complete OLM state.
 *
 * @param {object} kg Loaded knowledge graph from `loadKnowledgeGraph`
 * @param {object} learnerProfile `{ scoreBand, trackIds, examDate, dailyMinutes, locale }`
 * @param {Array<object>} events Chronological immutable learning events
 * @param {number} [nowMs=Date.now()]
 */
export function projectLearnerState(kg, learnerProfile, events = [], nowMs = Date.now()) {
  const initialPrior = getInitialMasteryPrior(learnerProfile.scoreBand);
  const examDateIso = learnerProfile.examDate || null;
  const targetRetention = computeTargetRetention(examDateIso, nowMs);

  const concepts = new Map();
  for (const guid of kg.conceptsByGuid.keys()) {
    concepts.set(guid, {
      concept_guid: guid,
      mastery: initialPrior,
      fsrs: {
        stabilityDays: 0,
        difficulty: 5.0,
        reps: 0,
        lapses: 0,
        lastReviewedAtMs: null,
        dueAtMs: null,
        intervalDays: 0,
      },
      attempts: 0,
      correctCount: 0,
      scaffoldedCount: 0,
      implicitCreditCount: 0,
      lastCorrect: null,
      lastAttemptAtMs: null,
      status: 'unseen',
      retrievabilityNow: null,
      evidenceEvents: [],
      implicitCreditLog: [],
    });
  }

  const misconceptionVault = new Map();
  const calibration = {
    confident_right: 0,
    confident_wrong: 0,
    unsure_right: 0,
    unsure_wrong: 0,
    hypercorrectionEvents: 0,
  };

  const sortedEvents = [...events].sort((a, b) => {
    const ta = a.timestampMs ?? Date.parse(a.created_at || 0);
    const tb = b.timestampMs ?? Date.parse(b.created_at || 0);
    return ta - tb || String(a.eventId || a.id || '').localeCompare(String(b.eventId || b.id || ''));
  });

  const recentItemIds = [];

  for (const raw of sortedEvents) {
    const conceptGuid = raw.conceptGuid ?? raw.concept_guid;
    const st = concepts.get(conceptGuid);
    if (!st) continue;

    const ts = raw.timestampMs ?? Date.parse(raw.created_at || nowMs);
    const itemId = raw.itemId ?? raw.item_id ?? null;
    const item = itemId ? kg.itemsById.get(itemId) : null;
    const correct = Boolean(raw.correct);
    const confidence = raw.confidence || 'unsure';
    const scaffoldLevel = Number(raw.scaffoldLevel ?? raw.scaffold_level ?? 0);
    const latencyMs = raw.latencyMs ?? raw.latency_ms ?? null;
    const misconceptionId = raw.misconceptionId ?? raw.misconception_id ?? null;
    const isDelayedVariant = Boolean(raw.isDelayedVariant ?? raw.is_delayed_variant ?? false);
    const eventId = raw.eventId ?? raw.id ?? `evt_${ts}`;

    const bktResult = updateBktMastery(st.mastery, {
      correct,
      confidence,
      scaffoldLevel,
      isDelayedVariant,
    });
    const rating = deriveFsrsRating({
      correct,
      confidence,
      scaffoldLevel,
      latencyMs,
      expectedSeconds: item?.estimated_seconds ?? 35,
    });
    const nextFsrs = updateFsrsState(st.fsrs, rating, ts, examDateIso);

    const stabilityBefore = st.fsrs.stabilityDays;
    st.mastery = bktResult.masteryAfter;
    st.fsrs = nextFsrs;
    st.attempts += 1;
    if (correct) st.correctCount += 1;
    if (scaffoldLevel > 0) st.scaffoldedCount += 1;
    st.lastCorrect = correct;
    st.lastAttemptAtMs = ts;

    // Implicit review credit propagation along KG encompassing edges
    const implicitCredits = propagateImplicitReviewCredit(
      kg,
      concepts,
      conceptGuid,
      rating,
      ts,
      examDateIso
    );
    for (const ic of implicitCredits) {
      const targetSt = concepts.get(ic.target_concept_guid);
      if (targetSt) {
        targetSt.implicitCreditLog.push({
          eventId,
          timestampMs: ts,
          ...ic,
        });
      }
    }

    // Misconception Vault update
    applyEventToMisconceptionVault(
      misconceptionVault,
      {
        eventId,
        timestampMs: ts,
        conceptGuid,
        itemId,
        correct,
        misconceptionId,
        scaffoldLevel,
        isDelayedVariant,
      },
      examDateIso
    );

    // Calibration tracking
    const bucket = classifyCalibrationBucket(correct, confidence);
    calibration[bucket] += 1;
    if (bktResult.hypercorrectionAlert) calibration.hypercorrectionEvents += 1;

    // Auditable evidence trail per concept
    st.evidenceEvents.push({
      eventId,
      timestampIso: new Date(ts).toISOString(),
      itemId,
      correct,
      confidence,
      scaffoldLevel,
      misconceptionId,
      isDelayedVariant,
      fsrsRating: rating,
      masteryBefore: bktResult.masteryBefore,
      masteryAfter: bktResult.masteryAfter,
      stabilityBefore,
      stabilityAfter: nextFsrs.stabilityDays,
      implicitCredits,
      selfExplanation: raw.selfExplanation ?? raw.self_explanation ?? null,
    });

    if (itemId) recentItemIds.push(itemId);
  }

  // Finalize live retrievability & statuses at `nowMs`
  let dueCount = 0;
  let masteredCount = 0;
  let gapCount = 0;
  let practicedCount = 0;

  for (const st of concepts.values()) {
    if (st.fsrs.reps > 0 && st.fsrs.lastReviewedAtMs != null) {
      const elapsedDays = Math.max(0, (nowMs - st.fsrs.lastReviewedAtMs) / MS_PER_DAY);
      st.retrievabilityNow = Number(
        computeRetrievability(elapsedDays, st.fsrs.stabilityDays).toFixed(4)
      );
    }
    st.status = classifyConceptStatus(st, nowMs, targetRetention);
    if (st.attempts > 0) practicedCount += 1;
    if (st.status === 'mastered') masteredCount += 1;
    if (st.status === 'gap') gapCount += 1;
    if (st.status === 'needs_review') dueCount += 1;
  }

  // Track-scoped metrics
  const trackConceptGuids = [];
  const trackSeen = new Set();
  for (const tid of learnerProfile.trackIds || []) {
    for (const cm of kg.getTrackConcepts(tid)) {
      if (!trackSeen.has(cm.concept_guid)) {
        trackSeen.add(cm.concept_guid);
        trackConceptGuids.push(cm.concept_guid);
      }
    }
  }
  const scopeGuids = trackConceptGuids.length ? trackConceptGuids : Array.from(concepts.keys());
  const scopeMasteries = scopeGuids.map((g) => concepts.get(g)?.mastery ?? initialPrior);
  const avgTrackMastery = scopeMasteries.length
    ? scopeMasteries.reduce((a, b) => a + b, 0) / scopeMasteries.length
    : 0;
  const trackMasteredCount = scopeGuids.filter((g) => concepts.get(g)?.status === 'mastered').length;

  const totalCalib =
    calibration.confident_right +
    calibration.confident_wrong +
    calibration.unsure_right +
    calibration.unsure_wrong;
  const calibrationAccuracy =
    totalCalib > 0
      ? Number(((calibration.confident_right + calibration.unsure_wrong) / totalCalib).toFixed(3))
      : null;

  const vaultList = Array.from(misconceptionVault.values());
  const activeMisconceptions = vaultList.filter((v) => v.status === 'active').length;
  const pendingClearanceMisconceptions = vaultList.filter(
    (v) => v.status === 'pending_clearance'
  ).length;
  const clearedMisconceptions = vaultList.filter((v) => v.status === 'cleared').length;

  // Exam readiness combines track mastery, low active misconceptions, and high retrievability
  const activePenalty = Math.min(0.25, activeMisconceptions * 0.04);
  const examReadinessScore = Math.max(
    0,
    Math.min(100, Math.round((avgTrackMastery - activePenalty) * 100))
  );

  return {
    asOfIso: new Date(nowMs).toISOString(),
    targetRetention,
    totalEvents: sortedEvents.length,
    recentItemIds: recentItemIds.slice(-15),
    concepts,
    misconceptionVault,
    calibration,
    kpis: {
      practicedCount,
      masteredCount,
      gapCount,
      dueCount,
      trackTotalConcepts: scopeGuids.length,
      trackMasteredCount,
      trackCompletionPct: scopeGuids.length
        ? Math.round((trackMasteredCount / scopeGuids.length) * 100)
        : 0,
      avgTrackMasteryPct: Math.round(avgTrackMastery * 100),
      activeMisconceptions,
      pendingClearanceMisconceptions,
      clearedMisconceptions,
      calibrationAccuracyPct:
        calibrationAccuracy != null ? Math.round(calibrationAccuracy * 100) : null,
      examReadinessScore,
    },
  };
}

/**
 * Generate an auditable, non-jargon Parent Weekly Digest covering the past 7 days.
 */
export function buildParentWeeklyDigest(kg, learnerProfile, events = [], nowMs = Date.now()) {
  const olm = projectLearnerState(kg, learnerProfile, events, nowMs);
  const weekAgoMs = nowMs - 7 * MS_PER_DAY;
  const weekEvents = events.filter((e) => {
    const ts = e.timestampMs ?? Date.parse(e.created_at || 0);
    return ts >= weekAgoMs && ts <= nowMs;
  });

  const activeDays = new Set(
    weekEvents.map((e) => new Date(e.timestampMs ?? Date.parse(e.created_at || 0)).toISOString().slice(0, 10))
  );
  const weekCorrect = weekEvents.filter((e) => e.correct).length;
  const totalMinutes = Math.max(
    weekEvents.length > 0 ? 1 : 0,
    Math.round(weekEvents.reduce((acc, e) => acc + (Number(e.latencyMs ?? e.latency_ms ?? 35000)), 0) / 60000)
  );

  const topActiveMisconceptions = Array.from(olm.misconceptionVault.values())
    .filter((v) => v.status !== 'cleared')
    .sort((a, b) => b.trigger_count - a.trigger_count)
    .slice(0, 3)
    .map((v) => {
      const m = kg.misconceptionsById.get(v.misconception_id);
      const c = kg.conceptsByGuid.get(v.concept_guid);
      return {
        misconception_id: v.misconception_id,
        status: v.status,
        trigger_count: v.trigger_count,
        concept_guid: v.concept_guid,
        concept_title: c?.i18n || null,
        label: m?.i18n_label || null,
        wrong_example: m?.wrong_example || null,
        right_example: m?.right_example || null,
        socratic_probe: m?.socratic_probe || null,
        evidence_event_ids: v.evidence_event_ids,
      };
    });

  const recentlyCleared = Array.from(olm.misconceptionVault.values())
    .filter((v) => v.status === 'cleared' && (v.cleared_at_ms ?? 0) >= weekAgoMs)
    .map((v) => ({
      misconception_id: v.misconception_id,
      concept_guid: v.concept_guid,
      cleared_at_iso: new Date(v.cleared_at_ms).toISOString(),
      label: kg.misconceptionsById.get(v.misconception_id)?.i18n_label || null,
    }));

  return {
    periodStartIso: new Date(weekAgoMs).toISOString(),
    periodEndIso: new Date(nowMs).toISOString(),
    learnerNickname: learnerProfile.nickname,
    trackIds: learnerProfile.trackIds || [],
    weeklyStats: {
      activeDays: activeDays.size,
      totalAttempts: weekEvents.length,
      accuracyPct: weekEvents.length ? Math.round((weekCorrect / weekEvents.length) * 100) : null,
      estimatedMinutes: totalMinutes,
      hypercorrectionMoments: olm.calibration.hypercorrectionEvents,
    },
    kpis: olm.kpis,
    topActiveMisconceptions,
    recentlyClearedMisconceptions: recentlyCleared,
  };
}
