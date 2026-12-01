import { t, UI_STRINGS } from './i18n.js';

const state = {
  locale: localStorage.getItem('k12_locale') || 'en-US',
  catalog: null,
  family: null,
  learners: [],
  activeLearnerId: null,
  authTab: 'register',
  authError: null,
  activeView: 'practice',
  // Practice state
  plan: null,
  practiceIdx: 0,
  selectedKey: null,
  confidence: 'unsure',
  scaffoldLevel: 0,
  questionStartedAt: Date.now(),
  lastSubmission: null,
  tutorOpen: false,
  tutorMessages: [],
  tutorLoading: false,
  // Diagnostic state
  diagSessionId: null,
  diagProbe: null,
  diagLastResult: null,
  diagSummary: null,
  diagBacktrackTrace: [],
  diagSelectedKey: null,
  diagConfidence: 'unsure',
  // OLM & Parent Digest
  olm: null,
  olmFilter: 'track',
  olmSearch: '',
  parentDigest: null,
  glossaryQuery: '',
  evidenceDrawer: null,
};

function esc(val) {
  return String(val ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function activeLearner() {
  return state.learners.find((l) => l.id === state.activeLearnerId) || state.learners[0] || null;
}

function locText(obj) {
  if (!obj) return '';
  if (typeof obj === 'string') return obj;
  return obj[state.locale] || obj['en-US'] || obj['zh-Hans'] || Object.values(obj)[0] || '';
}

function bilingualText(obj) {
  if (!obj) return '';
  const isZh = state.locale === 'zh-Hans' || state.locale === 'zh-Hant-HK';
  return (isZh ? obj['zh-Hans'] : obj['en-US']) || obj['en-US'] || obj['zh-Hans'] || '';
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function setLocale(loc) {
  state.locale = loc;
  localStorage.setItem('k12_locale', loc);
  document.querySelectorAll('.locale-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.locale === loc);
  });
  document.getElementById('brand-subtitle').textContent = t(loc, 'brandSubtitle');
  render();
}

async function bootstrap() {
  document.querySelectorAll('.locale-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.locale === state.locale);
    btn.addEventListener('click', () => setLocale(btn.dataset.locale));
  });
  document.getElementById('brand-subtitle').textContent = t(state.locale, 'brandSubtitle');
  document.getElementById('logout-btn').addEventListener('click', handleLogout);
  document.getElementById('learner-selector').addEventListener('change', async (e) => {
    state.activeLearnerId = e.target.value;
    await refreshLearnerData();
    render();
  });

  const [catalog, me] = await Promise.all([api('/api/catalog'), api('/api/me')]);
  state.catalog = catalog;
  if (me.authenticated) {
    state.family = me.family;
    state.learners = me.learners || [];
    if (state.learners.length) {
      state.activeLearnerId = state.learners[0].id;
      await refreshLearnerData();
    }
  }
  render();
}

async function refreshLearnerData() {
  const learner = activeLearner();
  if (!learner) return;
  const [planRes, olmRes, digestRes, diagRes] = await Promise.all([
    api(`/api/learners/${learner.id}/plan/today`),
    api(`/api/learners/${learner.id}/olm`),
    api(`/api/learners/${learner.id}/parent-digest`),
    api(`/api/learners/${learner.id}/diagnostic/latest`),
  ]);
  state.plan = planRes.plan;
  state.practiceIdx = 0;
  resetPracticeQuestionState();
  state.olm = olmRes;
  state.parentDigest = digestRes.digest;
  state.diagSessionId = diagRes.sessionId || null;
  state.diagProbe = diagRes.nextProbe || null;
  state.diagSummary = diagRes.summary || null;
  state.diagBacktrackTrace = diagRes.backtrackTrace || [];
}

function resetPracticeQuestionState() {
  state.selectedKey = null;
  state.confidence = 'unsure';
  state.scaffoldLevel = 0;
  state.questionStartedAt = Date.now();
  state.lastSubmission = null;
  state.tutorMessages = [];
}

async function handleLogout() {
  await api('/api/auth/logout', { method: 'POST' });
  state.family = null;
  state.learners = [];
  state.activeLearnerId = null;
  state.plan = null;
  state.olm = null;
  render();
}

async function handleBisvDemo() {
  try {
    state.authError = null;
    const res = await api('/api/demo/bisv-pilot', {
      method: 'POST',
      body: { locale: state.locale },
    });
    state.family = res.family;
    state.learners = res.learners;
    state.activeLearnerId = res.activeLearnerId;
    state.activeView = 'practice';
    await refreshLearnerData();
    render();
  } catch (err) {
    state.authError = err.message;
    render();
  }
}

function renderTopbarState() {
  const logoutBtn = document.getElementById('logout-btn');
  const selWrap = document.getElementById('learner-selector-wrap');
  const sel = document.getElementById('learner-selector');
  const nav = document.getElementById('main-nav');

  logoutBtn.textContent = t(state.locale, 'logout');
  logoutBtn.classList.toggle('hidden', !state.family);

  if (state.family && state.learners.length) {
    selWrap.classList.remove('hidden');
    sel.innerHTML = state.learners
      .map(
        (l) =>
          `<option value="${esc(l.id)}" ${l.id === state.activeLearnerId ? 'selected' : ''}>${esc(l.nickname)} (${esc(l.region)} · ${esc(l.grade)})</option>`
      )
      .join('');
    nav.classList.remove('hidden');
    const activeMiscs = state.olm?.kpis?.activeMisconceptions || 0;
    const tabs = [
      { id: 'practice', label: t(state.locale, 'navPractice'), badge: state.plan?.totalItems || '' },
      { id: 'diagnostic', label: t(state.locale, 'navDiagnostic'), badge: '' },
      { id: 'vault', label: t(state.locale, 'navVault'), badge: activeMiscs > 0 ? activeMiscs : '' },
      { id: 'olm', label: t(state.locale, 'navOlm'), badge: `${state.olm?.kpis?.examReadinessScore ?? 0}%` },
      { id: 'parent', label: t(state.locale, 'navParent'), badge: '' },
      { id: 'profile', label: t(state.locale, 'navSettings'), badge: '' },
    ];
    nav.innerHTML = tabs
      .map(
        (tb) =>
          `<button class="nav-tab ${state.activeView === tb.id ? 'active' : ''}" data-view="${tb.id}">${esc(tb.label)}${
            tb.badge !== '' ? ` <span class="badge badge-blue">${esc(tb.badge)}</span>` : ''
          }</button>`
      )
      .join('');
    nav.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeView = btn.dataset.view;
        render();
      });
    });
  } else {
    selWrap.classList.add('hidden');
    nav.classList.add('hidden');
  }
}

