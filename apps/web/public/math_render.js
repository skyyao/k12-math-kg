/**
 * Textbook-Authentic K-12 Math Typography Renderer (Zero External Dependencies).
 *
 * Converts plain math strings from k12-math-kg (e.g., `(2x - 5)^2`, `log_2(x)`,
 * `√(13^2 - 5^2)`, `(x^2 - 9) / (3 - x)`, `1/2 + 1/4`, `∫_0^3 f(x) dx`, `lim_{x→0}`)
 * into safe, crisp textbook HTML typography using real superscripts, subscripts,
 * horizontal radical vinculums, stacked fractions, and proper math symbols —
 * so K-12 students (including elementary learners) NEVER see programming notation
 * like `^2`, `_`, `=>`, or `->`.
 *
 * Strictly escapes all HTML first so user/data strings cannot inject markup.
 */

export function escapeHtml(val) {
  return String(val ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Find the matching closing delimiter starting at `openIdx` (which points to `(` or `{`).
 * Returns index of matching close char, or -1 if unbalanced.
 */
function findMatchingBracket(str, openIdx, openCh, closeCh) {
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    if (str[i] === openCh) depth++;
    else if (str[i] === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Read a math token for an exponent/subscript/limit operand starting at `idx`.
 * Supports `{...}`, `(...)`, or a compact token like `-2`, `10`, `n`, `∞`, `x`, `curve`.
 */
function readScriptOperand(str, idx, { allowLongWord = false } = {}) {
  if (idx >= str.length) return null;
  const ch = str[idx];
  if (ch === '{') {
    const end = findMatchingBracket(str, idx, '{', '}');
    if (end !== -1) {
      return { content: str.slice(idx + 1, end), nextIdx: end + 1, grouped: true };
    }
  }
  if (ch === '(') {
    const end = findMatchingBracket(str, idx, '(', ')');
    if (end !== -1) {
      return { content: str.slice(idx + 1, end), nextIdx: end + 1, grouped: true };
    }
  }
  const rx = allowLongWord
    ? /^(-?[A-Za-z0-9π∞]+|[+\-])/
    : /^(-?[0-9]+|-?[A-Za-zπ∞]|[+\-])/;
  const m = str.slice(idx).match(rx);
  if (m) {
    return { content: m[1], nextIdx: idx + m[1].length, grouped: false };
  }
  return null;
}

/**
 * Check if `str` at `idx` starts a parenthesized or simple numerator/denominator algebraic fraction:
 * e.g. `(x^2 - 9) / (3 - x)` or `2 / (√5 - √3)` or `log_c(b)/log_c(a)`.
 */
function tryParseExplicitAlgebraicFraction(str, idx, prevChar) {
  // Pattern 0: `log_c(b) / log_c(a)`
  if (str.startsWith('log_', idx) && (!prevChar || !/[A-Za-z]/.test(prevChar))) {
    const m = str.slice(idx).match(/^(log_(?:\{[^}]+\}|[A-Za-z0-9]+)\([^)]+\))\s*\/\s*(log_(?:\{[^}]+\}|[A-Za-z0-9]+)\([^)]+\))/);
    if (m) {
      return { numRaw: m[1], denRaw: m[2], nextIdx: idx + m[0].length };
    }
  }

  // Pattern 1: `(A) / (B)` or `(A)/(B)` or `(A) / B_atom`
  // Never rip `(x)` away from a preceding function/identifier like `f(x)/2` or `log_c(b)/...`
  if (str[idx] === '(' && (!prevChar || !/[A-Za-z0-9_>]/.test(prevChar))) {
    const closeNum = findMatchingBracket(str, idx, '(', ')');
    if (closeNum === -1) return null;
    const afterNum = str.slice(closeNum + 1);
    const slashMatch = afterNum.match(/^(\s*)\/(\s*)/);
    if (!slashMatch) return null;
    const denStart = closeNum + 1 + slashMatch[0].length;
    const numRaw = str.slice(idx + 1, closeNum);
    // Avoid turning prose like `(CN)/(US)` or `(A)/(B)` option labels into fractions
    if (/^[A-Z]{2,}$/.test(numRaw.trim())) return null;

    if (str[denStart] === '(') {
      const closeDen = findMatchingBracket(str, denStart, '(', ')');
      if (closeDen !== -1) {
        const denRaw = str.slice(denStart + 1, closeDen);
        return { numRaw, denRaw, nextIdx: closeDen + 1 };
      }
    } else {
      const denAtom = str
        .slice(denStart)
        .match(/^([A-Za-z0-9π√]+(?:_(?:\{[^}]+\}|\([^)]+\)|[A-Za-z0-9]+))?(?:\^(?:\{[^}]+\}|\([^)]+\)|-?[A-Za-z0-9]+))?)/);
      if (denAtom) {
        return { numRaw, denRaw: denAtom[1], nextIdx: denStart + denAtom[1].length };
      }
    }
  }

  // Pattern 2: `atom / (B)` where spaces surround `/` (e.g. `2 / (√5 - √3)`)
  if (!prevChar || !/[A-Za-z0-9_]/.test(prevChar)) {
    const atomMatch = str
      .slice(idx)
      .match(/^([0-9]+(?:\.[0-9]+)?|[A-Za-z](?:\^(?:\{[^}]+\}|\([^)]+\)|-?[0-9A-Za-z]+))?)\s+\/\s+\(/);
    if (atomMatch) {
      const openDen = idx + atomMatch[0].length - 1;
      const closeDen = findMatchingBracket(str, openDen, '(', ')');
      if (closeDen !== -1) {
        return {
          numRaw: atomMatch[1],
          denRaw: str.slice(openDen + 1, closeDen),
          nextIdx: closeDen + 1,
        };
      }
    }
  }

  return null;
}

