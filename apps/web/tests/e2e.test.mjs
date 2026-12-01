import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createAppServer } from '../src/server.mjs';

let app;
let baseUrl;
let cookieHeader = '';

async function httpJson(path, opts = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...(opts.headers || {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) {
    cookieHeader = setCookie.split(';')[0];
  }
  const data = await res.json();
  return { status: res.status, data };
}

describe('k12.kai.sarl Full-Stack E2E API Flow', () => {
  before(async () => {
    app = createAppServer({ dbPath: ':memory:' });
    await new Promise((resolve) => {
      app.server.listen(0, '127.0.0.1', () => {
        const addr = app.server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await app.close();
  });

  it('serves health & catalog with 154 concepts and 10 tracks', async () => {
    const health = await httpJson('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.concepts, 154);
    assert.equal(health.data.tracks, 10);

    const cat = await httpJson('/api/catalog');
    assert.equal(cat.status, 200);
    assert.equal(cat.data.tracks.length, 10);
    assert.equal(cat.data.stats.diagnosticCoveragePct, 100);
    assert.ok(cat.data.stats.diagnosticItems >= 162);
    assert.ok(cat.data.glossary.length >= 25);
  });

  it('enforces mandatory auth, registers family, onboards BISV Grade 7 learner, runs diagnostic, practice, OLM audit & Socratic Tutor', async () => {
    // 1. Unauthenticated /api/me returns authenticated: false
    const meBefore = await httpJson('/api/me');
    assert.equal(meBefore.data.authenticated, false);

    // 2. Register parent family account
    const reg = await httpJson('/api/auth/register', {
      method: 'POST',
      body: {
        email: 'bisv.parent@example.com',
        password: 'supersecretpassword',
        parentName: 'Kai Parent',
        preferredLocale: 'zh-Hans',
      },
    });
    assert.equal(reg.status, 201);
    assert.ok(cookieHeader.includes('k12_kai_session='));

    // 3. Create BISV Grade 7 (Alg I -> Alg II) learner profile
    const created = await httpJson('/api/learners', {
      method: 'POST',
      body: {
        nickname: 'Pilot0-BISV-G7',
        region: 'US',
        locale: 'en-US',
        grade: 'G7',
        subjects: ['MATH'],
        trackIds: ['us-ca-bisv-g7-alg1-to-alg2'],
        scoreBand: '85_92',
        dailyMinutes: 20,
        examLabel: 'BISV Pre-Comp Exam',
        examDate: '2027-01-15',
      },
    });
    assert.equal(created.status, 201);
    const learnerId = created.data.learner.id;

    // 4. Start KST adaptive diagnostic radar and submit 1 wrong + 1 right probe
    const diagStart = await httpJson(`/api/learners/${learnerId}/diagnostic/start`, {
      method: 'POST',
      body: { maxItems: 6 },
    });
    assert.equal(diagStart.status, 201);
    assert.ok(diagStart.data.nextProbe);

    const probe1 = diagStart.data.nextProbe;
    const wrongOpt = probe1.item.options.find((o) => !o.is_correct);
    const diagAns1 = await httpJson(
      `/api/learners/${learnerId}/diagnostic/${diagStart.data.sessionId}/answer`,
      {
        method: 'POST',
        body: {
          itemId: probe1.item.item_id,
          selectedKey: wrongOpt.key,
          confidence: 'confident',
        },
      }
    );
    assert.equal(diagAns1.status, 200);
    assert.equal(diagAns1.data.result.correct, false);
    assert.equal(diagAns1.data.result.bkt.hypercorrectionAlert, true);

    // 5. Fetch Rohrer-interleaved daily plan & submit an answer
    const planRes = await httpJson(`/api/learners/${learnerId}/plan/today`);
    assert.equal(planRes.status, 200);
    assert.ok(planRes.data.plan.queue.length >= 4);

    const firstTask = planRes.data.plan.queue[0];
    const correctOpt = firstTask.item.options.find((o) => o.is_correct);
    const subRes = await httpJson(`/api/learners/${learnerId}/practice/submit`, {
      method: 'POST',
      body: {
        itemId: firstTask.item_id,
        selectedKey: correctOpt.key,
        confidence: 'confident',
        scaffoldLevel: 0,
      },
    });
    assert.equal(subRes.status, 200);
    assert.equal(subRes.data.correct, true);
    assert.ok(subRes.data.bkt.masteryAfter > subRes.data.bkt.masteryBefore);

    // 6. Audit Open Learner Model & single-concept evidence drawer
    const olmRes = await httpJson(`/api/learners/${learnerId}/olm`);
    assert.equal(olmRes.status, 200);
    assert.equal(olmRes.data.totalEvents, 2);
    assert.ok(olmRes.data.misconceptionVault.length >= 1);

    const evRes = await httpJson(
      `/api/learners/${learnerId}/concepts/${encodeURIComponent(probe1.concept_guid)}/evidence`
    );
    assert.equal(evRes.status, 200);
    assert.ok(evRes.data.evidenceEvents.length >= 1);

    // 7. Call Grounded Socratic Tutor (all locales including zh-Hant-HK!)
    const tutorRes = await httpJson(`/api/learners/${learnerId}/tutor`, {
      method: 'POST',
      body: {
        conceptGuid: probe1.concept_guid,
        itemId: probe1.item.item_id,
        misconceptionId: wrongOpt.misconception_id,
        locale: 'zh-Hant-HK',
        scaffoldLevel: 1,
        message: '我唔明白點解錯',
      },
    });
    assert.equal(tutorRes.status, 200);
    assert.ok(tutorRes.data.reply.length > 20);
    assert.equal(tutorRes.data.groundedMisconceptionId, wrongOpt.misconception_id);

    // 8. Fetch Parent Weekly Digest
    const digestRes = await httpJson(`/api/learners/${learnerId}/parent-digest`);
    assert.equal(digestRes.status, 200);
    assert.equal(digestRes.data.digest.weeklyStats.totalAttempts, 2);
  });

  it('supports 1-click BISV Grade 7 Pilot Demo sandbox seeding', async () => {
    cookieHeader = '';
    const demo = await httpJson('/api/demo/bisv-pilot', {
      method: 'POST',
      body: { locale: 'en-US' },
    });
    assert.equal(demo.status, 201);
    const lid = demo.data.activeLearnerId;
    const olm = await httpJson(`/api/learners/${lid}/olm`);
    assert.equal(olm.status, 200);
    assert.equal(olm.data.totalEvents, 7);
    assert.ok(olm.data.misconceptionVault.length >= 3);
  });
});
