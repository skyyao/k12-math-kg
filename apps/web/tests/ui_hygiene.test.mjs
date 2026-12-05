import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { UI_STRINGS } from '../public/i18n.js';
import { loadKnowledgeGraph } from '../../../packages/learning-engine/src/index.mjs';
import { generateSocraticReply } from '../src/tutor.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const CJK_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/;

const FORBIDDEN_USER_JARGON = [
  /\bP\(L\)/,
  /\bR\(t\)/,
  /\bS=\d/,
  /\bBKT\b/,
  /\bFSRS\b/,
  /\bKST\b/,
  /\bOLM\b/,
  /\bIRT\b/,
  /\bZPD\b/,
  /\bRohrer\b/i,
  /\bHypercorrection\b/i,
  /\bScaffold\s*L/i,
  /\bM-MATH-/,
  /\bcore\.math\./,
  /\bencompassing_weight\b/,
  /\bEvidence IDs\b/i,
  /\bCOPPA\b/,
  /\bPilot #0\b/,
];

function flattenStrings(obj, prefix = '') {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, flattenStrings(v, key));
    } else {
      out[key] = v;
    }
  }
  return out;
}

describe('Student & Parent UI Hygiene (Zero Internal Jargon)', () => {
  it('contains zero internal algorithm or engineering jargon across all 4 locales in i18n.js', () => {
    const violations = [];
    for (const [locale, dict] of Object.entries(UI_STRINGS)) {
      const textBlob = JSON.stringify(dict);
      for (const rx of FORBIDDEN_USER_JARGON) {
        if (rx.test(textBlob)) {
          violations.push(`${locale}: matched ${rx}`);
        }
      }
    }
    assert.equal(violations.length, 0, `Jargon leaked into i18n.js:\n${violations.join('\n')}`);
  });

  it('contains zero leaked internal model notation or hardcoded Chinese in index.html or app.js', () => {
    const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
    const violations = [];
    for (const rx of [
      /\bP\(L\)/,
      /\bR\(t\)/,
      /\bS=\$\{/,
      /\}\s*ev\b/,
      /\b0\s+ev\b/,
      /\bBKT\b/,
      /\bFSRS\b/,
      /\bKST\b/,
      /\bScaffold L/,
      /\bEvidence IDs\b/,
      /<code>\$\{esc\([^)]*guid/,
    ]) {
      if (rx.test(html)) violations.push(`index.html matched ${rx}`);
      if (rx.test(appJs)) violations.push(`app.js matched ${rx}`);
    }
    if (CJK_RE.test(appJs)) {
      violations.push('app.js contains hardcoded CJK text (must live in i18n.js)');
    }
    assert.equal(violations.length, 0, `Internal UI leak detected:\n${violations.join('\n')}`);
  });

  it('never leaks raw M-MATH-*, core.math.*, or Markdown ** in Socratic Coach replies across all 4 locales & clue levels', async () => {
    const kg = loadKnowledgeGraph();
    for (const locale of ['en-US', 'zh-Hans', 'zh-Hant-HK', 'en-HK']) {
      for (const level of [1, 2, 3]) {
        const res = await generateSocraticReply({
          kg,
          conceptGuid: 'core.math.alg.linear_inequalities_sign_flip',
          itemId: 'ITEM-MATH-INEQ-001',
          misconceptionId: 'M-MATH-INEQ-01',
          locale,
          grade: 'G7',
          scaffoldLevel: level,
          studentMessage: 'Why did I get this wrong?',
        });
        assert.ok(!res.reply.includes('M-MATH-'), `Raw misconception ID leaked in ${locale} L${level}: ${res.reply}`);
        assert.ok(!res.reply.includes('core.math.'), `Raw concept GUID leaked in ${locale} L${level}: ${res.reply}`);
        assert.ok(!res.reply.includes('**'), `Raw Markdown ** leaked in ${locale} L${level}: ${res.reply}`);
        assert.ok(!/\b(BKT|FSRS|KST|OLM)\b/.test(res.reply), `Algorithm acronym leaked in ${locale} L${level}`);
        if (locale === 'en-US' || locale === 'en-HK') {
          assert.ok(!CJK_RE.test(res.reply), `CJK leaked into English tutor reply (${locale} L${level}): ${res.reply}`);
        }
      }
    }
  });
});

describe('English Localization Completeness & Regional Accuracy (en-US & en-HK)', () => {
  it('maintains 100% key parity across all 4 locales in i18n.js with zero CJK in en-US / en-HK values', () => {
    const locales = ['en-US', 'zh-Hans', 'zh-Hant-HK', 'en-HK'];
    const flat = Object.fromEntries(locales.map((l) => [l, flattenStrings(UI_STRINGS[l])]));
    const allKeys = new Set(locales.flatMap((l) => Object.keys(flat[l])));

    for (const l of locales) {
      const missing = [...allKeys].filter((k) => !(k in flat[l]));
      assert.deepEqual(missing, [], `Missing i18n keys in ${l}: ${missing.join(', ')}`);
      for (const [k, v] of Object.entries(flat[l])) {
        const vals = Array.isArray(v) ? v : [v];
        for (const str of vals) {
          assert.ok(typeof str === 'string' && str.trim().length > 0, `Empty i18n value: ${l}.${k}`);
          if (l === 'en-US' || l === 'en-HK') {
            assert.ok(!CJK_RE.test(str), `CJK leaked into English i18n value ${l}.${k}: ${str}`);
          }
        }
      }
    }
  });

  it('has complete, CJK-free, double-space-free en-US and en-HK copy across all 154 KG concepts, 10 tracks, 162 probes, and glossary', () => {
    const kg = loadKnowledgeGraph();
    const problems = [];

    function verifyEn(val, ctx, loc) {
      if (typeof val !== 'string' || !val.trim()) {
        problems.push(`[EMPTY] ${ctx}`);
        return;
      }
      if (CJK_RE.test(val)) problems.push(`[CJK] ${ctx}: ${val}`);
      if (val.includes('  ')) problems.push(`[DOUBLE_SPACE] ${ctx}: ${val}`);
      if (loc === 'en-US' && /\b(trapezium|maths|practise)\b/i.test(val)) {
        problems.push(`[HK_TERM_IN_US] ${ctx}: ${val}`);
      }
      if (loc === 'en-HK' && /\b(modeling|behavior|factoring|PEMDAS)\b/i.test(val)) {
        problems.push(`[US_TERM_IN_HK] ${ctx}: ${val}`);
      }
    }

    for (const c of kg.conceptsByGuid.values()) {
      for (const loc of ['en-US', 'en-HK']) {
        verifyEn(c.i18n?.[loc]?.title, `${c.guid}.title.${loc}`, loc);
        verifyEn(c.i18n?.[loc]?.summary, `${c.guid}.summary.${loc}`, loc);
      }
      for (const m of c.misconceptions || []) {
        verifyEn(m.i18n_label?.['en-US'], `${m.misconception_id}.label.en-US`, 'en-US');
        verifyEn(m.i18n_label?.['en-HK'], `${m.misconception_id}.label.en-HK`, 'en-HK');
        verifyEn(m.wrong_example, `${m.misconception_id}.wrong_example`, 'en-US');
        verifyEn(m.right_example, `${m.misconception_id}.right_example`, 'en-US');
        verifyEn(m.socratic_probe?.['en-US'], `${m.misconception_id}.probe.en-US`, 'en-US');
      }
    }

    for (const tr of kg.tracks) {
      verifyEn(tr.i18n_name?.['en-US'], `${tr.track_id}.name.en-US`, 'en-US');
      verifyEn(tr.i18n_name?.['en-HK'], `${tr.track_id}.name.en-HK`, 'en-HK');
      for (const u of tr.units || []) {
        verifyEn(u.i18n_title?.['en-US'], `${tr.track_id}.${u.unit_id}.en-US`, 'en-US');
        verifyEn(u.i18n_title?.['en-HK'], `${tr.track_id}.${u.unit_id}.en-HK`, 'en-HK');
      }
    }

    for (const it of kg.items) {
      verifyEn(it.i18n_stem?.['en-US'], `${it.item_id}.stem.en-US`, 'en-US');
      verifyEn(it.i18n_stem?.['en-HK'], `${it.item_id}.stem.en-HK`, 'en-HK');
      for (const o of it.options || []) {
        assert.ok(!CJK_RE.test(o.content), `CJK in option ${it.item_id}.${o.key}: ${o.content}`);
        verifyEn(o.targeted_feedback?.['en-US'], `${it.item_id}.${o.key}.fb.en-US`, 'en-US');
      }
    }

    for (const g of kg.glossary) {
      verifyEn(g['en-US'], `glossary.${g.id}.en-US`, 'en-US');
      verifyEn(g['en-HK'], `glossary.${g.id}.en-HK`, 'en-HK');
    }

    assert.equal(problems.length, 0, `KG English accuracy issues:\n${problems.slice(0, 15).join('\n')}`);
  });
});
