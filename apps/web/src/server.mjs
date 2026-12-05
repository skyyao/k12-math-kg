import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildDiagnosticSummary,
  buildParentWeeklyDigest,
  createDiagnosticSession,
  deriveFsrsRating,
  generateDailyPlan,
  getNextDiagnosticProbe,
  loadKnowledgeGraph,
  MS_PER_DAY,
  projectLearnerState,
  submitDiagnosticAnswer,
  updateBktMastery,
  updateFsrsState,
} from '../../../packages/learning-engine/src/index.mjs';
import { openDatabase, verifyPassword } from './db.mjs';
import { generateSocraticReply, isGeminiConfigured } from './tutor.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const SESSION_COOKIE = 'k12_kai_session';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function parseCookies(header = '') {
  const map = {};
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = decodeURIComponent(part.slice(idx + 1).trim());
      map[k] = v;
    }
  }
  return map;
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 512 * 1024) {
      throw Object.assign(new Error('Payload too large'), { statusCode: 413 });
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { statusCode: 400 });
  }
}

function serializeOlmForClient(kg, learner, olm) {
  const conceptRows = [];
  const trackGuids = new Set();
  for (const tid of learner.trackIds || []) {
    for (const cm of kg.getTrackConcepts(tid)) {
      trackGuids.add(cm.concept_guid);
    }
  }

  for (const [guid, st] of olm.concepts.entries()) {
    const c = kg.conceptsByGuid.get(guid);
    conceptRows.push({
      guid,
      module_id: c.module_id,
      domain: c.domain,
      subdomain: c.subdomain,
      i18n: c.i18n,
      inTrack: trackGuids.has(guid),
      depth: kg.depthOf.get(guid) ?? 0,
      reach: kg.reachOf.get(guid) ?? 0,
      mastery: st.mastery,
      stabilityDays: st.fsrs.stabilityDays,
      difficulty: st.fsrs.difficulty,
      retrievabilityNow: st.retrievabilityNow,
      dueAtIso: st.fsrs.dueAtMs ? new Date(st.fsrs.dueAtMs).toISOString() : null,
      attempts: st.attempts,
      correctCount: st.correctCount,
      scaffoldedCount: st.scaffoldedCount,
      implicitCreditCount: st.implicitCreditCount,
      status: st.status,
      evidenceCount: st.evidenceEvents.length,
    });
  }

  const vault = Array.from(olm.misconceptionVault.values()).map((v) => {
    const m = kg.misconceptionsById.get(v.misconception_id);
    const c = kg.conceptsByGuid.get(v.concept_guid);
    return {
      ...v,
      first_seen_at_iso: new Date(v.first_seen_at_ms).toISOString(),
      last_triggered_at_iso: new Date(v.last_triggered_at_ms).toISOString(),
      clearance_eligible_at_iso: v.clearance_eligible_at_ms
        ? new Date(v.clearance_eligible_at_ms).toISOString()
        : null,
      cleared_at_iso: v.cleared_at_ms ? new Date(v.cleared_at_ms).toISOString() : null,
      misconception: m || null,
      concept_i18n: c?.i18n || null,
    };
  });

  // Domain mastery breakdown
  const domainAgg = {};
  for (const row of conceptRows) {
    if (trackGuids.size > 0 && !row.inTrack && row.attempts === 0) continue;
    if (!domainAgg[row.domain]) {
      domainAgg[row.domain] = { domain: row.domain, count: 0, mastered: 0, masterySum: 0 };
    }
    domainAgg[row.domain].count += 1;
    domainAgg[row.domain].masterySum += row.mastery;
    if (row.status === 'mastered') domainAgg[row.domain].mastered += 1;
  }
  const domains = Object.values(domainAgg).map((d) => ({
    domain: d.domain,
    count: d.count,
    mastered: d.mastered,
    avgMasteryPct: d.count ? Math.round((d.masterySum / d.count) * 100) : 0,
  }));

  return {
    asOfIso: olm.asOfIso,
    targetRetention: olm.targetRetention,
    totalEvents: olm.totalEvents,
    kpis: olm.kpis,
    calibration: olm.calibration,
    domains,
    misconceptionVault: vault,
    concepts: conceptRows,
  };
}

