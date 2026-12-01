/**
 * Rohrer Interleaved Daily Review Planner + Misconception Vault (7-Day Delayed Variant Clearance).
 *
 * Evidence-backed design:
 *  1. Misconception Vault: errors are NOT "cleared" by immediate same-day retry.
 *     A misconception moves: `active` -> `pending_clearance` (locked for 7 days, or 3 days
 *     during an exam sprint) -> `cleared` ONLY after an unassisted correct answer on a
 *     delayed check (preferring a distinct isomorphic item variant when available).
 *  2. Daily Study Queue (~25% Misconception Repair/Clearance + ~50% FSRS Due + ~25% Track Frontier):
 *     Enforces Rohrer Interleaving so no two consecutive problems come from the same concept
 *     (and avoids repeating subdomains back-to-back whenever alternatives exist).
 */

import { computeRetrievability, computeTargetRetention, MS_PER_DAY } from './fsrs.mjs';

export const CLEARANCE_DELAY_DAYS = 7;
export const SPRINT_CLEARANCE_DELAY_DAYS = 3;

/**
 * Update the Misconception Vault map for a single learning event.
 * Mutates `vaultMap` (`misconception_id -> record`).
 */
export function applyEventToMisconceptionVault(vaultMap, event, examDateIso = null) {
  const ts = event.timestampMs;
  const delayDays = isExamSprint(examDateIso, ts)
    ? SPRINT_CLEARANCE_DELAY_DAYS
    : CLEARANCE_DELAY_DAYS;

  if (!event.correct && event.misconceptionId) {
    const existing = vaultMap.get(event.misconceptionId);
    if (!existing) {
      vaultMap.set(event.misconceptionId, {
        misconception_id: event.misconceptionId,
        concept_guid: event.conceptGuid,
        status: 'active',
        first_seen_at_ms: ts,
        last_triggered_at_ms: ts,
        trigger_count: 1,
        relapse_count: 0,
        source_item_id: event.itemId,
        clearance_eligible_at_ms: null,
        cleared_at_ms: null,
        clearance_item_id: null,
        evidence_event_ids: [event.eventId],
      });
    } else {
      const wasClearedOrPending =
        existing.status === 'cleared' || existing.status === 'pending_clearance';
      existing.status = 'active';
      existing.last_triggered_at_ms = ts;
      existing.trigger_count += 1;
      if (wasClearedOrPending) existing.relapse_count += 1;
      existing.source_item_id = event.itemId;
      existing.clearance_eligible_at_ms = null;
      existing.cleared_at_ms = null;
      existing.evidence_event_ids.push(event.eventId);
    }
    return;
  }

  // On UNASSISTED correct answer for a concept, advance active/pending misconceptions for that concept
  if (event.correct && (event.scaffoldLevel ?? 0) === 0) {
    for (const rec of vaultMap.values()) {
      if (rec.concept_guid !== event.conceptGuid) continue;
      if (rec.status === 'active') {
        const elapsedSinceTriggerDays = (ts - rec.last_triggered_at_ms) / MS_PER_DAY;
        const distinctVariant = event.itemId !== rec.source_item_id;
        if (elapsedSinceTriggerDays >= delayDays && (distinctVariant || event.isDelayedVariant)) {
          rec.status = 'cleared';
          rec.cleared_at_ms = ts;
          rec.clearance_item_id = event.itemId;
          rec.evidence_event_ids.push(event.eventId);
        } else {
          rec.status = 'pending_clearance';
          rec.clearance_eligible_at_ms = Math.round(ts + delayDays * MS_PER_DAY);
          rec.evidence_event_ids.push(event.eventId);
        }
      } else if (rec.status === 'pending_clearance') {
        const eligible = !rec.clearance_eligible_at_ms || ts >= rec.clearance_eligible_at_ms;
        if (eligible || event.isDelayedVariant) {
          rec.status = 'cleared';
          rec.cleared_at_ms = ts;
          rec.clearance_item_id = event.itemId;
          rec.evidence_event_ids.push(event.eventId);
        }
      }
    }
  }
}

export function isExamSprint(examDateIso, nowMs = Date.now()) {
  if (!examDateIso) return false;
  const examMs = Date.parse(examDateIso);
  if (!Number.isFinite(examMs)) return false;
  const days = (examMs - nowMs) / MS_PER_DAY;
  return days > 0 && days <= 21;
}

