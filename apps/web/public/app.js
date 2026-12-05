import { t, UI_STRINGS } from './i18n.js';
import { escapeHtml as esc, formatMathText as mathHtml } from './math_render.js';

const state = {
  locale: localStorage.getItem('k12_locale') || 'en-US',
  catalog: null,
  family: null,
  learners: [],
  activeLearnerId: null,
  authTab: 'register',
  authError: null,
  activeView: 'practice',
  // Practice Quest state
  plan: null,
  practiceIdx: 0,
  sessionStars: 0,
  selectedKey: null,
  confidence: 'unsure',
  scaffoldLevel: 0,
  questionStartedAt: Date.now(),
  lastSubmission: null,
  tutorMessages: [],
  tutorLoading: false,
  // Quick Check-Up state
  diagSessionId: null,
  diagProbe: null,
  diagLastResult: null,
  diagSummary: null,
  diagBacktrackTrace: [],
  diagSelectedKey: null,
  diagConfidence: 'unsure',
  // Skill Map & Parent Report
  olm: null,
  olmFilter: 'track',
  olmSearch: '',
  parentDigest: null,
  glossaryQuery: '',
  evidenceDrawer: null,
};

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

function conceptTitleByGuid(guid) {
  const found = (state.olm?.concepts || []).find((c) => c.guid === guid);
  if (found?.i18n) {
    return found.i18n[state.locale]?.title || found.i18n['en-US']?.title || guid;
  }
  return guid;
}

function memoryFreshnessLabel(retrievability, attempts) {
  const labels = UI_STRINGS[state.locale]?.freshnessLabels || UI_STRINGS['en-US'].freshnessLabels;
  if (!attempts || retrievability == null) return labels.new;
  if (retrievability >= 0.85) return labels.fresh;
  if (retrievability >= 0.65) return labels.refresh;
  return labels.rusty;
}

function formatRefreshInterval(days) {
  if (!days || days < 1) return t(state.locale, 'todayShort');
  const rounded = Math.max(1, Math.round(days));
  return `${rounded} ${t(state.locale, 'daysShort')}`;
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

function formatPublisher(raw) {
  const map = UI_STRINGS[state.locale]?.publisherNames || UI_STRINGS['en-US'].publisherNames || {};
  return map[raw] || raw || '';
}

function formatStepLabel(n, max) {
  const tpl = t(state.locale, 'stepFormat') || 'Question {n} of {max}';
  return tpl.replace('{n}', String(n)).replace('{max}', String(max));
}

function setLocale(loc) {
  state.locale = loc;
  localStorage.setItem('k12_locale', loc);
  document.documentElement.lang = loc;
  document.title = t(loc, 'pageTitle');
  document.querySelectorAll('.locale-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.locale === loc);
  });
  document.getElementById('brand-subtitle').textContent = t(loc, 'brandSubtitle');
  render();
}