function seedBisvDemoEvents(db, kg, learnerId, locale = 'en-US') {
  const now = Date.now();
  const isZhHans = locale === 'zh-Hans';
  const isZhHk = locale === 'zh-Hant-HK';
  const noteIneq = isZhHk
    ? '除以負數 -3 時忘記把 > 反轉成 <。'
    : isZhHans
      ? '除以负数 -3 时忘记把 > 反转为 <。'
      : 'Remember to flip > to < when dividing both sides by -3.';
  const noteSquare = isZhHk
    ? '展開 (2x - 5)^2 時漏了中間交叉項 -2ab。'
    : isZhHans
      ? '展开 (2x - 5)^2 时漏掉了中间交叉项 -2ab。'
      : 'Remember not to drop the middle -2ab term when expanding (2x - 5)^2.';
  const demoPlan = [
    // 9 days ago: strong mastery on prerequisite integer_operations
    {
      daysAgo: 9,
      conceptGuid: 'core.math.num.integer_operations',
      correct: true,
      confidence: 'confident',
      scaffoldLevel: 0,
      source: 'diagnostic',
    },
    // 8 days ago: triggered M-MATH-INEQ-01 with HIGH confidence (hypercorrection!)
    {
      daysAgo: 8,
      conceptGuid: 'core.math.alg.linear_inequalities_sign_flip',
      itemId: 'ITEM-MATH-INEQ-001',
      selectedKey: 'B',
      correct: false,
      misconceptionId: 'M-MATH-INEQ-01',
      confidence: 'confident',
      scaffoldLevel: 0,
      source: 'diagnostic',
      selfExplanation: noteIneq,
    },
    // 8 days ago (+15m): repaired same day -> pending 7-day clearance (now ELIGIBLE today!)
    {
      daysAgo: 8,
      offsetMs: 900_000,
      conceptGuid: 'core.math.alg.linear_inequalities_sign_flip',
      itemId: 'ITEM-MATH-INEQ-001',
      selectedKey: 'A',
      correct: true,
      confidence: 'unsure',
      scaffoldLevel: 0,
      source: 'misconception_repair',
    },
    // 5 days ago: mastered distributive_property -> propagates traceable implicit credit to integer_operations!
    {
      daysAgo: 5,
      conceptGuid: 'core.math.alg.distributive_property',
      correct: true,
      confidence: 'confident',
      scaffoldLevel: 0,
      source: 'daily_plan',
    },
    // 3 days ago: Algebra I -> II bridge error on special_products (Freshman's Dream)
    {
      daysAgo: 3,
      conceptGuid: 'core.math.alg.special_products',
      itemId: 'ITEM-MATH-SPROD-001',
      selectedKey: 'A',
      correct: false,
      misconceptionId: 'M-MATH-SPROD-01',
      confidence: 'confident',
      scaffoldLevel: 0,
      source: 'daily_plan',
      selfExplanation: noteSquare,
    },
    // 2 days ago: Algebra II bridge error on log equations extraneous root
    {
      daysAgo: 2,
      conceptGuid: 'core.math.alg.exp_log_equations',
      itemId: 'ITEM-MATH-LOGEQ-001',
      selectedKey: 'B',
      correct: false,
      misconceptionId: 'M-MATH-EXPLOGEQ-01',
      confidence: 'unsure',
      scaffoldLevel: 1,
      source: 'daily_plan',
    },
    // 1 day ago: passed Pythagorean theorem cleanly
    {
      daysAgo: 1,
      conceptGuid: 'core.math.geo.pythagorean_theorem',
      itemId: 'ITEM-MATH-PYTH-001',
      selectedKey: 'A',
      correct: true,
      confidence: 'confident',
      scaffoldLevel: 0,
      source: 'daily_plan',
    },
  ];

  for (const row of demoPlan) {
    let itemId = row.itemId || null;
    let selectedKey = row.selectedKey || null;
    if (!itemId) {
      const candidates = kg.itemsByConcept.get(row.conceptGuid) || [];
      if (candidates.length) {
        itemId = candidates[0].item_id;
        const opt = candidates[0].options.find((o) => Boolean(o.is_correct) === Boolean(row.correct));
        selectedKey = opt?.key || 'A';
      }
    }
    db.appendLearningEvent({
      learnerId,
      source: row.source,
      conceptGuid: row.conceptGuid,
      itemId,
      selectedKey,
      correct: row.correct,
      misconceptionId: row.misconceptionId || null,
      confidence: row.confidence,
      scaffoldLevel: row.scaffoldLevel,
      latencyMs: 24_000,
      selfExplanation: row.selfExplanation || null,
      timestampMs: now - row.daysAgo * MS_PER_DAY + (row.offsetMs || 0),
    });
  }
}