function selectBestItem(kg, conceptGuid, { avoidItemId = null, recentItemIds = new Set() } = {}) {
  const candidates = kg.itemsByConcept.get(conceptGuid) || [];
  if (!candidates.length) return null;
  if (avoidItemId) {
    const alt = candidates.find((it) => it.item_id !== avoidItemId && !recentItemIds.has(it.item_id));
    if (alt) return alt;
    const altAny = candidates.find((it) => it.item_id !== avoidItemId);
    if (altAny) return altAny;
  }
  const fresh = candidates.find((it) => !recentItemIds.has(it.item_id));
  return fresh || candidates[0];
}

/**
 * Rohrer Interleaving Scheduler:
 * Orders selected tasks so no two consecutive items share the same `concept_guid`
 * (and preferentially avoids back-to-back identical `subdomain`).
 */
export function interleaveQueue(tasks) {
  if (tasks.length <= 2) return [...tasks];
  const remaining = [...tasks];
  const scheduled = [];

  while (remaining.length) {
    const prev = scheduled[scheduled.length - 1];
    const prev2 = scheduled[scheduled.length - 2];

    let bestIdx = 0;
    let bestPenalty = Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i];
      let penalty = i * 0.15; // slight preference to preserve priority order
      if (prev && cand.concept_guid === prev.concept_guid) penalty += 1000;
      if (prev && cand.subdomain && cand.subdomain === prev.subdomain) penalty += 15;
      if (prev2 && cand.subdomain && cand.subdomain === prev2.subdomain) penalty += 5;
      if (prev && cand.reason === prev.reason) penalty += 2; // interleave buckets too
      if (penalty < bestPenalty) {
        bestPenalty = penalty;
        bestIdx = i;
      }
    }
    scheduled.push(remaining.splice(bestIdx, 1)[0]);
  }
  return scheduled;
}

/**
 * Generate a learner's personalized Daily Interleaved Practice Plan.
 */