async function bootstrap() {
  document.documentElement.lang = state.locale;
  document.title = t(state.locale, 'pageTitle');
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
  state.sessionStars = 0;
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
          `<option value="${esc(l.id)}" ${l.id === state.activeLearnerId ? 'selected' : ''}>${esc(l.nickname)} (${esc(l.grade)})</option>`
      )
      .join('');
    nav.classList.remove('hidden');
    const activeMiscs = state.olm?.kpis?.activeMisconceptions || 0;
    const tabs = [
      { id: 'practice', icon: '🎯', label: t(state.locale, 'navPractice'), badge: state.plan?.totalItems || '' },
      { id: 'diagnostic', icon: '🧭', label: t(state.locale, 'navDiagnostic'), badge: '' },
      { id: 'vault', icon: '📓', label: t(state.locale, 'navVault'), badge: activeMiscs > 0 ? activeMiscs : '' },
      { id: 'olm', icon: '🌳', label: t(state.locale, 'navOlm'), badge: `${state.olm?.kpis?.examReadinessScore ?? 0}%` },
      { id: 'parent', icon: '👨‍👩‍👧', label: t(state.locale, 'navParent'), badge: '' },
      { id: 'profile', icon: '⚙️', label: t(state.locale, 'navSettings'), badge: '' },
    ];
    nav.innerHTML = tabs
      .map(
        (tb) =>
          `<button class="nav-tab ${state.activeView === tb.id ? 'active' : ''}" data-view="${tb.id}">${tb.icon} ${esc(tb.label)}${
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
  const features = UI_STRINGS[state.locale]?.heroFeatures || UI_STRINGS['en-US'].heroFeatures;
  const ph = UI_STRINGS[state.locale]?.placeholders || UI_STRINGS['en-US'].placeholders;
  return `
    <div class="auth-layout">
      <div class="hero-panel">
        <span class="badge" style="background:rgba(255,255,255,0.2); color:#fff;">${esc(t(state.locale, 'heroBadge'))}</span>
        <h1>${esc(t(state.locale, 'heroTitle'))}</h1>
        <p>${esc(t(state.locale, 'heroDesc'))}</p>
        <ul class="feature-list">
          ${features.map((f) => `<li>${esc(f)}</li>`).join('')}
        </ul>
        <div style="margin-top:24px; padding-top:18px; border-top:1px solid rgba(255,255,255,0.22);">
          <button id="demo-pilot-btn" class="btn" style="background:#fff; color:#2740a8; font-weight:800; width:100%;">
            🚀 ${esc(t(state.locale, 'btnBisvDemo'))}
          </button>
          <p style="font-size:13px; opacity:0.88; margin:8px 0 0;">${esc(t(state.locale, 'demoNote'))}</p>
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
                   <input type="text" id="auth-parent-name" placeholder="${esc(ph.parentName)}" required />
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
  const regions = UI_STRINGS[state.locale]?.regionOptions || UI_STRINGS['en-US'].regionOptions;
  const gradeGroups = UI_STRINGS[state.locale]?.gradeGroups || UI_STRINGS['en-US'].gradeGroups;
  const ph = UI_STRINGS[state.locale]?.placeholders || UI_STRINGS['en-US'].placeholders;
  const curGrade = existing?.grade || 'G7';

  return `
    <div class="card" style="max-width:860px; margin:0 auto;">
      <h2 style="margin-top:0;">✨ ${esc(t(state.locale, 'onboardingTitle'))}</h2>
      <p class="muted">${esc(t(state.locale, 'onboardingDesc'))}</p>
      <form id="learner-form">
        <div class="grid-2">
          <div class="form-group">
            <label class="field-label">${esc(t(state.locale, 'nicknameLabel'))}</label>
            <input type="text" id="lf-nickname" value="${esc(existing?.nickname || '')}" placeholder="${esc(ph.nickname)}" required />
          </div>
          <div class="form-group">
            <label class="field-label">${esc(t(state.locale, 'regionLabel'))}</label>
            <select id="lf-region">
              <option value="US" ${(existing?.region || 'US') === 'US' ? 'selected' : ''}>${esc(regions.US)}</option>
              <option value="CN" ${existing?.region === 'CN' ? 'selected' : ''}>${esc(regions.CN)}</option>
              <option value="HK" ${existing?.region === 'HK' ? 'selected' : ''}>${esc(regions.HK)}</option>
            </select>
          </div>
          <div class="form-group">
            <label class="field-label">${esc(t(state.locale, 'gradeLabel'))}</label>
            <select id="lf-grade">
              <optgroup label="${esc(gradeGroups.usCn)}">
                ${['K', 'G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10', 'G11', 'G12']
                  .map((g) => `<option value="${g}" ${curGrade === g ? 'selected' : ''}>${g}</option>`)
                  .join('')}
              </optgroup>
              <optgroup label="${esc(gradeGroups.hkPrimary)}">
                ${['P1', 'P2', 'P3', 'P4', 'P5', 'P6']
                  .map((g) => `<option value="${g}" ${curGrade === g ? 'selected' : ''}>${g}</option>`)
                  .join('')}
              </optgroup>
              <optgroup label="${esc(gradeGroups.hkSecondary)}">
                ${['S1', 'S2', 'S3', 'S4', 'S5', 'S6']
                  .map((g) => `<option value="${g}" ${curGrade === g ? 'selected' : ''}>${g}</option>`)
                  .join('')}
              </optgroup>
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
            <input type="text" id="lf-exam-label" value="${esc(existing?.examLabel || '')}" placeholder="${esc(ph.examLabel)}" />
          </div>
          <div class="form-group">
            <label class="field-label">${esc(t(state.locale, 'examDateLabel'))}</label>
            <input type="date" id="lf-exam-date" value="${esc(existing?.examDate || '')}" />
          </div>
          <div class="form-group">
            <label class="field-label">${esc(t(state.locale, 'subjectsLabel'))}</label>
            <div class="flex-gap" style="padding-top:6px;">
              <span class="badge badge-green">${esc(t(state.locale, 'subjectMathActive'))}</span>
              <span class="badge badge-gray">${esc(t(state.locale, 'subjectSoon'))}</span>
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
                  <div style="font-weight:700;">${esc(locText(tr.i18n_name))}</div>
                  <div class="muted" style="font-size:11.5px;">${esc(formatPublisher(tr.publisher))}</div>
                </div>
              </label>`
              )
              .join('')}
          </div>
        </div>

        <button type="submit" class="btn btn-accent">${esc(t(state.locale, 'btnSaveLearner'))}</button>
      </form>
    </div>
  `;
}

function renderKpiStrip() {
  const kpis = state.olm?.kpis || {};
  const learner = activeLearner();
  const pending = kpis.pendingClearanceMisconceptions ?? 0;
  const cleared = kpis.clearedMisconceptions ?? 0;
  return `
    <div class="grid-4">
      <div class="kpi-card">
        <div class="kpi-label">🌟 ${esc(t(state.locale, 'kpiReadiness'))}</div>
        <div class="kpi-val" style="color:var(--primary);">${kpis.examReadinessScore ?? 0}%</div>
        <div class="kpi-sub">${esc(learner?.examLabel || '')} ${learner?.examDate ? `· ${esc(learner.examDate)}` : ''}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">🏆 ${esc(t(state.locale, 'kpiMastered'))}</div>
        <div class="kpi-val" style="color:var(--teal);">${kpis.trackMasteredCount ?? 0} / ${kpis.trackTotalConcepts ?? 0}</div>
        <div class="kpi-sub">${esc(t(state.locale, 'kpiMasteredSub'))}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">📓 ${esc(t(state.locale, 'kpiTraps'))}</div>
        <div class="kpi-val" style="color:${(kpis.activeMisconceptions || 0) > 0 ? 'var(--warning)' : 'var(--success)'};">${kpis.activeMisconceptions ?? 0} ${esc(t(state.locale, 'kpiTrapsActive'))}</div>
        <div class="kpi-sub">${pending} ${esc(t(state.locale, 'waitingCheckShort'))} · ${cleared} ${esc(t(state.locale, 'clearedShort'))}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">🧭 ${esc(t(state.locale, 'kpiFocus'))}</div>
        <div class="kpi-val">${kpis.calibrationAccuracyPct != null ? `${kpis.calibrationAccuracyPct}%` : '—'}</div>
        <div class="kpi-sub">${state.olm?.totalEvents ?? 0} ${esc(t(state.locale, 'kpiFocusSub'))}</div>
      </div>
    </div>
  `;
}

function renderPracticeView() {
  const plan = state.plan;
  const queue = plan?.queue || [];
  const task = queue[state.practiceIdx];
  const reasonLabels = UI_STRINGS[state.locale]?.reasonLabels || UI_STRINGS['en-US'].reasonLabels;
  const clueStages = UI_STRINGS[state.locale]?.clueStages || UI_STRINGS['en-US'].clueStages;

  if (!task) {
    return `
      ${renderKpiStrip()}
      <div class="card" style="text-align:center; padding:48px;">
        <div style="font-size:48px;">🎉</div>
        <h2 style="margin:8px 0;">${esc(t(state.locale, 'questDoneTitle'))}</h2>
        <p class="muted" style="max-width:480px; margin:0 auto 20px;">${esc(t(state.locale, 'questDoneDesc'))}</p>
        <button id="refresh-plan-btn" class="btn btn-accent">✨ ${esc(t(state.locale, 'questMoreBtn'))}</button>
      </div>
    `;
  }

  const sub = state.lastSubmission;
  const conceptTitle =
    task.concept?.i18n?.[state.locale]?.title || task.concept?.i18n?.['en-US']?.title || '';
  const progressPct = Math.round(((state.practiceIdx + (sub ? 1 : 0)) / Math.max(1, queue.length)) * 100);
  const currentClueBadge = clueStages[Math.min(3, Math.max(1, state.scaffoldLevel || 1))];

  return `
    ${renderKpiStrip()}
    <div class="practice-layout">
      <div class="card">
        <div class="flex-between">
          <div class="flex-gap">
            <span class="badge badge-purple">${esc(reasonLabels[task.reason] || task.reason)}</span>
            ${plan.examSprintActive ? `<span class="badge badge-amber">${esc(t(state.locale, 'examWarmupPill'))}</span>` : ''}
            ${task.isDelayedVariant ? `<span class="badge badge-green">${esc(t(state.locale, 'sevenDayPill'))}</span>` : ''}
          </div>
          <span class="badge badge-teal">⭐ ${state.sessionStars} · ${state.practiceIdx + 1} / ${queue.length}</span>
        </div>

        <div class="quest-bar-wrap">
          <div class="quest-bar"><div class="quest-bar-fill" style="width:${progressPct}%;"></div></div>
        </div>

        <div style="font-size:14px; font-weight:700; color:var(--primary);">
          📖 ${mathHtml(conceptTitle)}
        </div>

        <div class="stem-box">${mathHtml(locText(task.item.i18n_stem))}</div>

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
                  <span>${mathHtml(opt.content)}</span>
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
            <button id="open-tutor-btn" class="btn">💡 ${esc(t(state.locale, 'btnAskTutor'))}</button>
            <button id="submit-practice-btn" class="btn btn-primary" ${!state.selectedKey ? 'disabled' : ''}>${esc(t(state.locale, 'btnSubmitAnswer'))}</button>
          </div>
        `
            : `
          <div class="feedback-banner ${sub.correct ? 'ok' : 'err'}">
            <div style="font-weight:800; font-size:15.5px; margin-bottom:6px;">
              ${esc(sub.correct ? t(state.locale, 'correctHeadline') : t(state.locale, 'wrongHeadline'))}
            </div>
            <div>${mathHtml(bilingualText(sub.targetedFeedback))}</div>
            <div class="flex-gap" style="margin-top:12px;">
              ${
                sub.correct && sub.bkt.masteryAfter > sub.bkt.masteryBefore
                  ? `<span class="badge badge-green">📈 ${esc(t(state.locale, 'masteryStepUp'))} +${Math.max(1, Math.round((sub.bkt.masteryAfter - sub.bkt.masteryBefore) * 100))}%</span>`
                  : ''
              }
              <span class="badge badge-blue">🗓️ ${esc(t(state.locale, 'nextRefreshLabel'))}: ${esc(formatRefreshInterval(sub.fsrs.intervalDays))}</span>
            </div>
            ${
              sub.implicitCredits?.length
                ? `<div class="muted" style="margin-top:8px; color:var(--teal); font-weight:600;">🌱 ${esc(t(state.locale, 'bonusFoundationCredit'))}</div>`
                : ''
            }
            ${
              sub.bkt.hypercorrectionAlert
                ? `<div class="cheer-banner"><strong>✨ ${esc(t(state.locale, 'superMemoryTitle'))}</strong><br/>${esc(t(state.locale, 'superMemoryDesc'))}</div>`
                : ''
            }
          </div>
          ${
            !sub.correct
              ? `<div class="form-group" style="margin-top:14px;">
                   <label class="field-label">${esc(t(state.locale, 'selfExplainLabel'))}</label>
                   <input type="text" id="self-explain-input" placeholder="${esc(t(state.locale, 'selfExplainPlaceholder'))}" />
                 </div>`
              : ''
          }
          <div class="flex-between" style="margin-top:16px;">
            <button id="open-tutor-btn" class="btn">🤖 ${esc(t(state.locale, 'btnAskTutor'))}</button>
            <button id="next-practice-btn" class="btn btn-accent">${esc(t(state.locale, 'btnNextQuestion'))}</button>
          </div>
        `
        }
      </div>

      <!-- Right Column: Friendly Study Coach + Today's Quest List -->
      <div>
        <div class="card tutor-box">
          <div class="flex-between">
            <div>
              <div style="font-weight:800; font-size:15px;">🤖 ${esc(t(state.locale, 'coachTitle'))}</div>
              <div class="muted" style="font-size:12px;">${esc(t(state.locale, 'coachSubtitle'))}</div>
            </div>
            ${state.scaffoldLevel > 0 ? `<span class="badge badge-purple">${esc(currentClueBadge)}</span>` : ''}
          </div>
          <div class="tutor-messages" id="tutor-messages">
            ${
              state.tutorMessages.length
                ? state.tutorMessages
                    .map((m) => `<div class="chat-msg ${m.role}">${mathHtml(m.content)}</div>`)
                    .join('')
                : `<div class="muted" style="text-align:center; padding:20px 10px;">${esc(t(state.locale, 'coachEmpty'))}</div>`
            }
          </div>
          <form id="tutor-form" class="flex-gap">
            <input type="text" id="tutor-input" placeholder="${esc(t(state.locale, 'coachPlaceholder'))}" style="flex:1;" />
            <button type="submit" class="btn btn-accent btn-sm" ${state.tutorLoading ? 'disabled' : ''}>${esc(t(state.locale, 'coachSend'))}</button>
          </form>
        </div>

        <div class="card" style="margin-top:14px;">
          <div style="font-weight:800; font-size:14px; margin-bottom:10px;">🗺️ ${esc(t(state.locale, 'upNextListTitle'))}</div>
          ${queue
            .map((q, i) => {
              const title = q.concept?.i18n?.[state.locale]?.title || q.concept?.i18n?.['en-US']?.title || '';
              const done = i < state.practiceIdx;
              const current = i === state.practiceIdx;
              return `
                <div class="flex-between" style="padding:7px 0; border-bottom:1px solid var(--border); font-size:13px; ${current ? 'font-weight:800; color:var(--primary);' : done ? 'opacity:0.55;' : ''}">
                  <span>${done ? '✅' : current ? '👉' : `${i + 1}.`} ${mathHtml(title)}</span>
                  <span class="badge badge-gray" style="font-size:11px;">${esc(reasonLabels[q.reason] || q.reason)}</span>
                </div>`;
            })
            .join('')}
        </div>
      </div>
    </div>
  `;
}

