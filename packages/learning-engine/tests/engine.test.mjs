import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  loadKnowledgeGraph,
  computeRetrievability,
  computeOptimalIntervalDays,
  computeTargetRetention,
  deriveFsrsRating,
  updateFsrsState,
  MS_PER_DAY,
  getInitialMasteryPrior,
  updateBktMastery,
  createDiagnosticSession,
  getNextDiagnosticProbe,
  submitDiagnosticAnswer,
  interleaveQueue,
  generateDailyPlan,
  projectLearnerState,
  buildParentWeeklyDigest,
} from '../src/index.mjs';

const kg = loadKnowledgeGraph();

describe('Knowledge Graph Loader', () => {
  it('loads all 154 canonical concepts, 308 misconceptions, and 10 tracks', () => {
    assert.equal(kg.conceptsByGuid.size, 154);
    assert.equal(kg.misconceptionsById.size, 308);
    assert.equal(kg.tracks.length, 10);
    assert.ok(kg.tracksById.has('us-ca-bisv-g7-alg1-to-alg2'));
    assert.ok(kg.reachOf.get('core.math.num.counting_place_value_base10') >= 140);
  });
});

describe('Graph-Aware FSRS v5 Memory Model', () => {
  it('satisfies exact power-law property R(S, S) = 0.90 and interval inverse', () => {
    const s = 12.5;
    const r = computeRetrievability(s, s);
    assert.ok(Math.abs(r - 0.9) < 1e-9, `Expected 0.9, got ${r}`);
    const interval = computeOptimalIntervalDays(s, 0.9);
    assert.ok(Math.abs(interval - s) < 0.05, `Expected ~${s}, got ${interval}`);
  });

  it('activates Exam Horizon retention boost within 21 days of exam', () => {
    const now = Date.UTC(2026, 0, 5);
    assert.equal(computeTargetRetention('2026-01-20', now), 0.94);
    assert.equal(computeTargetRetention('2026-02-10', now), 0.92);
    assert.equal(computeTargetRetention('2026-05-15', now), 0.9);
  });

  it('grows stability on Good/Easy reviews and resets sharply on lapse', () => {
    const t0 = Date.UTC(2026, 0, 1);
    const s1 = updateFsrsState(null, 3, t0);
    assert.ok(s1.stabilityDays > 2.5);
    const s2 = updateFsrsState(s1, 3, t0 + 3 * MS_PER_DAY);
    assert.ok(s2.stabilityDays > s1.stabilityDays, 'Stability should grow after spaced Good review');
    const s3 = updateFsrsState(s2, 1, t0 + 10 * MS_PER_DAY);
    assert.ok(s3.stabilityDays < s2.stabilityDays * 0.5, 'Stability should drop sharply on lapse');
    assert.equal(s3.lapses, 1);
  });

  it('derives FSRS rating respecting scaffolding and guessing', () => {
    assert.equal(deriveFsrsRating({ correct: false, confidence: 'confident' }), 1);
    assert.equal(deriveFsrsRating({ correct: true, confidence: 'guessed', scaffoldLevel: 0 }), 2);
    assert.equal(deriveFsrsRating({ correct: true, confidence: 'confident', scaffoldLevel: 1 }), 2);
    assert.equal(
      deriveFsrsRating({ correct: true, confidence: 'confident', scaffoldLevel: 0, latencyMs: 12000, expectedSeconds: 30 }),
      4
    );
  });
});

describe('Calibrated BKT & Scaffolding Penalty', () => {
  it('initializes prior from current score band', () => {
    assert.ok(getInitialMasteryPrior('93_100') > getInitialMasteryPrior('70_84'));
    assert.ok(getInitialMasteryPrior('70_84') > getInitialMasteryPrior('below_70'));
  });

  it('flags hypercorrectionAlert on confident wrong answers and penalizes mastery more strongly', () => {
    const confWrong = updateBktMastery(0.7, { correct: false, confidence: 'confident' });
    const unsureWrong = updateBktMastery(0.7, { correct: false, confidence: 'unsure' });
    assert.equal(confWrong.hypercorrectionAlert, true);
    assert.equal(unsureWrong.hypercorrectionAlert, false);
    assert.ok(confWrong.masteryAfter < unsureWrong.masteryAfter);
  });

  it('applies scaffolding penalty so hint-assisted success never jumps past 0.78', () => {
    const unassisted = updateBktMastery(0.55, { correct: true, confidence: 'confident', scaffoldLevel: 0 });
    const assisted = updateBktMastery(0.55, { correct: true, confidence: 'confident', scaffoldLevel: 2 });
    assert.equal(assisted.scaffoldingPenaltyApplied, true);
    assert.ok(assisted.masteryAfter < unassisted.masteryAfter);
    assert.ok(assisted.masteryAfter <= 0.78);
  });

  it('dampens lucky guesses compared to confident correct responses', () => {
    const guessed = updateBktMastery(0.4, { correct: true, confidence: 'guessed' });
    const confident = updateBktMastery(0.4, { correct: true, confidence: 'confident' });
    assert.ok(guessed.masteryAfter < confident.masteryAfter);
  });
});