function renderAuthView() {
  const stats = state.catalog?.stats || {};
  return `
    <div class="auth-layout">
      <div class="hero-panel">
        <span class="badge" style="background:rgba(255,255,255,0.18); color:#fff;">MIT Open KG · COPPA-Ready · 4 Locales</span>
        <h1>${esc(t(state.locale, 'heroTitle'))}</h1>
        <p>${esc(t(state.locale, 'heroDesc'))}</p>
        <div class="stat-pills">
          <span class="stat-pill">${esc(stats.concepts || 154)} K-12 Math Concepts</span>
          <span class="stat-pill">${esc(stats.misconceptions || 308)} Eedi Misconceptions</span>
          <span class="stat-pill">${esc(stats.tracks || 10)} CN / HK / US Tracks</span>
          <span class="stat-pill">${esc(stats.diagnosticCoveragePct || 100)}% Probe Coverage</span>
          <span class="stat-pill">${stats.geminiConfigured ? 'Gemini Socratic API Live' : 'Grounded Socratic Engine'}</span>
        </div>
        <div style="margin-top:24px; padding-top:18px; border-top:1px solid rgba(255,255,255,0.18);">
          <button id="demo-pilot-btn" class="btn" style="background:#fff; color:#1b2559; font-weight:700; width:100%;">
            🚀 ${esc(t(state.locale, 'btnBisvDemo'))}
          </button>
          <p style="font-size:12.5px; opacity:0.84; margin:8px 0 0;">${esc(t(state.locale, 'demoNote'))}</p>
        </div>
      </div>

      <div class="card">
        <div class="flex-gap" style="margin-bottom:16px;">
          <button class="btn btn-sm ${state.authTab === 'register' ? 'btn-primary' : ''}" id="tab-reg">${esc(t(state.locale, 'tabRegister'))}</button>
          <button class="btn btn-sm ${state.authTab === 'login' ? 'btn-primary' : ''}" id="tab-log">${esc(t(state.locale, 'tabLogin'))}</button>
        </div>
        ${state.authError ? `<div class="alert-error">${esc(state.authError)}</div>` : ''}
        <form id="auth-form">
          ${
            state.authTab === 'register'
              ? `<div class="form-group">
                   <label class="field-label">${esc(t(state.locale, 'parentNameLabel'))}</label>
                   <input type="text" id="auth-parent-name" placeholder="e.g., Alex's Parent" required />
                 </div>`
              : ''
          }
          <div class="form-group">
            <label class="field-label">${esc(t(state.locale, 'emailLabel'))}</label>
            <input type="email" id="auth-email" placeholder="parent@example.com" required />
          </div>
          <div class="form-group">
            <label class="field-label">${esc(t(state.locale, 'passwordLabel'))}</label>
            <input type="password" id="auth-password" minlength="6" required />
          </div>
          <button type="submit" class="btn btn-primary" style="width:100%;">
            ${esc(state.authTab === 'register' ? t(state.locale, 'btnRegister') : t(state.locale, 'btnLogin'))}
          </button>
        </form>
      </div>
    </div>
  `;
}

