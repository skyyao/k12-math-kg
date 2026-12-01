/**
 * Knowledge Space Theory (KST) Adaptive Prerequisite-Backtrack Diagnostic Engine.
 *
 * Designs a ~12-minute (8–12 question) Day-0 Baseline Radar tailored to the learner's
 * selected textbook track(s) and current score band:
 *  - Starts by sampling high-leverage anchor concepts across the track's units.
 *  - On WRONG answer: immediately injects the concept's unprobed `root_prereq_guid`
 *    (from the triggered misconception) or `hard` prerequisite to the FRONT of the queue,
 *    tracing downstream errors back to their exact root gap!
 *  - On CONFIDENT RIGHT answer: marks strictly encompassed hard ancestors as
 *    `inferred_ready` and prunes redundant easy anchors so strong students skip basics fast.
 */

function pickItemForConcept(kg, conceptGuid, usedItemIds) {
  const candidates = kg.itemsByConcept.get(conceptGuid) || [];
  if (!candidates.length) return null;
  const fresh = candidates.find((it) => !usedItemIds.has(it.item_id));
  return fresh || candidates[0];
}

/**
 * Create a new adaptive diagnostic session for a learner's track(s).
 */
export function createDiagnosticSession(
  kg,
  { trackIds = [], scoreBand = 'unknown', maxItems = 10 }
) {
  const orderedTrackConcepts = [];
  const seen = new Set();

  for (const tid of trackIds) {
    for (const entry of kg.getTrackConcepts(tid)) {
      if (!seen.has(entry.concept_guid) && (kg.itemsByConcept.get(entry.concept_guid) || []).length) {
        seen.add(entry.concept_guid);
        orderedTrackConcepts.push(entry);
      }
    }
  }

  // Fallback if no track selected: sample across high-leverage concepts with probes
  if (!orderedTrackConcepts.length) {
    for (const [guid, items] of kg.itemsByConcept.entries()) {
      if (items.length) {
        orderedTrackConcepts.push({ concept_guid: guid, unit_id: 'ALL', sequence_order: 1 });
      }
    }
  }

  // Select evenly spaced anchor concepts across the track, weighted by score band
  // (stronger score bands start probing slightly deeper in the track first!)
  const n = orderedTrackConcepts.length;
  const anchorCount = Math.min(maxItems, Math.max(6, Math.min(10, n)));
  const startRatio =
    scoreBand === '93_100'
      ? 0.35
      : scoreBand === '85_92'
        ? 0.25
        : scoreBand === '70_84'
          ? 0.12
          : 0.0;
  const startIdx = Math.min(Math.max(0, Math.floor(n * startRatio)), Math.max(0, n - anchorCount));
  const span = Math.max(1, n - startIdx);

  const anchors = [];
  const chosenSet = new Set();
  for (let i = 0; i < anchorCount; i++) {
    const idx = Math.min(n - 1, startIdx + Math.floor((i * span) / anchorCount));
    const guid = orderedTrackConcepts[idx].concept_guid;
    if (!chosenSet.has(guid)) {
      chosenSet.add(guid);
      anchors.push(guid);
    }
  }

  // Sort anchors middle-out so KST binary-search pruning has maximum information gain
  const middleOut = [];
  const temp = [...anchors];
  while (temp.length) {
    const mid = Math.floor(temp.length / 2);
    middleOut.push(temp.splice(mid, 1)[0]);
  }

  return {
    trackIds,
    scoreBand,
    maxItems,
    queue: middleOut, // array of concept_guids to probe next
    probedConcepts: [],
    usedItemIds: [],
    inferredReady: [],
    backtrackTrace: [], // auditable explanation of every prerequisite backtrack triggered
    answers: [],
    completed: false,
  };
}

/**
 * Return the next diagnostic item (or null if session complete).
 */
export function getNextDiagnosticProbe(kg, session) {
  if (session.completed || session.answers.length >= session.maxItems) {
    return null;
  }
  const probedSet = new Set(session.probedConcepts);
  const inferredSet = new Set(session.inferredReady);
  const usedItems = new Set(session.usedItemIds);

  while (session.queue.length) {
    const nextGuid = session.queue[0];
    if (probedSet.has(nextGuid) || inferredSet.has(nextGuid)) {
      session.queue.shift();
      continue;
    }
    const item = pickItemForConcept(kg, nextGuid, usedItems);
    if (!item) {
      session.queue.shift();
      continue;
    }
    const concept = kg.conceptsByGuid.get(nextGuid);
    const isBacktrack = session.backtrackTrace.some((b) => b.backtracked_to === nextGuid);
    return {
      step: session.answers.length + 1,
      maxSteps: session.maxItems,
      concept_guid: nextGuid,
      concept,
      item,
      isBacktrack,
      backtrackReason: isBacktrack
        ? session.backtrackTrace.find((b) => b.backtracked_to === nextGuid)?.reason
        : null,
    };
  }
  return null;
}

/**
 * Process a learner's diagnostic answer and adapt the KST queue.
 * Mutates a cloned copy and returns `{ session, result, nextProbe, summary }`.
 */