function renderDiagnosticView() {
  const probe = state.diagProbe;
  const summary = state.diagSummary;
  const stepPct = probe ? Math.round(((probe.step - 1) / Math.max(1, probe.maxSteps)) * 100) : 0;

  return `
    <div class="card">
      <div class="flex-between">
        <div>
          <h2 style="margin:0 0 4px;">🧭 ${esc(t(state.locale, 'diagTitle'))}</h2>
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
            <span class="badge badge-blue">${esc(formatStepLabel(probe.step, probe.maxSteps))}</span>
            <span style="font-weight:700; font-size:13.5px; color:var(--primary);">📖 ${mathHtml(probe.concept?.i18n?.[state.locale]?.title || probe.concept?.i18n?.['en-US']?.title || '')}</span>
          </div>
          <div class="quest-bar-wrap">
            <div class="quest-bar"><div class="quest-bar-fill" style="width:${stepPct}%;"></div></div>
          </div>
          ${probe.isBacktrack ? `<div class="cheer-banner" style="margin-top:0; margin-bottom:10px;">🔎 ${esc(t(state.locale, 'diagStepCheckNote'))}</div>` : ''}
          <div class="stem-box">${mathHtml(locText(probe.item.i18n_stem))}</div>
          <div class="options-list">
            ${probe.item.options
              .map(
                (o) => `
              <button class="option-btn ${state.diagSelectedKey === o.key ? 'selected' : ''}" data-dopt="${esc(o.key)}">
                <span class="option-key">${esc(o.key)}</span>
                <span>${mathHtml(o.content)}</span>
              </button>`
              )
              .join('')}
          </div>
          <div style="margin-top:16px;">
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
            <button id="submit-diag-btn" class="btn btn-primary" ${!state.diagSelectedKey ? 'disabled' : ''}>${esc(t(state.locale, 'diagSubmitBtn'))}</button>
          </div>
        </div>

        <div class="card">
          <h3 style="margin-top:0;">✨ ${esc(t(state.locale, 'diagTrailTitle'))}</h3>
          ${
            state.diagLastResult
              ? `<div class="feedback-banner ${state.diagLastResult.correct ? 'ok' : 'err'}" style="margin-top:0; margin-bottom:12px;">
                  <strong>${esc(state.diagLastResult.correct ? t(state.locale, 'correctHeadline') : t(state.locale, 'wrongHeadline'))}</strong><br/>
                  <span style="font-size:13.5px;">${mathHtml(bilingualText(state.diagLastResult.targeted_feedback))}</span>
                </div>`
              : ''
          }
          ${
            state.diagBacktrackTrace.length
              ? state.diagBacktrackTrace
                  .map(
                    (b) => `
                  <div style="padding:10px 12px; border-left:3px solid var(--teal); background:var(--surface-alt); border-radius:8px; margin-bottom:8px; font-size:13px;">
                    <strong>${mathHtml(conceptTitleByGuid(b.from_concept))}</strong> → <strong>${mathHtml(conceptTitleByGuid(b.backtracked_to))}</strong>
                  </div>`
                  )
                  .join('')
              : `<p class="muted">${esc(t(state.locale, 'diagTrailEmpty'))}</p>`
          }
        </div>
      </div>`
        : ''
    }

    ${
      summary
        ? `
      <div class="card" style="margin-top:16px;">
        <h3 style="margin-top:0;">${esc(t(state.locale, 'diagReportTitle'))}</h3>
        <div class="grid-4">
          <div class="kpi-card"><div class="kpi-label">${esc(t(state.locale, 'diagAccuracy'))}</div><div class="kpi-val">${summary.accuracyPct}%</div><div class="kpi-sub">${summary.correctCount} / ${summary.totalQuestions}</div></div>
          <div class="kpi-card"><div class="kpi-label">${esc(t(state.locale, 'diagSkippedEasy'))}</div><div class="kpi-val" style="color:var(--success);">${summary.inferredReadyConcepts.length}</div></div>
          <div class="kpi-card"><div class="kpi-label">${esc(t(state.locale, 'diagToPractice'))}</div><div class="kpi-val" style="color:var(--warning);">${summary.rootGaps.length}</div></div>
          <div class="kpi-card"><div class="kpi-label">${esc(t(state.locale, 'diagTrapsFound'))}</div><div class="kpi-val" style="color:var(--primary);">${summary.detectedMisconceptions.length}</div></div>
        </div>
        ${
          summary.rootGaps.length
            ? `<h4>${esc(t(state.locale, 'diagToPractice'))}</h4><ul>${summary.rootGaps.map((g) => `<li style="margin-bottom:6px;"><strong>${mathHtml(conceptTitleByGuid(g))}</strong></li>`).join('')}</ul>`
            : `<p class="badge badge-green">🎉 ${esc(t(state.locale, 'diagAllGood'))}</p>`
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
      <h2 style="margin:0 0 6px;">📓 ${esc(t(state.locale, 'vaultTitle'))}</h2>
      <p class="muted" style="margin:0;">${esc(t(state.locale, 'vaultDesc'))}</p>
    </div>

    ${
      !vault.length
        ? `<div class="card" style="text-align:center; padding:42px;"><div style="font-size:38px;">🌟</div><p class="muted">${esc(t(state.locale, 'vaultEmpty'))}</p></div>`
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
                const topicTitle = v.concept_i18n?.[state.locale]?.title || v.concept_i18n?.['en-US']?.title || '';
                return `
                  <div class="card" style="margin:0;">
                    <div class="flex-between">
                      <span style="font-weight:700; font-size:13px; color:var(--primary);">📖 ${mathHtml(topicTitle)}</span>
                      ${statusBadge}
                    </div>
                    <h4 style="margin:8px 0 6px; line-height:1.5;">${mathHtml(locText(m?.i18n_label) || '')}</h4>
                    <div class="muted" style="margin-bottom:10px;">
                      ${esc(t(state.locale, 'timesSeen'))} ${v.trigger_count} ${esc(t(state.locale, 'timesUnit'))}
                    </div>
                    ${
                      m
                        ? `<div style="background:var(--danger-soft); padding:9px 12px; border-radius:10px; font-size:13.5px; margin-bottom:7px; line-height:1.65;">
                             <strong>✗ ${esc(t(state.locale, 'trapLabel'))}:</strong> ${mathHtml(m.wrong_example)}
                           </div>
                           <div style="background:var(--success-soft); padding:9px 12px; border-radius:10px; font-size:13.5px; margin-bottom:9px; line-height:1.65;">
                             <strong>✓ ${esc(t(state.locale, 'fixLabel'))}:</strong> ${mathHtml(m.right_example)}
                           </div>`
                        : ''
                    }
                    ${
                      v.clearance_eligible_at_iso && v.status === 'pending_clearance'
                        ? `<div class="muted" style="font-size:12.5px;">🗓️ ${esc(t(state.locale, 'readyOn'))}: ${esc(v.clearance_eligible_at_iso.slice(0, 10))}</div>`
                        : ''
                    }
                    <div style="margin-top:10px;">
                      <button class="btn btn-sm" data-audit-concept="${esc(v.concept_guid)}">🌱 ${esc(t(state.locale, 'viewHistoryBtn'))}</button>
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
  const statusLabels = UI_STRINGS[state.locale]?.statusLabels || UI_STRINGS['en-US'].statusLabels;
  const domainNames = UI_STRINGS[state.locale]?.domainNames || UI_STRINGS['en-US'].domainNames;

  let concepts = olm.concepts || [];
  if (state.olmFilter === 'track') concepts = concepts.filter((c) => c.inTrack || c.attempts > 0);
  else if (state.olmFilter === 'mastered') concepts = concepts.filter((c) => c.status === 'mastered');
  else if (state.olmFilter === 'needs_review') concepts = concepts.filter((c) => c.status === 'needs_review');
  else if (state.olmFilter === 'gap') concepts = concepts.filter((c) => c.status === 'gap');

  if (state.olmSearch.trim()) {
    const q = state.olmSearch.trim().toLowerCase();
    concepts = concepts.filter((c) => JSON.stringify(c.i18n).toLowerCase().includes(q));
  }

  return `
    ${renderKpiStrip()}
    <div class="grid-2" style="margin-bottom:16px;">
      <div class="card" style="margin:0;">
        <h3 style="margin-top:0;">📊 ${esc(t(state.locale, 'domainOverviewTitle'))}</h3>
        ${(olm.domains || [])
          .map(
            (d) => `
          <div style="margin-bottom:11px;">
            <div class="flex-between" style="font-size:13.5px;">
              <strong>${esc(domainNames[d.domain] || d.domain)}</strong>
              <span>${d.avgMasteryPct}% · ${d.mastered}/${d.count} ★</span>
            </div>
            <div class="progress-track"><div class="progress-fill" style="width:${d.avgMasteryPct}%;"></div></div>
          </div>`
          )
          .join('')}
      </div>

      <div class="card" style="margin:0;">
        <h3 style="margin-top:0;">🎯 ${esc(t(state.locale, 'habitsTitle'))}</h3>
        <div class="grid-2" style="gap:10px;">
          <div style="background:var(--success-soft); padding:11px; border-radius:12px;">
            <div class="muted">${esc(t(state.locale, 'habitSureRight'))}</div>
            <div style="font-size:23px; font-weight:800; color:var(--success);">${cal.confident_right || 0}</div>
          </div>
          <div style="background:var(--purple-soft); padding:11px; border-radius:12px;">
            <div class="muted">${esc(t(state.locale, 'habitSureWrong'))}</div>
            <div style="font-size:23px; font-weight:800; color:var(--purple);">${cal.confident_wrong || 0}</div>
          </div>
          <div style="background:var(--warning-soft); padding:11px; border-radius:12px;">
            <div class="muted">${esc(t(state.locale, 'habitUnsureRight'))}</div>
            <div style="font-size:23px; font-weight:800; color:var(--warning);">${cal.unsure_right || 0}</div>
          </div>
          <div style="background:var(--surface-alt); padding:11px; border-radius:12px;">
            <div class="muted">${esc(t(state.locale, 'habitUnsureWrong'))}</div>
            <div style="font-size:23px; font-weight:800;">${cal.unsure_wrong || 0}</div>
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="flex-between">
        <h3 style="margin:0;">🌳 ${esc(t(state.locale, 'olmTitle'))}</h3>
        <input type="text" id="olm-search" value="${esc(state.olmSearch)}" placeholder="${esc(t(state.locale, 'searchTopicsPlaceholder'))}" style="width:240px;" />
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
            const pct = c.attempts > 0 ? Math.round(c.mastery * 100) : 0;
            const badgeCls =
              c.status === 'mastered'
                ? 'badge-green'
                : c.status === 'gap'
                  ? 'badge-red'
                  : c.status === 'needs_review'
                    ? 'badge-amber'
                    : c.status === 'in_progress'
                      ? 'badge-blue'
                      : 'badge-gray';
            const freshness = memoryFreshnessLabel(c.retrievabilityNow, c.attempts);
            const title = c.i18n?.[state.locale]?.title || c.i18n?.['en-US']?.title || '';
            return `
              <div class="concept-tile" data-audit-concept="${esc(c.guid)}">
                <div class="flex-between">
                  <span class="badge ${badgeCls}">${esc(statusLabels[c.status] || c.status)}</span>
                  <span class="muted" style="font-size:11.5px;">${esc(domainNames[c.domain] || c.domain)}</span>
                </div>
                <div style="font-weight:700; font-size:14.5px; margin-top:8px; line-height:1.45;">${mathHtml(title)}</div>
                <div class="progress-track"><div class="progress-fill ${esc(c.status)}" style="width:${pct}%;"></div></div>
                <div class="flex-between muted" style="font-size:12px; margin-top:7px;">
                  <span>${c.attempts > 0 ? `${pct}%` : '—'}</span>
                  <span>${esc(freshness)}</span>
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
  const cols = UI_STRINGS[state.locale]?.glossaryCols || UI_STRINGS['en-US'].glossaryCols;
  const q = state.glossaryQuery.trim().toLowerCase();
  const filteredGlossary = q
    ? glossary.filter((g) => JSON.stringify(g).toLowerCase().includes(q))
    : glossary;

  return `
    <div class="card">
      <h2 style="margin-top:0;">👨‍👩‍👧 ${esc(t(state.locale, 'parentDigestTitle'))}</h2>
      ${
        digest
          ? `
        <div class="grid-4">
          <div class="kpi-card"><div class="kpi-label">${esc(t(state.locale, 'parentActiveDays'))}</div><div class="kpi-val">${digest.weeklyStats.activeDays} / 7</div></div>
          <div class="kpi-card"><div class="kpi-label">${esc(t(state.locale, 'parentQuestions'))}</div><div class="kpi-val">${digest.weeklyStats.totalAttempts}</div><div class="kpi-sub">~${digest.weeklyStats.estimatedMinutes} ${esc(t(state.locale, 'parentMinutes'))}</div></div>
          <div class="kpi-card"><div class="kpi-label">${esc(t(state.locale, 'parentAccuracy'))}</div><div class="kpi-val">${digest.weeklyStats.accuracyPct != null ? `${digest.weeklyStats.accuracyPct}%` : '—'}</div></div>
          <div class="kpi-card"><div class="kpi-label">${esc(t(state.locale, 'parentCleared'))}</div><div class="kpi-val" style="color:var(--success);">${digest.kpis?.clearedMisconceptions ?? 0}</div></div>
        </div>
        <h4>${esc(t(state.locale, 'parentFocusTitle'))}</h4>
        ${
          digest.topActiveMisconceptions.length
            ? digest.topActiveMisconceptions
                .map(
                  (m) => `
                <div style="padding:14px; border:1px solid var(--border); border-radius:12px; margin-bottom:10px; line-height:1.65;">
                  <div class="flex-between">
                    <strong>${mathHtml(locText(m.label))}</strong>
                    <span class="badge badge-amber">${esc(t(state.locale, 'timesSeen'))} ${m.trigger_count} ${esc(t(state.locale, 'timesUnit'))}</span>
                  </div>
                  <div style="margin-top:6px; font-size:13.5px;">
                    <span style="color:var(--danger);">✗ ${mathHtml(m.wrong_example)}</span>
                    &nbsp;&nbsp;→&nbsp;&nbsp;
                    <span style="color:var(--success);">✓ ${mathHtml(m.right_example)}</span>
                  </div>
                  ${
                    m.socratic_probe
                      ? `<div class="muted" style="margin-top:6px;">💬 <strong>${esc(t(state.locale, 'parentTipPrefix'))}</strong> ${mathHtml(bilingualText(m.socratic_probe))}</div>`
                      : ''
                  }
                </div>`
                )
                .join('')
            : `<p class="badge badge-green">🌟 ${esc(t(state.locale, 'parentNoTraps'))}</p>`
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
              <th>${esc(cols.zhHans)}</th>
              <th>${esc(cols.zhHantHk)}</th>
              <th>${esc(cols.enUs)}</th>
              <th>${esc(cols.enHk)}</th>
            </tr>
          </thead>
          <tbody>
            ${filteredGlossary
              .map(
                (g) => `
              <tr>
                <td>${mathHtml(g['zh-Hans'])}</td>
                <td><strong>${mathHtml(g['zh-Hant-HK'])}</strong></td>
                <td>${mathHtml(g['en-US'])}</td>
                <td>${mathHtml(g['en-HK'])}</td>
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
  const title = c.i18n?.[state.locale]?.title || c.i18n?.['en-US']?.title || '';
  const summary = c.i18n?.[state.locale]?.summary || c.i18n?.['en-US']?.summary || '';
  const masteryPct = st.attempts > 0 ? Math.round(st.mastery * 100) : 0;
  const freshness = memoryFreshnessLabel(st.retrievabilityNow, st.attempts);

  root.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="drawer">
        <div class="flex-between">
          <h3 style="margin:0;">🌱 ${esc(t(state.locale, 'drawerTitle'))}</h3>
          <button id="close-drawer-btn" class="btn btn-sm">✕ ${esc(t(state.locale, 'drawerClose'))}</button>
        </div>
        <h2 style="margin:12px 0 6px; line-height:1.4;">${mathHtml(title)}</h2>
        <p style="font-size:14.5px; color:var(--muted); line-height:1.65;">${mathHtml(summary)}</p>

        <div class="grid-2" style="gap:10px; margin-bottom:16px;">
          <div class="kpi-card">
            <div class="kpi-label">${esc(t(state.locale, 'drawerMastery'))}</div>
            <div class="kpi-val" style="color:var(--primary);">${st.attempts > 0 ? `${masteryPct}%` : '—'}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">${esc(t(state.locale, 'drawerFreshness'))}</div>
            <div style="font-size:16px; font-weight:700; margin-top:8px;">${esc(freshness)}</div>
          </div>
        </div>

        <h4>🧱 ${esc(t(state.locale, 'drawerFoundations'))}</h4>
        ${
          ev.prerequisites.length
            ? `<div class="flex-gap" style="margin-bottom:14px;">${ev.prerequisites
                .map(
                  (p) =>
                    `<button class="btn btn-sm" data-drawer-jump="${esc(p.target_guid)}">← ${mathHtml(p.title?.[state.locale]?.title || p.title?.['en-US']?.title || '')}</button>`
                )
                .join('')}</div>`
            : `<p class="muted">${esc(t(state.locale, 'drawerFoundationsNone'))}</p>`
        }

        ${
          ev.dependents?.length
            ? `<h4>🚀 ${esc(t(state.locale, 'drawerUnlocks'))}</h4>
               <div class="flex-gap" style="margin-bottom:14px;">${ev.dependents
                 .slice(0, 6)
                 .map(
                   (d) =>
                     `<button class="btn btn-sm" data-drawer-jump="${esc(d.guid)}">→ ${mathHtml(d.title?.[state.locale]?.title || d.title?.['en-US']?.title || '')}</button>`
                 )
                 .join('')}</div>`
            : ''
        }

        <h4>🗓️ ${esc(t(state.locale, 'drawerHistory'))}</h4>
        ${
          ev.evidenceEvents.length
            ? ev.evidenceEvents
                .slice()
                .reverse()
                .map(
                  (e) => `
                <div style="border:1px solid var(--border); border-radius:12px; padding:11px 13px; margin-bottom:9px; font-size:13.5px;">
                  <div class="flex-between">
                    <strong>${e.correct ? '✅ ' + esc(t(state.locale, 'historyCorrect')) : '💡 ' + esc(t(state.locale, 'historyTricky'))}</strong>
                    <span class="muted">${esc(e.timestampIso.slice(0, 10))}</span>
                  </div>
                  ${e.selfExplanation ? `<div style="margin-top:6px; font-style:italic; color:var(--primary);">${esc(t(state.locale, 'drawerNotePrefix'))} "${mathHtml(e.selfExplanation)}"</div>` : ''}
                </div>`
                )
                .join('')
            : `<p class="muted">${esc(t(state.locale, 'drawerHistoryEmpty'))}</p>`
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
  root.querySelectorAll('[data-drawer-jump]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const learner = activeLearner();
      const guid = btn.dataset.drawerJump;
      state.evidenceDrawer = await api(
        `/api/learners/${learner.id}/concepts/${encodeURIComponent(guid)}/evidence`
      );
      renderEvidenceModal();
    });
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
    if (res.correct) state.sessionStars += 1;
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
      state.tutorMessages.push({ role: 'tutor', content: res.reply });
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