function renderLearnerProfileForm(existing = null) {
  const tracks = state.catalog?.tracks || [];
  const selectedTracks = new Set(existing?.trackIds || ['us-ca-bisv-g7-alg1-to-alg2']);
  const scoreBands = UI_STRINGS[state.locale]?.scoreBands || UI_STRINGS['en-US'].scoreBands;

  return `
    <div class="card" style="max-width:860px; margin:0 auto;">
      <h2 style="margin-top:0;">${esc(t(state.locale, 'onboardingTitle'))}</h2>
      <p class="muted">${esc(t(state.locale, 'onboardingDesc'))}</p>
      <form id="learner-form">
        <div class="grid-2">
          <div class="form-group">
            <label class="field-label">${esc(t(state.locale, 'nicknameLabel'))}</label>
            <input type="text" id="lf-nickname" value="${esc(existing?.nickname || '')}" placeholder="e.g., Kai (BISV G7)" required />
          </div>
          <div class="form-group">
            <label class="field-label">${esc(t(state.locale, 'regionLabel'))}</label>
            <select id="lf-region">
              <option value="US" ${(existing?.region || 'US') === 'US' ? 'selected' : ''}>United States — California Bay Area (US)</option>
              <option value="CN" ${existing?.region === 'CN' ? 'selected' : ''}>Mainland China (CN — 人教版/北师大)</option>
              <option value="HK" ${existing?.region === 'HK' ? 'selected' : ''}>Hong Kong (HK — EDB / HKDSE M1·M2)</option>
            </select>
          </div>
          <div class="form-group">
            <label class="field-label">${esc(t(state.locale, 'gradeLabel'))}</label>
            <select id="lf-grade">
              ${['K', 'G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10', 'G11', 'G12', 'P1', 'P4', 'P6', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6']
                .map((g) => `<option value="${g}" ${(existing?.grade || 'G7') === g ? 'selected' : ''}>${g}</option>`)
                .join('')}
            </select>
          </div>
          <div class="form-group">
            <label class="field-label">${esc(t(state.locale, 'scoreBandLabel'))}</label>
            <select id="lf-score">
              ${Object.entries(scoreBands)
                .map(([k, lbl]) => `<option value="${k}" ${(existing?.scoreBand || '85_92') === k ? 'selected' : ''}>${esc(lbl)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="form-group">
            <label class="field-label">${esc(t(state.locale, 'dailyMinutesLabel'))}</label>
            <input type="number" id="lf-minutes" min="10" max="60" value="${esc(existing?.dailyMinutes || 20)}" />
          </div>
          <div class="form-group">
            <label class="field-label">${esc(t(state.locale, 'examLabel'))}</label>
            <input type="text" id="lf-exam-label" value="${esc(existing?.examLabel || '')}" placeholder="e.g., BISV Pre-Comp / HKDSE / AP Calc BC" />
          </div>
          <div class="form-group">
            <label class="field-label">${esc(t(state.locale, 'examDateLabel'))}</label>
            <input type="date" id="lf-exam-date" value="${esc(existing?.examDate || '')}" />
          </div>
          <div class="form-group">
            <label class="field-label">${esc(t(state.locale, 'subjectsLabel'))}</label>
            <div class="flex-gap" style="padding-top:6px;">
              <span class="badge badge-green">✓ Mathematics (Active — 154 Concepts)</span>
              <span class="badge badge-gray">Physics (Wave 2)</span>
              <span class="badge badge-gray">CS (Wave 2)</span>
              <span class="badge badge-gray">ELA/Chinese (Wave 3)</span>
            </div>
          </div>
        </div>

        <div class="form-group">
          <label class="field-label">${esc(t(state.locale, 'tracksLabel'))}</label>
          <div class="track-picker">
            ${tracks
              .map(
                (tr) => `
              <label class="track-option">
                <input type="checkbox" name="trackId" value="${esc(tr.track_id)}" ${selectedTracks.has(tr.track_id) ? 'checked' : ''} />
                <div>
                  <div style="font-weight:700;">[${esc(tr.region)}] ${esc(locText(tr.i18n_name))}</div>
                  <div class="muted" style="font-size:11.5px;">${esc(tr.publisher)} · ${tr.conceptCount} concepts</div>
                </div>
              </label>`
              )
              .join('')}
          </div>
        </div>

        <button type="submit" class="btn btn-primary">${esc(t(state.locale, 'btnSaveLearner'))}</button>
      </form>
    </div>
  `;
}

function renderKpiStrip() {
  const kpis = state.olm?.kpis || {};
  const learner = activeLearner();
  return `
    <div class="grid-4">
      <div class="kpi-card">
        <div class="kpi-label">Exam Readiness</div>
        <div class="kpi-val" style="color:var(--primary);">${kpis.examReadinessScore ?? 0}%</div>
        <div class="kpi-sub">${esc(learner?.examLabel || 'Track Mastery')} ${learner?.examDate ? `· ${esc(learner.examDate)}` : ''}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Track Mastery</div>
        <div class="kpi-val">${kpis.trackMasteredCount ?? 0} / ${kpis.trackTotalConcepts ?? 0}</div>
        <div class="kpi-sub">Avg BKT P(L) = ${kpis.avgTrackMasteryPct ?? 0}%</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Misconception Vault</div>
        <div class="kpi-val" style="color:${(kpis.activeMisconceptions || 0) > 0 ? 'var(--danger)' : 'var(--success)'};">${kpis.activeMisconceptions ?? 0} active</div>
        <div class="kpi-sub">${kpis.pendingClearanceMisconceptions ?? 0} pending 7d · ${kpis.clearedMisconceptions ?? 0} cleared</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Confidence Calibration</div>
        <div class="kpi-val">${kpis.calibrationAccuracyPct != null ? `${kpis.calibrationAccuracyPct}%` : '—'}</div>
        <div class="kpi-sub">${state.olm?.totalEvents ?? 0} auditable learning events</div>
      </div>
    </div>
  `;
}

function renderPracticeView() {
  const plan = state.plan;
  const queue = plan?.queue || [];
  const task = queue[state.practiceIdx];
  const reasonLabels = UI_STRINGS[state.locale]?.reasonLabels || UI_STRINGS['en-US'].reasonLabels;

  if (!task) {
    return `
      ${renderKpiStrip()}
      <div class="card" style="text-align:center; padding:42px;">
        <h2>🎉 Session Complete!</h2>
        <p class="muted">You completed all interleaved items in today's plan. Your FSRS memory stability and Open Learner Model have been updated.</p>
        <button id="refresh-plan-btn" class="btn btn-primary">Generate Next Interleaved Set</button>
      </div>
    `;
  }

  const sub = state.lastSubmission;
  const conceptTitle = locText(task.concept?.i18n?.[state.locale] ? { [state.locale]: task.concept.i18n[state.locale].title } : null) || task.concept?.i18n?.['en-US']?.title;

  return `
    ${renderKpiStrip()}
    <div class="practice-layout">
      <div class="card">
        <div class="flex-between">
          <div class="flex-gap">
            <span class="badge badge-purple">${esc(reasonLabels[task.reason] || task.reason)}</span>
            ${plan.examSprintActive ? `<span class="badge badge-amber">⚡ Exam Horizon R=94%</span>` : ''}
            ${task.isDelayedVariant ? `<span class="badge badge-green">7-Day Clearance Variant</span>` : ''}
          </div>
          <span class="muted">Item ${state.practiceIdx + 1} / ${queue.length} · ~${plan.estimatedMinutes} min</span>
        </div>

        <div style="margin-top:10px; font-size:13px; color:var(--muted);">
          <strong>${esc(conceptTitle)}</strong> · <code>${esc(task.concept_guid)}</code>
          <div style="font-size:12px; margin-top:2px;">Why scheduled: ${esc(task.explanation)}</div>
        </div>

        <div class="stem-box">${esc(locText(task.item.i18n_stem))}</div>

        <div class="options-list">
          ${task.item.options
            .map((opt) => {
              let cls = '';
              if (sub) {
                if (opt.key === sub.correctKey) cls = 'correct';
                else if (opt.key === sub.selectedKey && !sub.correct) cls = 'wrong';
              } else if (state.selectedKey === opt.key) {
                cls = 'selected';
              }
              return `
                <button class="option-btn ${cls}" data-opt="${esc(opt.key)}" ${sub ? 'disabled' : ''}>
                  <span class="option-key">${esc(opt.key)}</span>
                  <span>${esc(opt.content)}</span>
                </button>
              `;
            })
            .join('')}
        </div>

        ${
          !sub
            ? `
          <div style="margin-top:18px;">
            <div class="field-label">${esc(t(state.locale, 'confidencePrompt'))}</div>
            <div class="conf-row">
              ${[
                ['guessed', t(state.locale, 'confGuessed')],
                ['unsure', t(state.locale, 'confUnsure')],
                ['confident', t(state.locale, 'confConfident')],
              ]
                .map(
                  ([val, lbl]) =>
                    `<button type="button" class="conf-chip ${state.confidence === val ? 'active' : ''}" data-conf="${val}">${esc(lbl)}</button>`
                )
                .join('')}
            </div>
          </div>
          <div class="flex-between" style="margin-top:18px;">
            <button id="open-tutor-btn" class="btn">💡 ${esc(t(state.locale, 'btnAskTutor'))} ${state.scaffoldLevel > 0 ? `(L${state.scaffoldLevel})` : ''}</button>
            <button id="submit-practice-btn" class="btn btn-primary" ${!state.selectedKey ? 'disabled' : ''}>${esc(t(state.locale, 'btnSubmitAnswer'))}</button>
          </div>
        `
            : `
          <div class="feedback-banner ${sub.correct ? 'ok' : 'err'}">
            <div style="font-weight:700; margin-bottom:4px;">
              ${sub.correct ? '✅ Correct!' : `❌ Triggered Misconception: ${esc(sub.misconceptionId || 'Slip')}`}
            </div>
            <div>${esc(bilingualText(sub.targetedFeedback))}</div>
            <div class="flex-gap" style="margin-top:10px; font-size:12px;">
              <span class="badge badge-blue">BKT Mastery: ${Math.round(sub.bkt.masteryBefore * 100)}% → ${Math.round(sub.bkt.masteryAfter * 100)}%</span>
              <span class="badge badge-purple">FSRS Next Review: ${sub.fsrs.intervalDays}d (S=${sub.fsrs.stabilityDays}d)</span>
              ${sub.bkt.scaffoldingPenaltyApplied ? `<span class="badge badge-amber">Scaffolding Penalty Applied</span>` : ''}
              ${
                sub.implicitCredits?.length
                  ? `<span class="badge badge-green">+${sub.implicitCredits.length} Implicit Prerequisite Credit(s)</span>`
                  : ''
              }
            </div>
            ${
              sub.bkt.hypercorrectionAlert
                ? `<div class="hyper-banner"><strong>⚡ ${esc(t(state.locale, 'hypercorrectionTitle'))}</strong><br/>${esc(t(state.locale, 'hypercorrectionDesc'))}</div>`
                : ''
            }
          </div>
          ${
            !sub.correct
              ? `<div class="form-group" style="margin-top:12px;">
                   <label class="field-label">${esc(t(state.locale, 'selfExplainLabel'))}</label>
                   <input type="text" id="self-explain-input" placeholder="${esc(t(state.locale, 'selfExplainPlaceholder'))}" />
                 </div>`
              : ''
          }
          <div class="flex-between" style="margin-top:16px;">
            <button id="open-tutor-btn" class="btn">🤖 ${esc(t(state.locale, 'btnAskTutor'))}</button>
            <button id="next-practice-btn" class="btn btn-primary">${esc(t(state.locale, 'btnNextQuestion'))}</button>
          </div>
        `
        }
      </div>

      <!-- Right Column: Grounded Gemini Socratic Tutor + Queue Preview -->
      <div>
        <div class="card tutor-box">
          <div class="flex-between">
            <div>
              <div style="font-weight:700;">🎓 ${esc(t(state.locale, 'tutorTitle'))}</div>
              <div class="muted" style="font-size:12px;">${esc(t(state.locale, 'tutorSubtitle'))}</div>
            </div>
            <span class="badge badge-purple">${esc(t(state.locale, 'scaffoldNotice'))}: L${Math.max(1, state.scaffoldLevel)}</span>
          </div>
          <div class="tutor-messages" id="tutor-messages">
            ${
              state.tutorMessages.length
                ? state.tutorMessages
                    .map(
                      (m) =>
                        `<div class="chat-msg ${m.role}">${esc(m.content)}${
                          m.provider === 'gemini'
                            ? `<div style="font-size:10.5px; opacity:0.65; margin-top:4px;">✦ Gemini API (Grounded)</div>`
                            : m.provider === 'socratic_fallback'
                              ? `<div style="font-size:10.5px; opacity:0.65; margin-top:4px;">✦ KG-Grounded Socratic Engine</div>`
                              : ''
                        }</div>`
                    )
                    .join('')
                : `<div class="muted" style="text-align:center; padding:18px 8px;">Need a nudge without spoiling the answer? Click <strong>Ask Gemini Socratic Tutor</strong> or type your step below.</div>`
            }
          </div>
          <form id="tutor-form" class="flex-gap">
            <input type="text" id="tutor-input" placeholder="${esc(t(state.locale, 'tutorPlaceholder'))}" style="flex:1;" />
            <button type="submit" class="btn btn-accent btn-sm" ${state.tutorLoading ? 'disabled' : ''}>${esc(t(state.locale, 'tutorSend'))}</button>
          </form>
        </div>

        <div class="card" style="margin-top:14px;">
          <div style="font-weight:700; font-size:13.5px; margin-bottom:8px;">Today's Rohrer-Interleaved Sequence</div>
          ${queue
            .map(
              (q, i) => `
            <div class="flex-between" style="padding:6px 0; border-bottom:1px solid var(--border); font-size:12.5px; ${i === state.practiceIdx ? 'font-weight:700; color:var(--primary);' : ''}">
              <span>${i + 1}. ${esc(q.concept?.i18n?.[state.locale]?.title || q.concept_guid)}</span>
              <span class="badge badge-gray" style="font-size:11px;">${esc(reasonLabels[q.reason] || q.reason)}</span>
            </div>`
            )
            .join('')}
        </div>
      </div>
    </div>
  `;
}

function renderDiagnosticView() {
  const probe = state.diagProbe;
  const summary = state.diagSummary;

  return `
    <div class="card">
      <div class="flex-between">
        <div>
          <h2 style="margin:0 0 4px;">📡 ${esc(t(state.locale, 'navDiagnostic'))}</h2>
          <p class="muted" style="margin:0;">${esc(t(state.locale, 'diagDesc'))}</p>
        </div>
        <button id="start-diag-btn" class="btn btn-accent">
          ${probe || summary ? esc(t(state.locale, 'restartDiagBtn')) : esc(t(state.locale, 'startDiagBtn'))}
        </button>
      </div>
    </div>

    ${
      probe
        ? `
      <div class="practice-layout" style="margin-top:16px;">
        <div class="card">
          <div class="flex-between">
            <div class="flex-gap">
              <span class="badge badge-blue">Probe ${probe.step} / ${probe.maxSteps}</span>
              ${probe.isBacktrack ? `<span class="badge badge-amber">↩ KST Prerequisite Backtrack</span>` : ''}
            </div>
            <span class="muted"><code>${esc(probe.concept_guid)}</code></span>
          </div>
          ${probe.backtrackReason ? `<div class="hyper-banner" style="margin-top:10px;">↩ Backtrack reason: ${esc(probe.backtrackReason)}</div>` : ''}
          <div class="stem-box">${esc(locText(probe.item.i18n_stem))}</div>
          <div class="options-list">
            ${probe.item.options
              .map(
                (o) => `
              <button class="option-btn ${state.diagSelectedKey === o.key ? 'selected' : ''}" data-dopt="${esc(o.key)}">
                <span class="option-key">${esc(o.key)}</span>
                <span>${esc(o.content)}</span>
              </button>`
              )
              .join('')}
          </div>
          <div style="margin-top:14px;">
            <div class="field-label">${esc(t(state.locale, 'confidencePrompt'))}</div>
            <div class="conf-row">
              ${[
                ['guessed', t(state.locale, 'confGuessed')],
                ['unsure', t(state.locale, 'confUnsure')],
                ['confident', t(state.locale, 'confConfident')],
              ]
                .map(
                  ([val, lbl]) =>
                    `<button type="button" class="conf-chip ${state.diagConfidence === val ? 'active' : ''}" data-dconf="${val}">${esc(lbl)}</button>`
                )
                .join('')}
            </div>
          </div>
          <div style="margin-top:16px; text-align:right;">
            <button id="submit-diag-btn" class="btn btn-primary" ${!state.diagSelectedKey ? 'disabled' : ''}>Submit Diagnostic Probe →</button>
          </div>
        </div>

        <div class="card">
          <h3 style="margin-top:0;">Live KST Backtrack Trace</h3>
          ${
            state.diagLastResult
              ? `<div class="feedback-banner ${state.diagLastResult.correct ? 'ok' : 'err'}" style="margin-top:0; margin-bottom:12px;">
                  <strong>Last Probe:</strong> ${state.diagLastResult.correct ? '✅ Mastered' : `❌ Gap (${esc(state.diagLastResult.misconception_id || 'Error')})`}<br/>
                  <span style="font-size:12.5px;">${esc(bilingualText(state.diagLastResult.targeted_feedback))}</span>
                </div>`
              : ''
          }
          ${
            state.diagBacktrackTrace.length
              ? state.diagBacktrackTrace
                  .map(
                    (b) => `
                  <div style="padding:8px 10px; border-left:3px solid var(--warning); background:var(--surface-alt); border-radius:6px; margin-bottom:8px; font-size:12.5px;">
                    <strong>${esc(b.from_concept)}</strong> → <strong>${esc(b.backtracked_to)}</strong>
                    <div class="muted">${esc(b.reason)}</div>
                  </div>`
                  )
                  .join('')
              : `<p class="muted">No prerequisite backtrack triggered yet. Any error automatically traces down hard prerequisite edges.</p>`
          }
        </div>
      </div>`
        : ''
    }

    ${
      summary
        ? `
      <div class="card" style="margin-top:16px;">
        <h3 style="margin-top:0;">🎯 Day-0 Baseline Diagnostic Report</h3>
        <div class="grid-4">
          <div class="kpi-card"><div class="kpi-label">Accuracy</div><div class="kpi-val">${summary.accuracyPct}%</div><div class="kpi-sub">${summary.correctCount}/${summary.totalQuestions} probed</div></div>
          <div class="kpi-card"><div class="kpi-label">Inferred Ready</div><div class="kpi-val" style="color:var(--success);">${summary.inferredReadyConcepts.length}</div><div class="kpi-sub">Pruned via KST mastery</div></div>
          <div class="kpi-card"><div class="kpi-label">Root Gaps Found</div><div class="kpi-val" style="color:var(--danger);">${summary.rootGaps.length}</div><div class="kpi-sub">Queued for repair</div></div>
          <div class="kpi-card"><div class="kpi-label">Misconceptions</div><div class="kpi-val" style="color:var(--warning);">${summary.detectedMisconceptions.length}</div><div class="kpi-sub">Added to Vault</div></div>
        </div>
        ${
          summary.rootGaps.length
            ? `<h4>Root Prerequisite Gaps to Repair First</h4><ul>${summary.rootGaps.map((g) => `<li><code>${esc(g)}</code></li>`).join('')}</ul>`
            : `<p class="badge badge-green">No deep foundation gaps detected!</p>`
        }
      </div>`
        : ''
    }
  `;
}

function renderVaultView() {
  const vault = state.olm?.misconceptionVault || [];
  return `
    <div class="card">
      <h2 style="margin:0 0 6px;">🛡️ ${esc(t(state.locale, 'vaultTitle'))}</h2>
      <p class="muted" style="margin:0;">${esc(t(state.locale, 'vaultDesc'))}</p>
    </div>

    ${
      !vault.length
        ? `<div class="card" style="text-align:center; padding:40px;"><p class="muted">No misconceptions logged yet! Complete a Diagnostic Radar or Today's Plan to start tracking traps.</p></div>`
        : `<div class="grid-2" style="margin-top:16px;">
            ${vault
              .map((v) => {
                const statusBadge =
                  v.status === 'cleared'
                    ? `<span class="badge badge-green">${esc(t(state.locale, 'statusCleared'))}</span>`
                    : v.status === 'pending_clearance'
                      ? `<span class="badge badge-amber">${esc(t(state.locale, 'statusPending'))}</span>`
                      : `<span class="badge badge-red">${esc(t(state.locale, 'statusActive'))}</span>`;
                const m = v.misconception;
                return `
                  <div class="card" style="margin:0;">
                    <div class="flex-between">
                      <code>${esc(v.misconception_id)}</code>
                      ${statusBadge}
                    </div>
                    <h4 style="margin:8px 0 4px;">${esc(locText(m?.i18n_label) || v.misconception_id)}</h4>
                    <div class="muted" style="margin-bottom:10px;">
                      Concept: <strong>${esc(v.concept_i18n?.[state.locale]?.title || v.concept_guid)}</strong> · Triggered ${v.trigger_count}x
                    </div>
                    ${
                      m
                        ? `<div style="background:var(--danger-soft); padding:8px 10px; border-radius:8px; font-size:12.5px; margin-bottom:6px;">
                             <strong>Trap:</strong> ${esc(m.wrong_example)}
                           </div>
                           <div style="background:var(--success-soft); padding:8px 10px; border-radius:8px; font-size:12.5px; margin-bottom:8px;">
                             <strong>Correct:</strong> ${esc(m.right_example)}
                           </div>`
                        : ''
                    }
                    ${
                      v.clearance_eligible_at_iso && v.status === 'pending_clearance'
                        ? `<div class="muted" style="font-size:12px;">Eligible for delayed clearance: ${esc(v.clearance_eligible_at_iso.slice(0, 10))}</div>`
                        : ''
                    }
                    <div style="margin-top:10px;">
                      <button class="btn btn-sm" data-audit-concept="${esc(v.concept_guid)}">🔍 Audit Evidence Chain (${v.evidence_event_ids.length})</button>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>`
    }
  `;
}

function renderOlmView() {
  const olm = state.olm;
  if (!olm) return '';
  const cal = olm.calibration || {};

  let concepts = olm.concepts || [];
  if (state.olmFilter === 'track') concepts = concepts.filter((c) => c.inTrack || c.attempts > 0);
  else if (state.olmFilter === 'mastered') concepts = concepts.filter((c) => c.status === 'mastered');
  else if (state.olmFilter === 'needs_review') concepts = concepts.filter((c) => c.status === 'needs_review');
  else if (state.olmFilter === 'gap') concepts = concepts.filter((c) => c.status === 'gap');

  if (state.olmSearch.trim()) {
    const q = state.olmSearch.trim().toLowerCase();
    concepts = concepts.filter(
      (c) =>
        c.guid.toLowerCase().includes(q) ||
        JSON.stringify(c.i18n).toLowerCase().includes(q)
    );
  }

  return `
    ${renderKpiStrip()}
    <div class="grid-2" style="margin-bottom:16px;">
      <div class="card" style="margin:0;">
        <h3 style="margin-top:0;">Domain Mastery Overview</h3>
        ${(olm.domains || [])
          .map(
            (d) => `
          <div style="margin-bottom:10px;">
            <div class="flex-between" style="font-size:13px;">
              <strong>${esc(d.domain)}</strong>
              <span>${d.avgMasteryPct}% avg (${d.mastered}/${d.count} mastered)</span>
            </div>
            <div class="progress-track"><div class="progress-fill" style="width:${d.avgMasteryPct}%;"></div></div>
          </div>`
          )
          .join('')}
      </div>

      <div class="card" style="margin:0;">
        <h3 style="margin-top:0;">Confidence Calibration Quadrant (2×2)</h3>
        <div class="grid-2" style="gap:10px;">
          <div style="background:var(--success-soft); padding:10px; border-radius:10px;">
            <div class="muted">Confident & Right (True Mastery)</div>
            <div style="font-size:22px; font-weight:800; color:var(--success);">${cal.confident_right || 0}</div>
          </div>
          <div style="background:var(--danger-soft); padding:10px; border-radius:10px;">
            <div class="muted">Confident & Wrong (Hypercorrection)</div>
            <div style="font-size:22px; font-weight:800; color:var(--danger);">${cal.confident_wrong || 0}</div>
          </div>
          <div style="background:var(--warning-soft); padding:10px; border-radius:10px;">
            <div class="muted">Unsure/Guessed & Right (Fragile)</div>
            <div style="font-size:22px; font-weight:800; color:var(--warning);">${cal.unsure_right || 0}</div>
          </div>
          <div style="background:var(--surface-alt); padding:10px; border-radius:10px;">
            <div class="muted">Unsure & Wrong (Calibrated)</div>
            <div style="font-size:22px; font-weight:800;">${cal.unsure_wrong || 0}</div>
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="flex-between">
        <h3 style="margin:0;">🗺️ ${esc(t(state.locale, 'olmTitle'))}</h3>
        <input type="text" id="olm-search" value="${esc(state.olmSearch)}" placeholder="Filter concepts..." style="width:240px;" />
      </div>
      <div class="flex-gap" style="margin-top:12px;">
        ${[
          ['track', t(state.locale, 'filterTrack')],
          ['all', `${t(state.locale, 'filterAll')} (${olm.concepts.length})`],
          ['mastered', t(state.locale, 'filterMastered')],
          ['needs_review', t(state.locale, 'filterReview')],
          ['gap', t(state.locale, 'filterGap')],
        ]
          .map(
            ([f, lbl]) =>
              `<button class="btn btn-sm ${state.olmFilter === f ? 'btn-primary' : ''}" data-olm-filter="${f}">${esc(lbl)}</button>`
          )
          .join('')}
      </div>

      <div class="concept-grid">
        ${concepts
          .map((c) => {
            const pct = Math.round(c.mastery * 100);
            const rPct = c.retrievabilityNow != null ? `${Math.round(c.retrievabilityNow * 100)}%` : '—';
            const badgeCls =
              c.status === 'mastered'
                ? 'badge-green'
                : c.status === 'gap'
                  ? 'badge-red'
                  : c.status === 'needs_review'
                    ? 'badge-amber'
                    : 'badge-gray';
            return `
              <div class="concept-tile" data-audit-concept="${esc(c.guid)}">
                <div class="flex-between">
                  <span class="badge ${badgeCls}">${esc(c.status)}</span>
                  <span class="muted" style="font-size:11.5px;">${esc(c.domain)} · D${c.depth}</span>
                </div>
                <div style="font-weight:700; font-size:14px; margin-top:7px;">${esc(c.i18n?.[state.locale]?.title || c.i18n?.['en-US']?.title)}</div>
                <div class="progress-track"><div class="progress-fill ${esc(c.status)}" style="width:${pct}%;"></div></div>
                <div class="flex-between muted" style="font-size:11.5px; margin-top:6px;">
                  <span>P(L)=${pct}%</span>
                  <span>R(t)=${rPct}</span>
                  <span>S=${c.stabilityDays || 0}d</span>
                  <span>${c.evidenceCount} ev${c.implicitCreditCount ? ` (+${c.implicitCreditCount}⚡)` : ''}</span>
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    </div>
  `;
}

function renderParentAndGlossaryView() {
  const digest = state.parentDigest;
  const glossary = state.catalog?.glossary || [];
  const q = state.glossaryQuery.trim().toLowerCase();
  const filteredGlossary = q
    ? glossary.filter((g) => JSON.stringify(g).toLowerCase().includes(q))
    : glossary;

  return `
    <div class="card">
      <h2 style="margin-top:0;">📊 ${esc(t(state.locale, 'parentDigestTitle'))}</h2>
      ${
        digest
          ? `
        <div class="grid-4">
          <div class="kpi-card"><div class="kpi-label">Active Days (7d)</div><div class="kpi-val">${digest.weeklyStats.activeDays} / 7</div></div>
          <div class="kpi-card"><div class="kpi-label">Attempts (7d)</div><div class="kpi-val">${digest.weeklyStats.totalAttempts}</div><div class="kpi-sub">~${digest.weeklyStats.estimatedMinutes} min focused</div></div>
          <div class="kpi-card"><div class="kpi-label">Weekly Accuracy</div><div class="kpi-val">${digest.weeklyStats.accuracyPct != null ? `${digest.weeklyStats.accuracyPct}%` : '—'}</div></div>
          <div class="kpi-card"><div class="kpi-label">Hypercorrections</div><div class="kpi-val" style="color:var(--warning);">${digest.weeklyStats.hypercorrectionMoments}</div></div>
        </div>
        <h4>Top Active Misconceptions Requiring Parent Awareness</h4>
        ${
          digest.topActiveMisconceptions.length
            ? digest.topActiveMisconceptions
                .map(
                  (m) => `
                <div style="padding:12px; border:1px solid var(--border); border-radius:10px; margin-bottom:10px;">
                  <div class="flex-between">
                    <strong>${esc(locText(m.label))}</strong>
                    <span class="badge badge-red">${esc(m.misconception_id)} · ${m.trigger_count}x</span>
                  </div>
                  <div class="muted" style="margin-top:4px;">Trap: ${esc(m.wrong_example)} → Fix: ${esc(m.right_example)}</div>
                  <div style="font-size:12px; margin-top:4px;">Auditable Evidence IDs: <code>${esc(m.evidence_event_ids.join(', '))}</code></div>
                </div>`
                )
                .join('')
            : `<p class="badge badge-green">No active misconceptions — great progress!</p>`
        }
      `
          : ''
      }
    </div>

    <div class="card">
      <div class="flex-between" style="margin-bottom:12px;">
        <h2 style="margin:0;">🌐 ${esc(t(state.locale, 'glossaryTitle'))}</h2>
        <input type="text" id="glossary-search" value="${esc(state.glossaryQuery)}" placeholder="${esc(t(state.locale, 'glossarySearch'))}" style="width:280px;" />
      </div>
      <div style="overflow-x:auto;">
        <table class="clean-table">
          <thead>
            <tr>
              <th>Mainland China (zh-Hans)</th>
              <th>Hong Kong (zh-Hant-HK)</th>
              <th>US California (en-US)</th>
              <th>Hong Kong EMI (en-HK)</th>
            </tr>
          </thead>
          <tbody>
            ${filteredGlossary
              .map(
                (g) => `
              <tr>
                <td>${esc(g['zh-Hans'])}</td>
                <td><strong>${esc(g['zh-Hant-HK'])}</strong></td>
                <td>${esc(g['en-US'])}</td>
                <td>${esc(g['en-HK'])}</td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderEvidenceModal() {
  const root = document.getElementById('modal-root');
  if (!state.evidenceDrawer) {
    root.innerHTML = '';
    return;
  }
  const ev = state.evidenceDrawer;
  const c = ev.concept;
  const st = ev.state;
  root.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="drawer">
        <div class="flex-between">
          <h3 style="margin:0;">🔍 ${esc(t(state.locale, 'evidenceTitle'))}</h3>
          <button id="close-drawer-btn" class="btn btn-sm">✕ Close</button>
        </div>
        <h2 style="margin:10px 0 4px;">${esc(c.i18n?.[state.locale]?.title || c.i18n?.['en-US']?.title)}</h2>
        <div class="muted"><code>${esc(c.guid)}</code> · ${esc(c.domain)} / ${esc(c.subdomain)}</div>
        <p style="font-size:14px;">${esc(c.i18n?.[state.locale]?.summary || c.i18n?.['en-US']?.summary)}</p>

        <div class="grid-2" style="gap:10px; margin-bottom:14px;">
          <div class="kpi-card"><div class="kpi-label">BKT Mastery</div><div class="kpi-val">${Math.round(st.mastery * 100)}%</div></div>
          <div class="kpi-card"><div class="kpi-label">FSRS Stability / R(t)</div><div class="kpi-val">${st.fsrs.stabilityDays}d</div><div class="kpi-sub">R(t) = ${st.retrievabilityNow != null ? `${Math.round(st.retrievabilityNow * 100)}%` : 'unseen'}</div></div>
        </div>

        <h4>Prerequisite Edges</h4>
        ${
          ev.prerequisites.length
            ? `<ul>${ev.prerequisites
                .map(
                  (p) =>
                    `<li><strong>${esc(p.title?.[state.locale]?.title || p.target_guid)}</strong> (${esc(p.strength)}, w=${p.encompassing_weight}) — Mastery: ${Math.round((p.mastery || 0) * 100)}%</li>`
                )
                .join('')}</ul>`
            : `<p class="muted">Foundational root concept (no prerequisites).</p>`
        }

        <h4>Graph-Aware Implicit Review Credits (${ev.implicitCreditLog.length})</h4>
        ${
          ev.implicitCreditLog.length
            ? ev.implicitCreditLog
                .map(
                  (ic) =>
                    `<div style="background:var(--success-soft); padding:8px 10px; border-radius:8px; font-size:12.5px; margin-bottom:6px;">
                      ⚡ Earned <strong>+${ic.delta}d</strong> stability via downstream mastery of <code>${esc(ic.source_concept_guid)}</code> (w=${ic.encompassing_weight})
                    </div>`
                )
                .join('')
            : `<p class="muted">No implicit credits recorded yet.</p>`
        }

        <h4>Immutable Learning Event Log (${ev.evidenceEvents.length})</h4>
        ${
          ev.evidenceEvents.length
            ? ev.evidenceEvents
                .slice()
                .reverse()
                .map(
                  (e) => `
                <div style="border:1px solid var(--border); border-radius:10px; padding:10px; margin-bottom:8px; font-size:12.5px;">
                  <div class="flex-between">
                    <strong>${e.correct ? '✅ Correct' : `❌ Wrong (${esc(e.misconceptionId || 'Slip')})`}</strong>
                    <span class="muted">${esc(e.timestampIso.slice(0, 19).replace('T', ' '))}</span>
                  </div>
                  <div class="muted">
                    Confidence: ${esc(e.confidence)} · Scaffold L${e.scaffoldLevel} · FSRS Rating ${e.fsrsRating}
                  </div>
                  <div>BKT: ${Math.round(e.masteryBefore * 100)}% → ${Math.round(e.masteryAfter * 100)}% | Stability: ${e.stabilityBefore}d → ${e.stabilityAfter}d</div>
                  ${e.selfExplanation ? `<div style="margin-top:4px; font-style:italic;">Reflection: "${esc(e.selfExplanation)}"</div>` : ''}
                </div>`
                )
                .join('')
            : `<p class="muted">No direct practice attempts recorded on this node yet.</p>`
        }
      </div>
    </div>
  `;
  document.getElementById('close-drawer-btn').addEventListener('click', () => {
    state.evidenceDrawer = null;
    renderEvidenceModal();
  });
  document.getElementById('modal-backdrop').addEventListener('click', (evt) => {
    if (evt.target.id === 'modal-backdrop') {
      state.evidenceDrawer = null;
      renderEvidenceModal();
    }
  });
}

function render() {
  renderTopbarState();
  const root = document.getElementById('app-root');

  if (!state.family) {
    root.innerHTML = renderAuthView();
    bindAuthEvents();
    renderEvidenceModal();
    return;
  }

  if (!state.learners.length || state.activeView === 'profile') {
    root.innerHTML = renderLearnerProfileForm(activeLearner());
    bindLearnerFormEvents();
    renderEvidenceModal();
    return;
  }

  if (state.activeView === 'practice') {
    root.innerHTML = renderPracticeView();
    bindPracticeEvents();
  } else if (state.activeView === 'diagnostic') {
    root.innerHTML = renderDiagnosticView();
    bindDiagnosticEvents();
  } else if (state.activeView === 'vault') {
    root.innerHTML = renderVaultView();
    bindAuditButtons();
  } else if (state.activeView === 'olm') {
    root.innerHTML = renderOlmView();
    bindOlmEvents();
  } else if (state.activeView === 'parent') {
    root.innerHTML = renderParentAndGlossaryView();
    bindGlossaryEvents();
  }
  renderEvidenceModal();
}

function bindAuthEvents() {
  document.getElementById('demo-pilot-btn')?.addEventListener('click', handleBisvDemo);
  document.getElementById('tab-reg')?.addEventListener('click', () => {
    state.authTab = 'register';
    state.authError = null;
    render();
  });
  document.getElementById('tab-log')?.addEventListener('click', () => {
    state.authTab = 'login';
    state.authError = null;
    render();
  });
  document.getElementById('auth-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    state.authError = null;
    try {
      const email = document.getElementById('auth-email').value;
      const password = document.getElementById('auth-password').value;
      if (state.authTab === 'register') {
        const parentName = document.getElementById('auth-parent-name').value;
        const res = await api('/api/auth/register', {
          method: 'POST',
          body: { email, password, parentName, preferredLocale: state.locale },
        });
        state.family = res.family;
        state.learners = res.learners || [];
      } else {
        const res = await api('/api/auth/login', {
          method: 'POST',
          body: { email, password },
        });
        state.family = res.family;
        state.learners = res.learners || [];
        if (state.learners.length) {
          state.activeLearnerId = state.learners[0].id;
          await refreshLearnerData();
        }
      }
      render();
    } catch (err) {
      state.authError = err.message;
      render();
    }
  });
}

function bindLearnerFormEvents() {
  document.getElementById('learner-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const checkedTracks = Array.from(
      document.querySelectorAll('input[name="trackId"]:checked')
    ).map((el) => el.value);
    const payload = {
      nickname: document.getElementById('lf-nickname').value,
      region: document.getElementById('lf-region').value,
      locale: state.locale,
      grade: document.getElementById('lf-grade').value,
      scoreBand: document.getElementById('lf-score').value,
      dailyMinutes: Number(document.getElementById('lf-minutes').value || 20),
      examLabel: document.getElementById('lf-exam-label').value || null,
      examDate: document.getElementById('lf-exam-date').value || null,
      subjects: ['MATH'],
      trackIds: checkedTracks.length ? checkedTracks : ['us-ca-bisv-g7-alg1-to-alg2'],
    };

    const existing = activeLearner();
    if (existing) {
      const res = await api(`/api/learners/${existing.id}`, { method: 'PATCH', body: payload });
      state.learners = state.learners.map((l) => (l.id === existing.id ? res.learner : l));
    } else {
      const res = await api('/api/learners', { method: 'POST', body: payload });
      state.learners = [...state.learners, res.learner];
      state.activeLearnerId = res.learner.id;
    }
    state.activeView = 'practice';
    await refreshLearnerData();
    render();
  });
}

function bindPracticeEvents() {
  const learner = activeLearner();
  const task = state.plan?.queue?.[state.practiceIdx];

  document.getElementById('refresh-plan-btn')?.addEventListener('click', async () => {
    await refreshLearnerData();
    render();
  });

  document.querySelectorAll('[data-opt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedKey = btn.dataset.opt;
      render();
    });
  });

  document.querySelectorAll('[data-conf]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.confidence = btn.dataset.conf;
      render();
    });
  });

  document.getElementById('submit-practice-btn')?.addEventListener('click', async () => {
    if (!task || !state.selectedKey) return;
    const res = await api(`/api/learners/${learner.id}/practice/submit`, {
      method: 'POST',
      body: {
        itemId: task.item_id,
        selectedKey: state.selectedKey,
        confidence: state.confidence,
        scaffoldLevel: state.scaffoldLevel,
        latencyMs: Date.now() - state.questionStartedAt,
        isDelayedVariant: task.isDelayedVariant,
        source: task.reason,
      },
    });
    state.lastSubmission = res;
    const [olmRes, digestRes] = await Promise.all([
      api(`/api/learners/${learner.id}/olm`),
      api(`/api/learners/${learner.id}/parent-digest`),
    ]);
    state.olm = olmRes;
    state.parentDigest = digestRes.digest;
    render();
  });

  document.getElementById('next-practice-btn')?.addEventListener('click', async () => {
    const expText = document.getElementById('self-explain-input')?.value?.trim();
    if (expText && state.lastSubmission?.eventId) {
      try {
        await api(
          `/api/learners/${learner.id}/events/${encodeURIComponent(state.lastSubmission.eventId)}/self-explanation`,
          { method: 'PATCH', body: { selfExplanation: expText } }
        );
      } catch {
        // non-blocking
      }
    }
    state.practiceIdx += 1;
    resetPracticeQuestionState();
    render();
  });

  async function askTutor(message = '') {
    if (!task) return;
    state.scaffoldLevel = Math.min(3, Math.max(1, state.scaffoldLevel + 1));
    if (message) {
      state.tutorMessages.push({ role: 'student', content: message });
    }
    state.tutorLoading = true;
    render();
    try {
      const res = await api(`/api/learners/${learner.id}/tutor`, {
        method: 'POST',
        body: {
          conceptGuid: task.concept_guid,
          itemId: task.item_id,
          misconceptionId: state.lastSubmission?.misconceptionId || task.targetMisconceptionId || null,
          locale: state.locale,
          scaffoldLevel: state.scaffoldLevel,
          message,
        },
      });
      state.tutorMessages.push({
        role: 'tutor',
        content: res.reply,
        provider: res.provider,
      });
    } finally {
      state.tutorLoading = false;
      render();
    }
  }

  document.getElementById('open-tutor-btn')?.addEventListener('click', () => askTutor(''));
  document.getElementById('tutor-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const inp = document.getElementById('tutor-input');
    const txt = inp?.value?.trim() || '';
    if (inp) inp.value = '';
    askTutor(txt);
  });
}