export function submitDiagnosticAnswer(
  kg,
  sessionInput,
  { itemId, selectedKey, confidence = 'unsure', latencyMs = 25000 }
) {
  const session = structuredClone(sessionInput);
  const item = kg.itemsById.get(itemId);
  if (!item) {
    throw new Error(`Unknown diagnostic item_id: ${itemId}`);
  }
  const option = (item.options || []).find((o) => o.key === selectedKey);
  if (!option) {
    throw new Error(`Invalid option key '${selectedKey}' for item ${itemId}`);
  }

  const conceptGuid = item.concept_guid;
  const correct = Boolean(option.is_correct);
  const misconceptionId = correct ? null : option.misconception_id;

  // Pop current concept if at head of queue
  session.queue = session.queue.filter((g) => g !== conceptGuid);
  if (!session.probedConcepts.includes(conceptGuid)) {
    session.probedConcepts.push(conceptGuid);
  }
  if (!session.usedItemIds.includes(itemId)) {
    session.usedItemIds.push(itemId);
  }

  let backtrackedTo = null;
  let prunedAncestors = [];

  if (!correct) {
    // KST Prerequisite Backtracking!
    // Priority 1: explicit root_prereq_guid attached to the exact triggered misconception
    const misc = misconceptionId ? kg.misconceptionsById.get(misconceptionId) : null;
    const candidates = [];
    if (misc?.root_prereq_guid && kg.conceptsByGuid.has(misc.root_prereq_guid)) {
      candidates.push({
        guid: misc.root_prereq_guid,
        reason: `Misconception ${misconceptionId} traced to root prerequisite ${misc.root_prereq_guid}`,
      });
    }
    // Priority 2: strongest hard prerequisite edge
    const hardPrereqs = [...kg.getHardPrerequisites(conceptGuid)].sort(
      (a, b) => (b.encompassing_weight ?? 0) - (a.encompassing_weight ?? 0)
    );
    for (const edge of hardPrereqs) {
      candidates.push({
        guid: edge.target_guid,
        reason: `Hard prerequisite of ${conceptGuid} (encompassing_weight=${edge.encompassing_weight})`,
      });
    }

    const probedSet = new Set(session.probedConcepts);
    for (const cand of candidates) {
      if (
        !probedSet.has(cand.guid) &&
        (kg.itemsByConcept.get(cand.guid) || []).length > 0
      ) {
        // Remove from inferredReady if previously pruned, and push to FRONT of queue
        session.inferredReady = session.inferredReady.filter((g) => g !== cand.guid);
        session.queue = [cand.guid, ...session.queue.filter((g) => g !== cand.guid)];
        backtrackedTo = cand.guid;
        session.backtrackTrace.push({
          from_concept: conceptGuid,
          backtracked_to: cand.guid,
          misconception_id: misconceptionId,
          reason: cand.reason,
        });
        break;
      }
    }
  } else if (confidence === 'confident') {
    // KST Surmise Pruning: confident mastery of C softly infers strongly encompassed hard prereqs
    const hardEdges = kg.getHardPrerequisites(conceptGuid).filter(
      (e) => (e.encompassing_weight ?? 0) >= 0.35
    );
    const probedSet = new Set(session.probedConcepts);
    for (const e of hardEdges) {
      if (!probedSet.has(e.target_guid) && !session.inferredReady.includes(e.target_guid)) {
        session.inferredReady.push(e.target_guid);
        prunedAncestors.push(e.target_guid);
      }
    }
    session.queue = session.queue.filter((g) => !prunedAncestors.includes(g));
  }

  const answerRecord = {
    step: session.answers.length + 1,
    item_id: itemId,
    concept_guid: conceptGuid,
    selected_key: selectedKey,
    correct,
    misconception_id: misconceptionId,
    confidence,
    latency_ms: latencyMs,
    backtracked_to: backtrackedTo,
    pruned_ancestors: prunedAncestors,
    targeted_feedback: option.targeted_feedback,
  };
  session.answers.push(answerRecord);

  const nextProbe = getNextDiagnosticProbe(kg, session);
  if (!nextProbe) {
    session.completed = true;
  }

  const summary = session.completed ? buildDiagnosticSummary(kg, session) : null;
  return { session, result: answerRecord, nextProbe, summary };
}

export function buildDiagnosticSummary(kg, session) {
  const total = session.answers.length;
  const correctCount = session.answers.filter((a) => a.correct).length;
  const masteredConcepts = session.answers.filter((a) => a.correct).map((a) => a.concept_guid);
  const gapConcepts = session.answers.filter((a) => !a.correct).map((a) => a.concept_guid);
  const detectedMisconceptions = session.answers
    .filter((a) => a.misconception_id)
    .map((a) => ({
      misconception_id: a.misconception_id,
      concept_guid: a.concept_guid,
      details: kg.misconceptionsById.get(a.misconception_id) || null,
    }));

  // Identify deepest root gaps (gap concepts whose prerequisites were NOT also gaps)
  const gapSet = new Set(gapConcepts);
  const rootGaps = gapConcepts.filter((guid) => {
    const hardPrereqs = kg.getHardPrerequisites(guid).map((e) => e.target_guid);
    return !hardPrereqs.some((p) => gapSet.has(p));
  });

  return {
    totalQuestions: total,
    correctCount,
    accuracyPct: total > 0 ? Math.round((correctCount / total) * 100) : 0,
    masteredConcepts,
    inferredReadyConcepts: session.inferredReady,
    gapConcepts,
    rootGaps,
    detectedMisconceptions,
    backtrackTrace: session.backtrackTrace,
  };
}