export function generateDailyPlan(
  kg,
  learnerProfile,
  olmState,
  nowMs = Date.now()
) {
  const dailyMinutes = Math.max(10, Math.min(60, Number(learnerProfile.dailyMinutes || 20)));
  const targetCount = Math.max(6, Math.min(16, Math.round(dailyMinutes / 2.2)));
  const examDateIso = learnerProfile.examDate || null;
  const sprint = isExamSprint(examDateIso, nowMs);
  const targetRetention = computeTargetRetention(examDateIso, nowMs);

  // Track concepts in sequence order
  const trackOrder = [];
  const trackSet = new Set();
  for (const tid of learnerProfile.trackIds || []) {
    for (const cm of kg.getTrackConcepts(tid)) {
      if (!trackSet.has(cm.concept_guid)) {
        trackSet.add(cm.concept_guid);
        trackOrder.push(cm);
      }
    }
  }

  const chosenConcepts = new Set();
  const recentItemIds = new Set(olmState.recentItemIds || []);
  const selected = [];

  function tryPush(conceptGuid, reason, priorityScore, extra = {}) {
    if (selected.length >= targetCount) return false;
    if (chosenConcepts.has(conceptGuid)) return false;
    const item = selectBestItem(kg, conceptGuid, {
      avoidItemId: extra.avoidItemId || null,
      recentItemIds,
    });
    if (!item) return false;
    const concept = kg.conceptsByGuid.get(conceptGuid);
    chosenConcepts.add(conceptGuid);
    selected.push({
      concept_guid: conceptGuid,
      subdomain: concept?.subdomain || '',
      domain: concept?.domain || 'ALG',
      item_id: item.item_id,
      item,
      concept,
      reason,
      priorityScore: Number(priorityScore.toFixed(3)),
      isDelayedVariant: Boolean(extra.isDelayedVariant),
      targetMisconceptionId: extra.misconceptionId || null,
      explanation: extra.explanation || reason,
    });
    return true;
  }

  // Bucket 1 (~25%): Misconception Vault Delayed Clearances & Active Repairs
  const repairQuota = Math.max(2, Math.round(targetCount * 0.25));
  const vaultItems = Array.from(olmState.misconceptionVault.values());

  // 1a. Eligible 7-day delayed clearances first (highest value!)
  const readyClearances = vaultItems
    .filter(
      (v) =>
        v.status === 'pending_clearance' &&
        (!v.clearance_eligible_at_ms || nowMs >= v.clearance_eligible_at_ms)
    )
    .sort((a, b) => (a.clearance_eligible_at_ms ?? 0) - (b.clearance_eligible_at_ms ?? 0));

  for (const v of readyClearances) {
    if (selected.length >= repairQuota) break;
    tryPush(v.concept_guid, 'misconception_clearance', 100, {
      avoidItemId: v.source_item_id,
      isDelayedVariant: true,
      misconceptionId: v.misconception_id,
      explanation: `7-day delayed variant clearance check for ${v.misconception_id}`,
    });
  }

  // 1b. Active misconceptions (prefer deeper root gaps first)
  const activeMiscs = vaultItems
    .filter((v) => v.status === 'active')
    .sort((a, b) => {
      const da = kg.depthOf.get(a.concept_guid) ?? 0;
      const db = kg.depthOf.get(b.concept_guid) ?? 0;
      return da - db || b.trigger_count - a.trigger_count;
    });

  for (const v of activeMiscs) {
    if (selected.length >= repairQuota) break;
    tryPush(v.concept_guid, 'misconception_repair', 90 + v.trigger_count, {
      avoidItemId: v.source_item_id,
      misconceptionId: v.misconception_id,
      explanation: `Active misconception repair for ${v.misconception_id} (triggered ${v.trigger_count}x)`,
    });
  }

  // Bucket 2 (~50%): FSRS Due / Low-Retrievability Interleaved Review
  const fsrsQuota = Math.max(3, Math.round(targetCount * 0.5));
  const dueCandidates = [];
  for (const [guid, st] of olmState.concepts.entries()) {
    if (st.attempts === 0) continue;
    const elapsedDays = st.fsrs.lastReviewedAtMs
      ? Math.max(0, (nowMs - st.fsrs.lastReviewedAtMs) / MS_PER_DAY)
      : 0;
    const rNow = computeRetrievability(elapsedDays, st.fsrs.stabilityDays);
    const isDue = st.fsrs.dueAtMs <= nowMs || rNow < targetRetention || st.mastery < 0.72;
    if (!isDue) continue;
    const inTrackBoost = trackSet.has(guid) ? 1.25 : 0.9;
    const urgency = ((1 - rNow) * 60 + (1 - st.mastery) * 40) * inTrackBoost;
    dueCandidates.push({ guid, rNow, st, urgency });
  }
  dueCandidates.sort((a, b) => b.urgency - a.urgency);

  let fsrsAdded = 0;
  for (const c of dueCandidates) {
    if (fsrsAdded >= fsrsQuota || selected.length >= targetCount) break;
    const reason = sprint ? 'exam_sprint' : 'fsrs_due';
    const ok = tryPush(c.guid, reason, c.urgency, {
      explanation: `FSRS retrievability R=${Math.round(c.rNow * 100)}% (target ${Math.round(targetRetention * 100)}%), mastery=${Math.round(c.st.mastery * 100)}%`,
    });
    if (ok) fsrsAdded++;
  }

  // Bucket 3 (fill remaining ~25%+): School Track Sync / Next Frontier (Zone of Proximal Development)
  const frontierPool = trackOrder.length
    ? trackOrder.map((t) => t.concept_guid)
    : Array.from(kg.conceptsByGuid.keys());

  // Pass A: concepts whose hard prerequisites are not in 'gap' state and mastery < 0.85
  for (const guid of frontierPool) {
    if (selected.length >= targetCount) break;
    const st = olmState.concepts.get(guid);
    if (st && st.mastery >= 0.85 && st.attempts > 0) continue;
    const hardPrereqs = kg.getHardPrerequisites(guid).map((e) => e.target_guid);
    const hasBlockedPrereq = hardPrereqs.some((p) => {
      const pst = olmState.concepts.get(p);
      return pst && pst.status === 'gap';
    });
    if (hasBlockedPrereq) continue;
    tryPush(guid, 'track_frontier', 50, {
      explanation: 'Next ready concept on selected textbook track (ZPD frontier)',
    });
  }

  // Pass B: backfill from track or high-leverage concepts if still under targetCount
  for (const guid of frontierPool) {
    if (selected.length >= targetCount) break;
    tryPush(guid, 'track_review', 30, {
      explanation: 'Interleaved track reinforcement',
    });
  }

  const interleaved = interleaveQueue(selected);
  const bucketCounts = {
    misconception_clearance: 0,
    misconception_repair: 0,
    fsrs_due: 0,
    exam_sprint: 0,
    track_frontier: 0,
    track_review: 0,
  };
  for (const t of interleaved) {
    bucketCounts[t.reason] = (bucketCounts[t.reason] || 0) + 1;
  }

  return {
    generatedAtIso: new Date(nowMs).toISOString(),
    dailyMinutes,
    examSprintActive: sprint,
    targetRetention,
    totalItems: interleaved.length,
    estimatedMinutes: Math.max(5, Math.round(interleaved.reduce((acc, x) => acc + (x.item.estimated_seconds || 35), 0) / 60)),
    bucketCounts,
    queue: interleaved,
  };
}