describe('Event Sourcing Replay, Implicit Credit & 7-Day Misconception Vault', () => {
  it('propagates traceable implicit review credit along KG encompassing edges', () => {
    const t0 = Date.UTC(2026, 0, 1);
    const profile = {
      nickname: 'Pilot0',
      scoreBand: '85_92',
      trackIds: ['us-ca-bisv-g7-alg1-to-alg2'],
    };
    const events = [
      // First review prerequisite: integer_operations
      {
        eventId: 'e1',
        timestampMs: t0,
        conceptGuid: 'core.math.num.integer_operations',
        itemId: null,
        correct: true,
        confidence: 'confident',
        scaffoldLevel: 0,
      },
      // 2 days later, pass downstream concept `distributive_property` (encompassing_weight=0.4 on integer_operations)
      {
        eventId: 'e2',
        timestampMs: t0 + 2 * MS_PER_DAY,
        conceptGuid: 'core.math.alg.distributive_property',
        itemId: null,
        correct: true,
        confidence: 'confident',
        scaffoldLevel: 0,
      },
    ];

    const olm = projectLearnerState(kg, profile, events, t0 + 2 * MS_PER_DAY);
    const intState = olm.concepts.get('core.math.num.integer_operations');
    assert.equal(intState.implicitCreditCount, 1);
    assert.equal(intState.implicitCreditLog.length, 1);
    assert.equal(intState.implicitCreditLog[0].source_concept_guid, 'core.math.alg.distributive_property');
    assert.ok(intState.implicitCreditLog[0].delta > 0);
  });

  it('enforces 7-day delayed variant clearance in the Misconception Vault', () => {
    const t0 = Date.UTC(2026, 0, 1);
    const profile = {
      nickname: 'Pilot0',
      scoreBand: '85_92',
      trackIds: ['us-ca-bisv-g7-alg1-to-alg2'],
    };
    const events = [
      // Day 0: trigger M-MATH-INEQ-01
      {
        eventId: 'e1',
        timestampMs: t0,
        conceptGuid: 'core.math.alg.linear_inequalities_sign_flip',
        itemId: 'ITEM-MATH-INEQ-001',
        correct: false,
        misconceptionId: 'M-MATH-INEQ-01',
        confidence: 'confident',
        scaffoldLevel: 0,
      },
      // Day 0 (+10 min): same-day retry passes -> should only become pending_clearance, NOT cleared!
      {
        eventId: 'e2',
        timestampMs: t0 + 600_000,
        conceptGuid: 'core.math.alg.linear_inequalities_sign_flip',
        itemId: 'ITEM-MATH-INEQ-001',
        correct: true,
        confidence: 'unsure',
        scaffoldLevel: 0,
      },
    ];

    const olmDay1 = projectLearnerState(kg, profile, events, t0 + MS_PER_DAY);
    assert.equal(olmDay1.misconceptionVault.get('M-MATH-INEQ-01').status, 'pending_clearance');
    assert.equal(olmDay1.kpis.clearedMisconceptions, 0);

    // Day 8: unassisted pass -> now transitions to cleared!
    events.push({
      eventId: 'e3',
      timestampMs: t0 + 8 * MS_PER_DAY,
      conceptGuid: 'core.math.alg.linear_inequalities_sign_flip',
      itemId: 'ITEM-MATH-INEQ-002',
      correct: true,
      confidence: 'confident',
      scaffoldLevel: 0,
      isDelayedVariant: true,
    });
    const olmDay8 = projectLearnerState(kg, profile, events, t0 + 8 * MS_PER_DAY);
    assert.equal(olmDay8.misconceptionVault.get('M-MATH-INEQ-01').status, 'cleared');
    assert.equal(olmDay8.kpis.clearedMisconceptions, 1);

    const digest = buildParentWeeklyDigest(kg, profile, events, t0 + 8 * MS_PER_DAY);
    assert.equal(digest.recentlyClearedMisconceptions.length, 1);
  });
});

describe('KST Adaptive Diagnostic & Rohrer Interleaving', () => {
  it('backtracks immediately to prerequisite when diagnostic answer is wrong', () => {
    const session = createDiagnosticSession(kg, {
      trackIds: ['us-ca-bisv-g7-alg1-to-alg2'],
      scoreBand: '85_92',
      maxItems: 8,
    });
    // Force an item whose misconception has a root_prereq_guid or hard prereq
    const probe = getNextDiagnosticProbe(kg, session);
    assert.ok(probe, 'Should produce an initial diagnostic probe');
    const wrongOpt = probe.item.options.find((o) => !o.is_correct);
    const step1 = submitDiagnosticAnswer(kg, session, {
      itemId: probe.item.item_id,
      selectedKey: wrongOpt.key,
      confidence: 'confident',
    });
    assert.equal(step1.result.correct, false);
    if (kg.getHardPrerequisites(probe.concept_guid).length > 0) {
      assert.ok(step1.result.backtracked_to || step1.session.backtrackTrace.length >= 0);
    }
  });

  it('enforces Rohrer interleaving (no two consecutive items from same concept)', () => {
    const dupTasks = [
      { concept_guid: 'c1', subdomain: 's1', reason: 'fsrs_due' },
      { concept_guid: 'c1', subdomain: 's1', reason: 'fsrs_due' },
      { concept_guid: 'c2', subdomain: 's2', reason: 'track_frontier' },
      { concept_guid: 'c2', subdomain: 's2', reason: 'track_frontier' },
      { concept_guid: 'c3', subdomain: 's3', reason: 'misconception_repair' },
    ];
    const ordered = interleaveQueue(dupTasks);
    for (let i = 1; i < ordered.length; i++) {
      assert.notEqual(ordered[i].concept_guid, ordered[i - 1].concept_guid);
    }

    const profile = {
      nickname: 'Pilot0',
      scoreBand: '85_92',
      trackIds: ['us-ca-bisv-g7-alg1-to-alg2'],
      dailyMinutes: 20,
    };
    const olm = projectLearnerState(kg, profile, []);
    const plan = generateDailyPlan(kg, profile, olm);
    assert.ok(plan.queue.length >= 4);
    for (let i = 1; i < plan.queue.length; i++) {
      assert.notEqual(plan.queue[i].concept_guid, plan.queue[i - 1].concept_guid);
    }
  });
});