/**
 * Check if `str` at `idx` starts a simple numeric fraction like `3/4`, `1/2`, `22/7`.
 * Guards against dates (`2026/01/15`), slashes inside URLs/codes, or `0/0` style words.
 */
function tryParseNumericFraction(str, idx, prevChar) {
  if (prevChar && /[A-Za-z0-9_.\-/]/.test(prevChar)) return null;
  const m = str.slice(idx).match(/^(\d{1,3})\/(\d{1,3})(?![A-Za-z0-9_/])/);
  if (!m) return null;
  // Skip likely year/date patterns like 2026/05
  if (m[1].length === 4 || Number(m[2]) === 0) return null;
  return { numRaw: m[1], denRaw: m[2], nextIdx: idx + m[0].length };
}

/**
 * Recursively render escaped plain text into textbook math HTML.
 */
function renderSegment(escaped, { compact = false } = {}) {
  let out = '';
  let i = 0;

  while (i < escaped.length) {
    const ch = escaped[i];
    const prev = i > 0 ? escaped[i - 1] : '';

    // 1. Escaped arrows `=>` (`=&gt;`) and `->` (`-&gt;`)
    if (escaped.startsWith('=&gt;', i)) {
      out += '<span class="math-op">⇒</span>';
      i += 5;
      continue;
    }
    if (escaped.startsWith('-&gt;', i)) {
      out += '<span class="math-op">→</span>';
      i += 5;
      continue;
    }
    // Escaped inequality fallback (`&lt;=`, `&gt;=`, `!=`)
    if (escaped.startsWith('&lt;=', i)) {
      out += '<span class="math-op">≤</span>';
      i += 5;
      continue;
    }
    if (escaped.startsWith('&gt;=', i)) {
      out += '<span class="math-op">≥</span>';
      i += 5;
      continue;
    }
    if (escaped.startsWith('!=', i)) {
      out += '<span class="math-op">≠</span>';
      i += 2;
      continue;
    }

    // 2. Definite integrals & summations: ∫_a^b or ∑_{n=1}^∞
    if ((ch === '∫' || ch === '∑' || ch === 'Σ') && escaped[i + 1] === '_') {
      const lower = readScriptOperand(escaped, i + 2, { allowLongWord: true });
      if (lower) {
        let nextIdx = lower.nextIdx;
        let upper = null;
        if (escaped[nextIdx] === '^') {
          upper = readScriptOperand(escaped, nextIdx + 1, { allowLongWord: true });
          if (upper) nextIdx = upper.nextIdx;
        }
        const lowerHtml = renderSegment(lower.content, { compact: true });
        const upperHtml = upper ? renderSegment(upper.content, { compact: true }) : '';
        if (ch === '∫') {
          out += `<span class="math-expr math-bigop"><span class="math-int-sym">∫</span><span class="math-int-limits"><sup class="math-lim-top">${upperHtml}</sup><sub class="math-lim-bot">${lowerHtml}</sub></span></span>`;
        } else {
          out += `<span class="math-expr math-sumop"><span class="math-sum-top">${upperHtml}</span><span class="math-sum-sym">∑</span><span class="math-sum-bot">${lowerHtml}</span></span>`;
        }
        i = nextIdx;
        continue;
      }
    }

    // 3. Limits: `lim_{x→0}` or `lim_{x→1^+}`
    if (escaped.startsWith('lim_', i) && (!prev || !/[A-Za-z]/.test(prev))) {
      const sub = readScriptOperand(escaped, i + 4, { allowLongWord: true });
      if (sub) {
        const subHtml = renderSegment(sub.content, { compact: true });
        out += `<span class="math-expr math-lim"><span class="math-fn">lim</span><span class="math-lim-sub">${subHtml}</span></span>`;
        i = sub.nextIdx;
        continue;
      }
    }

    // 3b. Textbook stacked fractions checked BEFORE log_ so `log_c(b)/log_c(a)` stacks cleanly
    if (!compact) {
      const algFrac = tryParseExplicitAlgebraicFraction(escaped, i, prev);
      if (algFrac) {
        const numHtml = renderSegment(algFrac.numRaw, { compact: false });
        const denHtml = renderSegment(algFrac.denRaw, { compact: false });
        out += `<span class="math-expr math-frac"><span class="math-num">${numHtml}</span><span class="math-den">${denHtml}</span></span>`;
        i = algFrac.nextIdx;
        continue;
      }

      const numFrac = tryParseNumericFraction(escaped, i, prev);
      if (numFrac) {
        out += `<span class="math-expr math-frac"><span class="math-num">${numFrac.numRaw}</span><span class="math-den">${numFrac.denRaw}</span></span>`;
        i = numFrac.nextIdx;
        continue;
      }
    }

    // 4. Logarithms with subscript base: `log_2`, `log_10`, `log_a`, `log_{...}`
    if (escaped.startsWith('log_', i) && (!prev || !/[A-Za-z]/.test(prev))) {
      const base = readScriptOperand(escaped, i + 4, { allowLongWord: false });
      if (base) {
        const baseHtml = renderSegment(base.content, { compact: true });
        out += `<span class="math-expr"><span class="math-fn">log</span><sub class="math-sub">${baseHtml}</sub></span>`;
        i = base.nextIdx;
        continue;
      }
    }

    // 5. Radicals with true textbook horizontal bar: √(...) / √16 / ∛(...) / ∛64
    if (ch === '√' || ch === '∛') {
      const isCube = ch === '∛';
      const idxPrefix = isCube ? '<sup class="math-root-idx">3</sup>' : '';
      if (escaped[i + 1] === '(') {
        const closeIdx = findMatchingBracket(escaped, i + 1, '(', ')');
        if (closeIdx !== -1) {
          const inner = escaped.slice(i + 2, closeIdx);
          const innerHtml = renderSegment(inner, { compact });
          out += `<span class="math-expr math-sqrt">${idxPrefix}<span class="math-rad">√</span><span class="math-rad-body">${innerHtml}</span></span>`;
          i = closeIdx + 1;
          continue;
        }
      }
      const radToken = escaped.slice(i + 1).match(/^([A-Za-z0-9π]+(?:\^(?:\{[^}]+\}|\([^)]+\)|-?[A-Za-z0-9]+))?)/);
      if (radToken) {
        const innerHtml = renderSegment(radToken[1], { compact });
        out += `<span class="math-expr math-sqrt">${idxPrefix}<span class="math-rad">√</span><span class="math-rad-body">${innerHtml}</span></span>`;
        i = i + 1 + radToken[1].length;
        continue;
      }
    }

    // 6. Exponents (`^`): ALWAYS render as textbook superscripts — NEVER raw `^2`!
    if (ch === '^') {
      const exp = readScriptOperand(escaped, i + 1, { allowLongWord: false });
      if (exp) {
        const expHtml = renderSegment(exp.content, { compact: true });
        out += `<sup class="math-sup">${expHtml}</sup>`;
        i = exp.nextIdx;
        continue;
      }
    }

    // 7. Critical value star notation (`z*`, `t*`) -> textbook z^* / t^*
    if ((ch === 'z' || ch === 't') && escaped[i + 1] === '*' && (!prev || !/[A-Za-z]/.test(prev))) {
      out += `<span class="math-expr"><var class="math-var">${ch}</var><sup class="math-sup">*</sup></span>`;
      i += 2;
      continue;
    }

    // 8. Subscripts (`_`) attached to a math symbol (`a_n`, `H_0`, `T_2`, `S_∞`, `y_curve`)
    //    or multi-letter math word with grouped subscript (`term_(k+1)`)
    if (
      /[A-Za-z]/.test(ch) &&
      escaped[i + 1] === '_' &&
      (!prev || !/[A-Za-z0-9_]/.test(prev) || escaped[i + 2] === '(' || escaped[i + 2] === '{')
    ) {
      const sub = readScriptOperand(escaped, i + 2, { allowLongWord: true });
      if (sub) {
        const subHtml = renderSegment(sub.content, { compact: true });
        const baseHtml = !prev || !/[A-Za-z0-9_]/.test(prev) ? `<var class="math-var">${ch}</var>` : ch;
        out += `<span class="math-expr">${baseHtml}<sub class="math-sub">${subHtml}</sub></span>`;
        i = sub.nextIdx;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Format any student- or parent-facing text so embedded math formulas render
 * with authentic school textbook typography.
 *
 * @param {string} rawText
 * @param {{ compact?: boolean }} [opts]
 * @returns {string} Safe HTML string
 */
export function formatMathText(rawText, opts = {}) {
  if (rawText == null || rawText === '') return '';
  const escaped = escapeHtml(rawText);
  return renderSegment(escaped, opts);
}