export function createAppServer({ dbPath, kgDataDir } = {}) {
  const kg = loadKnowledgeGraph(kgDataDir);
  const db = openDatabase(dbPath);

  function getAuthFamily(req) {
    const cookies = parseCookies(req.headers.cookie);
    const bearer = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : null;
    const token = cookies[SESSION_COOKIE] || bearer;
    return db.resolveSession(token);
  }

  function makeSessionCookie(token) {
    return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${14 * 86400}`;
  }

  function clearSessionCookie() {
    return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
  }

  function requireLearnerOwnership(req, res, learnerId) {
    const family = getAuthFamily(req);
    if (!family) {
      sendJson(res, 401, { error: 'Authentication required. Please register or log in.' });
      return null;
    }
    const learner = db.getLearner(learnerId);
    if (!learner || learner.familyId !== family.id) {
      sendJson(res, 404, { error: 'Learner profile not found.' });
      return null;
    }
    return { family, learner };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;
      const method = req.method || 'GET';

      // --- Public API endpoints ---
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          concepts: kg.conceptsByGuid.size,
          misconceptions: kg.misconceptionsById.size,
          tracks: kg.tracks.length,
          diagnosticItems: kg.items.length,
          geminiConfigured: isGeminiConfigured(),
        });
      }

      if (method === 'GET' && pathname === '/api/catalog') {
        const coveredConcepts = Array.from(kg.conceptsByGuid.keys()).filter(
          (g) => (kg.itemsByConcept.get(g) || []).length > 0
        ).length;
        return sendJson(res, 200, {
          stats: {
            modules: kg.modules.length,
            concepts: kg.conceptsByGuid.size,
            misconceptions: kg.misconceptionsById.size,
            tracks: kg.tracks.length,
            diagnosticItems: kg.items.length,
            diagnosticCoveragePct: Math.round((coveredConcepts / kg.conceptsByGuid.size) * 100),
            geminiConfigured: isGeminiConfigured(),
          },
          modules: kg.modules,
          tracks: kg.tracks.map((tr) => ({
            track_id: tr.track_id,
            region: tr.region,
            publisher: tr.publisher,
            i18n_name: tr.i18n_name,
            exam_milestones: tr.exam_milestones || [],
            unitCount: (tr.units || []).length,
            conceptCount: kg.getTrackConcepts(tr.track_id).length,
          })),
          glossary: kg.glossary,
        });
      }

      if (method === 'POST' && pathname === '/api/auth/register') {
        const body = await readJsonBody(req);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        const parentName = String(body.parentName || '').trim() || 'Parent';
        const preferredLocale = body.preferredLocale || 'en-US';
        if (!email.includes('@') || email.length < 5) {
          return sendJson(res, 400, { error: 'Please enter a valid parent/guardian email address.' });
        }
        if (password.length < 6) {
          return sendJson(res, 400, { error: 'Password must be at least 6 characters.' });
        }
        if (db.findFamilyByEmail(email)) {
          return sendJson(res, 409, { error: 'An account with this email already exists. Please log in.' });
        }
        const family = db.createFamily({ email, password, parentName, preferredLocale });
        const { token } = db.createSession(family.id);
        return sendJson(
          res,
          201,
          { family, learners: [] },
          { 'Set-Cookie': makeSessionCookie(token) }
        );
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        const row = db.findFamilyByEmail(email);
        if (!row || !verifyPassword(password, row.password_hash)) {
          return sendJson(res, 401, { error: 'Invalid email or password.' });
        }
        const { token } = db.createSession(row.id);
        const family = db.findFamilyById(row.id);
        const learners = db.listLearnersForFamily(family.id);
        return sendJson(
          res,
          200,
          { family, learners },
          { 'Set-Cookie': makeSessionCookie(token) }
        );
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        const cookies = parseCookies(req.headers.cookie);
        db.deleteSession(cookies[SESSION_COOKIE]);
        return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie() });
      }

      // 1-Click BISV Grade 7 Pilot #0 Demo Sandbox Account
      if (method === 'POST' && pathname === '/api/demo/bisv-pilot') {
        const body = await readJsonBody(req);
        const locale = body.locale || 'en-US';
        const suffix = Math.random().toString(36).slice(2, 8);
        const family = db.createFamily({
          email: `pilot_bisv_${suffix}@demo.k12.kai.sarl`,
          password: `demo_${suffix}_2026`,
          parentName: "Alex's Parent",
          preferredLocale: locale,
        });
        // Set an exam horizon 18 days from now to showcase Exam Warm-Up Mode
        const examDate = new Date(Date.now() + 18 * MS_PER_DAY).toISOString().slice(0, 10);
        const learner = db.createLearner(family.id, {
          nickname: 'Alex (BISV G7)',
          region: 'US',
          locale,
          grade: 'G7',
          subjects: ['MATH'],
          trackIds: ['us-ca-bisv-g7-alg1-to-alg2'],
          scoreBand: '85_92',
          dailyMinutes: 20,
          examLabel: 'BISV Pre-Comp Exam',
          examDate,
        });
        seedBisvDemoEvents(db, kg, learner.id, locale);
        const { token } = db.createSession(family.id);
        return sendJson(
          res,
          201,
          { family, learners: [learner], activeLearnerId: learner.id },
          { 'Set-Cookie': makeSessionCookie(token) }
        );
      }

      if (method === 'GET' && pathname === '/api/me') {
        const family = getAuthFamily(req);
        if (!family) return sendJson(res, 200, { authenticated: false, family: null, learners: [] });
        return sendJson(res, 200, {
          authenticated: true,
          family,
          learners: db.listLearnersForFamily(family.id),
        });
      }

      // --- Learner CRUD ---
      if (method === 'POST' && pathname === '/api/learners') {
        const family = getAuthFamily(req);
        if (!family) return sendJson(res, 401, { error: 'Authentication required.' });
        const body = await readJsonBody(req);
        if (!body.nickname || !String(body.nickname).trim()) {
          return sendJson(res, 400, { error: 'Learner nickname is required.' });
        }
        const learner = db.createLearner(family.id, body);
        return sendJson(res, 201, { learner });
      }

      const learnerMatch = pathname.match(/^\/api\/learners\/([^/]+)(?:\/(.*))?$/);
      if (learnerMatch) {
        const learnerId = decodeURIComponent(learnerMatch[1]);
        const subpath = learnerMatch[2] || '';
        const owned = requireLearnerOwnership(req, res, learnerId);
        if (!owned) return;
        const { learner } = owned;

        if (method === 'PATCH' && subpath === '') {
          const body = await readJsonBody(req);
          const updated = db.updateLearner(learner.id, body);
          return sendJson(res, 200, { learner: updated });
        }

        // Start KST Adaptive Diagnostic Radar
        if (method === 'POST' && subpath === 'diagnostic/start') {
          const body = await readJsonBody(req);
          const maxItems = Math.max(5, Math.min(12, Number(body.maxItems || 8)));
          const session = createDiagnosticSession(kg, {
            trackIds: learner.trackIds,
            scoreBand: learner.scoreBand,
            maxItems,
          });
          const nextProbe = getNextDiagnosticProbe(kg, session);
          const sessionId = db.saveDiagnosticSession(learner.id, session);
          return sendJson(res, 201, { sessionId, session, nextProbe });
        }

        // Submit answer to KST Adaptive Diagnostic Radar
        const diagAnsMatch = subpath.match(/^diagnostic\/([^/]+)\/answer$/);
        if (method === 'POST' && diagAnsMatch) {
          const sessionId = decodeURIComponent(diagAnsMatch[1]);
          const stored = db.getDiagnosticSession(sessionId);
          if (!stored || stored.learnerId !== learner.id) {
            return sendJson(res, 404, { error: 'Diagnostic session not found.' });
          }
          const body = await readJsonBody(req);
          const eventsBefore = db.listLearningEvents(learner.id);
          const olmBefore = projectLearnerState(kg, learner, eventsBefore);

          const out = submitDiagnosticAnswer(kg, stored.state, {
            itemId: body.itemId,
            selectedKey: body.selectedKey,
            confidence: body.confidence || 'unsure',
            latencyMs: Number(body.latencyMs || 25000),
          });
          db.saveDiagnosticSession(learner.id, out.session, sessionId);

          // Persist to immutable learning_events ledger
          const conceptGuid = out.result.concept_guid;
          const prevSt = olmBefore.concepts.get(conceptGuid);
          const bkt = updateBktMastery(prevSt?.mastery, {
            correct: out.result.correct,
            confidence: out.result.confidence,
            scaffoldLevel: 0,
          });
          const rating = deriveFsrsRating({
            correct: out.result.correct,
            confidence: out.result.confidence,
            scaffoldLevel: 0,
            latencyMs: out.result.latency_ms,
          });
          const nextFsrs = updateFsrsState(prevSt?.fsrs, rating, Date.now(), learner.examDate);

          const eventId = db.appendLearningEvent({
            learnerId: learner.id,
            source: 'diagnostic',
            conceptGuid,
            itemId: out.result.item_id,
            selectedKey: out.result.selected_key,
            correct: out.result.correct,
            misconceptionId: out.result.misconception_id,
            confidence: out.result.confidence,
            scaffoldLevel: 0,
            latencyMs: out.result.latency_ms,
            masteryBefore: bkt.masteryBefore,
            masteryAfter: bkt.masteryAfter,
            stabilityBefore: prevSt?.fsrs?.stabilityDays ?? 0,
            stabilityAfter: nextFsrs.stabilityDays,
          });

          return sendJson(res, 200, {
            eventId,
            sessionId,
            result: { ...out.result, bkt, fsrs: nextFsrs },
            nextProbe: out.nextProbe,
            summary: out.summary,
            completed: out.session.completed,
            backtrackTrace: out.session.backtrackTrace,
          });
        }

        if (method === 'GET' && subpath === 'diagnostic/latest') {
          const latest = db.getLatestDiagnosticSession(learner.id);
          if (!latest) return sendJson(res, 200, { session: null });
          const nextProbe = latest.completed ? null : getNextDiagnosticProbe(kg, structuredClone(latest.state));
          const summary = latest.completed ? buildDiagnosticSummary(kg, latest.state) : null;
          return sendJson(res, 200, {
            sessionId: latest.id,
            completed: latest.completed,
            nextProbe,
            summary,
            backtrackTrace: latest.state.backtrackTrace || [],
          });
        }

        // Daily Rohrer-Interleaved Study Plan
        if (method === 'GET' && subpath === 'plan/today') {
          const events = db.listLearningEvents(learner.id);
          const olm = projectLearnerState(kg, learner, events);
          const plan = generateDailyPlan(kg, learner, olm);
          return sendJson(res, 200, { plan, kpis: olm.kpis });
        }

        // Submit Practice Attempt (records immutable event + returns traceable deltas)
        if (method === 'POST' && subpath === 'practice/submit') {
          const body = await readJsonBody(req);
          const item = kg.itemsById.get(body.itemId);
          if (!item) return sendJson(res, 400, { error: `Unknown itemId: ${body.itemId}` });
          const option = (item.options || []).find((o) => o.key === body.selectedKey);
          if (!option) return sendJson(res, 400, { error: `Invalid option key: ${body.selectedKey}` });

          const eventsBefore = db.listLearningEvents(learner.id);
          const olmBefore = projectLearnerState(kg, learner, eventsBefore);
          const prevSt = olmBefore.concepts.get(item.concept_guid);
          const correct = Boolean(option.is_correct);
          const misconceptionId = correct ? null : option.misconception_id;
          const confidence = body.confidence || 'unsure';
          const scaffoldLevel = Math.max(0, Math.min(3, Number(body.scaffoldLevel || 0)));
          const isDelayedVariant = Boolean(body.isDelayedVariant);
          const latencyMs = Number(body.latencyMs || 28_000);

          const bkt = updateBktMastery(prevSt?.mastery, {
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
            expectedSeconds: item.estimated_seconds,
          });
          const nextFsrs = updateFsrsState(prevSt?.fsrs, rating, Date.now(), learner.examDate);

          const eventId = db.appendLearningEvent({
            learnerId: learner.id,
            source: body.source || 'daily_plan',
            conceptGuid: item.concept_guid,
            itemId: item.item_id,
            selectedKey: option.key,
            correct,
            misconceptionId,
            confidence,
            scaffoldLevel,
            latencyMs,
            isDelayedVariant,
            selfExplanation: body.selfExplanation ? String(body.selfExplanation).slice(0, 500) : null,
            masteryBefore: bkt.masteryBefore,
            masteryAfter: bkt.masteryAfter,
            stabilityBefore: prevSt?.fsrs?.stabilityDays ?? 0,
            stabilityAfter: nextFsrs.stabilityDays,
          });

          const eventsAfter = db.listLearningEvents(learner.id);
          const olmAfter = projectLearnerState(kg, learner, eventsAfter);
          const afterConcept = olmAfter.concepts.get(item.concept_guid);
          const lastEv = afterConcept.evidenceEvents[afterConcept.evidenceEvents.length - 1];
          const correctOption = item.options.find((o) => o.is_correct);

          return sendJson(res, 200, {
            eventId,
            correct,
            selectedKey: option.key,
            correctKey: correctOption?.key || null,
            misconceptionId,
            misconception: misconceptionId ? kg.misconceptionsById.get(misconceptionId) : null,
            targetedFeedback: option.targeted_feedback,
            correctFeedback: correctOption?.targeted_feedback || null,
            bkt,
            fsrs: nextFsrs,
            implicitCredits: lastEv?.implicitCredits || [],
            kpis: olmAfter.kpis,
            vaultRecord: misconceptionId
              ? olmAfter.misconceptionVault.get(misconceptionId) || null
              : null,
          });
        }

        // Persist optional 10-second micro self-explanation on an existing learning event
        const selfExpMatch = subpath.match(/^events\/([^/]+)\/self-explanation$/);
        if (method === 'PATCH' && selfExpMatch) {
          const eventId = decodeURIComponent(selfExpMatch[1]);
          const body = await readJsonBody(req);
          const ok = db.saveSelfExplanation(learner.id, eventId, body.selfExplanation || '');
          if (!ok) return sendJson(res, 404, { error: 'Learning event not found.' });
          return sendJson(res, 200, { ok: true, eventId });
        }

        // Open Learner Model (full traceable projection)
        if (method === 'GET' && subpath === 'olm') {
          const events = db.listLearningEvents(learner.id);
          const olm = projectLearnerState(kg, learner, events);
          return sendJson(res, 200, serializeOlmForClient(kg, learner, olm));
        }

        // Concept Auditable Evidence Drawer
        const evMatch = subpath.match(/^concepts\/([^/]+)\/evidence$/);
        if (method === 'GET' && evMatch) {
          const guid = decodeURIComponent(evMatch[1]);
          const concept = kg.conceptsByGuid.get(guid);
          if (!concept) return sendJson(res, 404, { error: 'Concept not found.' });
          const events = db.listLearningEvents(learner.id);
          const olm = projectLearnerState(kg, learner, events);
          const st = olm.concepts.get(guid);
          return sendJson(res, 200, {
            concept,
            state: {
              mastery: st.mastery,
              status: st.status,
              retrievabilityNow: st.retrievabilityNow,
              fsrs: st.fsrs,
              attempts: st.attempts,
              correctCount: st.correctCount,
              scaffoldedCount: st.scaffoldedCount,
              implicitCreditCount: st.implicitCreditCount,
            },
            evidenceEvents: st.evidenceEvents,
            implicitCreditLog: st.implicitCreditLog,
            prerequisites: (kg.prereqsOf.get(guid) || []).map((e) => ({
              ...e,
              title: kg.conceptsByGuid.get(e.target_guid)?.i18n || null,
              mastery: olm.concepts.get(e.target_guid)?.mastery ?? null,
              status: olm.concepts.get(e.target_guid)?.status ?? 'unseen',
            })),
            dependents: (kg.dependentsOf.get(guid) || []).map((d) => ({
              ...d,
              title: kg.conceptsByGuid.get(d.guid)?.i18n || null,
              mastery: olm.concepts.get(d.guid)?.mastery ?? null,
              status: olm.concepts.get(d.guid)?.status ?? 'unseen',
            })),
            items: kg.itemsByConcept.get(guid) || [],
          });
        }

        // Parent Weekly Digest
        if (method === 'GET' && subpath === 'parent-digest') {
          const events = db.listLearningEvents(learner.id);
          const digest = buildParentWeeklyDigest(kg, learner, events);
          return sendJson(res, 200, { digest });
        }

        // Gemini / Socratic Grounded Tutor
        if (method === 'POST' && subpath === 'tutor') {
          const body = await readJsonBody(req);
          const conceptGuid = body.conceptGuid;
          if (!conceptGuid || !kg.conceptsByGuid.has(conceptGuid)) {
            return sendJson(res, 400, { error: 'Valid conceptGuid is required.' });
          }
          const scaffoldLevel = Math.max(1, Math.min(3, Number(body.scaffoldLevel || 1)));
          const studentMessage = String(body.message || '').trim().slice(0, 600);
          const history = db.listTutorTurns(learner.id, conceptGuid, 8);

          if (studentMessage) {
            db.appendTutorTurn({
              learnerId: learner.id,
              conceptGuid,
              itemId: body.itemId || null,
              misconceptionId: body.misconceptionId || null,
              role: 'student',
              content: studentMessage,
              provider: 'user',
              scaffoldLevel,
            });
          }

          const out = await generateSocraticReply({
            kg,
            conceptGuid,
            itemId: body.itemId || null,
            misconceptionId: body.misconceptionId || null,
            locale: body.locale || learner.locale,
            grade: learner.grade,
            scaffoldLevel,
            studentMessage,
            history,
          });

          db.appendTutorTurn({
            learnerId: learner.id,
            conceptGuid,
            itemId: body.itemId || null,
            misconceptionId: body.misconceptionId || null,
            role: 'tutor',
            content: out.reply,
            provider: out.provider,
            scaffoldLevel,
          });

          return sendJson(res, 200, out);
        }

        return sendJson(res, 404, { error: 'API route not found.' });
      }

      // --- Static Frontend Serving ---
      if (method === 'GET') {
        const cleanPath = pathname === '/' ? '/index.html' : pathname;
        const resolved = path.resolve(PUBLIC_DIR, `.${cleanPath}`);
        if (!resolved.startsWith(PUBLIC_DIR)) {
          return sendJson(res, 403, { error: 'Forbidden' });
        }
        const target = fs.existsSync(resolved) && fs.statSync(resolved).isFile()
          ? resolved
          : path.join(PUBLIC_DIR, 'index.html');
        const ext = path.extname(target);
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
        });
        fs.createReadStream(target).pipe(res);
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      const code = err.statusCode || 500;
      sendJson(res, code, { error: err.message || 'Internal server error' });
    }
  });

  return {
    server,
    db,
    kg,
    close() {
      return new Promise((resolve) => {
        server.close(() => {
          db.close();
          resolve();
        });
      });
    },
  };
}