function bindDiagnosticEvents() {
  const learner = activeLearner();
  document.getElementById('start-diag-btn')?.addEventListener('click', async () => {
    const res = await api(`/api/learners/${learner.id}/diagnostic/start`, {
      method: 'POST',
      body: { maxItems: 8 },
    });
    state.diagSessionId = res.sessionId;
    state.diagProbe = res.nextProbe;
    state.diagSummary = null;
    state.diagLastResult = null;
    state.diagBacktrackTrace = [];
    state.diagSelectedKey = null;
    state.diagConfidence = 'unsure';
    render();
  });

  document.querySelectorAll('[data-dopt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.diagSelectedKey = btn.dataset.dopt;
      render();
    });
  });

  document.querySelectorAll('[data-dconf]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.diagConfidence = btn.dataset.dconf;
      render();
    });
  });

  document.getElementById('submit-diag-btn')?.addEventListener('click', async () => {
    if (!state.diagSessionId || !state.diagProbe || !state.diagSelectedKey) return;
    const res = await api(
      `/api/learners/${learner.id}/diagnostic/${state.diagSessionId}/answer`,
      {
        method: 'POST',
        body: {
          itemId: state.diagProbe.item.item_id,
          selectedKey: state.diagSelectedKey,
          confidence: state.diagConfidence,
        },
      }
    );
    state.diagLastResult = res.result;
    state.diagProbe = res.nextProbe;
    state.diagSummary = res.summary;
    state.diagBacktrackTrace = res.backtrackTrace || [];
    state.diagSelectedKey = null;
    state.diagConfidence = 'unsure';
    const [olmRes, planRes] = await Promise.all([
      api(`/api/learners/${learner.id}/olm`),
      api(`/api/learners/${learner.id}/plan/today`),
    ]);
    state.olm = olmRes;
    state.plan = planRes.plan;
    render();
  });
}

function bindAuditButtons() {
  const learner = activeLearner();
  document.querySelectorAll('[data-audit-concept]').forEach((el) => {
    el.addEventListener('click', async () => {
      const guid = el.dataset.auditConcept;
      state.evidenceDrawer = await api(
        `/api/learners/${learner.id}/concepts/${encodeURIComponent(guid)}/evidence`
      );
      renderEvidenceModal();
    });
  });
}

function bindOlmEvents() {
  document.querySelectorAll('[data-olm-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.olmFilter = btn.dataset.olmFilter;
      render();
    });
  });
  document.getElementById('olm-search')?.addEventListener('input', (e) => {
    state.olmSearch = e.target.value;
    render();
  });
  bindAuditButtons();
}

function bindGlossaryEvents() {
  document.getElementById('glossary-search')?.addEventListener('input', (e) => {
    state.glossaryQuery = e.target.value;
    render();
  });
}

bootstrap();
