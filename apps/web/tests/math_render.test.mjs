import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { loadKnowledgeGraph } from '../../../packages/learning-engine/src/index.mjs';
import { formatMathText } from '../public/math_render.js';

const kg = loadKnowledgeGraph();

describe('Textbook Math Typography Renderer', () => {
  it('renders exponents without raw ^ notation (elementary-safe)', () => {
    const html = formatMathText('(2x - 5)^2 = 4x^2 - 20x + 25');
    assert.ok(!html.includes('^'), `Expected no raw ^, got: ${html}`);
    assert.ok(html.includes('<sup class="math-sup">2</sup>'));
  });

  it('renders nested expressions inside radicals, integrals, limits, and logarithms', () => {
    const rad = formatMathText('√(13^2 - 5^2) = 12');
    assert.ok(!rad.includes('^'));
    assert.ok(rad.includes('math-rad-body'));
    assert.ok(rad.includes('<sup class="math-sup">2</sup>'));

    const logEq = formatMathText('log_2(x) + log_2(x - 2) = 3');
    assert.ok(!logEq.includes('_'));
    assert.ok(logEq.includes('<span class="math-fn">log</span><sub class="math-sub">2</sub>'));

    const integ = formatMathText('∫_0^3 f(x) dx');
    assert.ok(!integ.includes('_') && !integ.includes('^'));
    assert.ok(integ.includes('math-int-sym'));

    const lim = formatMathText('lim_{x→1^+} f(x)');
    assert.ok(!lim.includes('_') && !lim.includes('^'));
    assert.ok(lim.includes('math-lim-sub'));
  });

  it('renders textbook stacked fractions for numeric and algebraic fractions', () => {
    const numFrac = formatMathText('(1/2 + 1/4) ÷ (3/2)');
    assert.ok(numFrac.includes('math-frac'));
    assert.ok(numFrac.includes('<span class="math-num">1</span><span class="math-den">2</span>'));

    const algFrac = formatMathText('(x^2 - 9) / (3 - x)');
    assert.ok(!algFrac.includes('^'));
    assert.ok(algFrac.includes('math-frac'));
    assert.ok(algFrac.includes('<sup class="math-sup">2</sup>'));
  });

  it('escapes HTML safely against XSS while preserving mathematical inequalities', () => {
    const html = formatMathText('<script>alert(1)</script> x < -4 and y > 2');
    assert.ok(!html.includes('<script>'));
    assert.ok(html.includes('&lt;script&gt;'));
    assert.ok(html.includes('x &lt; -4'));
  });

  it('leaves ZERO raw ^, _, =>, -> across ALL 154 concepts, 308 misconceptions, and 162 diagnostic items', () => {
    const leftovers = [];

    function check(text, ctx) {
      if (!text) return;
      const html = formatMathText(text);
      // Strip HTML tags to inspect visible rendered text
      const visible = html.replace(/<[^>]+>/g, '');
      if (visible.includes('^')) leftovers.push(`${ctx}: raw '^' in "${text}"`);
      if (visible.includes('=&gt;') || visible.includes('-&gt;')) {
        leftovers.push(`${ctx}: raw ASCII arrow in "${text}"`);
      }
      if (/[A-Za-z0-9∫∑]_[A-Za-z0-9{\(]/.test(visible)) {
        leftovers.push(`${ctx}: raw '_' in "${text}"`);
      }
    }

    for (const c of kg.conceptsByGuid.values()) {
      for (const [loc, entry] of Object.entries(c.i18n)) {
        check(entry.title, `${c.guid}.title.${loc}`);
        check(entry.summary, `${c.guid}.summary.${loc}`);
      }
      for (const m of c.misconceptions) {
        for (const [loc, lbl] of Object.entries(m.i18n_label)) {
          check(lbl, `${m.misconception_id}.label.${loc}`);
        }
        check(m.wrong_example, `${m.misconception_id}.wrong`);
        check(m.right_example, `${m.misconception_id}.right`);
        for (const [loc, pr] of Object.entries(m.socratic_probe)) {
          check(pr, `${m.misconception_id}.probe.${loc}`);
        }
      }
    }

    for (const it of kg.items) {
      for (const [loc, stem] of Object.entries(it.i18n_stem)) {
        check(stem, `${it.item_id}.stem.${loc}`);
      }
      for (const opt of it.options || []) {
        check(opt.content, `${it.item_id}.opt.${opt.key}`);
        for (const [loc, fb] of Object.entries(opt.targeted_feedback)) {
          check(fb, `${it.item_id}.fb.${opt.key}.${loc}`);
        }
      }
    }

    assert.equal(
      leftovers.length,
      0,
      `Found unformatted math notation (${leftovers.length}):\n${leftovers.slice(0, 10).join('\n')}`
    );
  });
});
