/**
 * Grounded Gemini API Socratic Math Coach (Student-Friendly, LearnLM-Aligned).
 *
 * Internal KG metadata (concept GUID, misconception ID, scaffold level) is kept
 * strictly in the backend prompt and audit logs — NEVER exposed as raw codes or
 * engineering jargon in visible replies to students or parents.
 */

const DEFAULT_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

function localeLabel(locale) {
  switch (locale) {
    case 'zh-Hans':
      return 'Simplified Chinese (Mainland China school textbook terminology, e.g., 勾股定理, 一次函数)';
    case 'zh-Hant-HK':
      return 'Hong Kong Traditional Chinese (AUTHENTIC HK textbook terminology ONLY: 畢氏定理, 線性函數, 聯立二元一次方程, 三角比, 框線圖 — NEVER use Simplified Chinese characters)';
    case 'en-HK':
      return 'Hong Kong EMI English (HCF, Pythagoras\' Theorem, Simultaneous Equations, Trapezium)';
    default:
      return 'US English (California school math textbook terminology)';
  }
}

function buildSystemInstruction({ concept, misconception, item, locale, grade, scaffoldLevel, prereqTitles }) {
  const loc = concept?.i18n?.[locale] || concept?.i18n?.['en-US'];
  const miscLabel =
    misconception?.i18n_label?.[locale] || misconception?.i18n_label?.['en-US'] || '';
  const probe =
    misconception?.socratic_probe?.[locale === 'zh-Hans' || locale === 'zh-Hant-HK' ? 'zh-Hans' : 'en-US'] ||
    misconception?.socratic_probe?.['en-US'] ||
    '';

  const revealRule =
    scaffoldLevel >= 3
      ? 'Give a short worked example with DIFFERENT numbers (an isomorphic parallel example) step-by-step, then invite the student to try the original question.'
      : 'DO NOT give away the final answer yet! Give one warm, crystal-clear hint and ask ONE short guiding question (under 100 words).';

  return [
    'You are a warm, encouraging K-12 math study coach on k12.kai.sarl.',
    `Target Language & Textbook Style: ${localeLabel(locale)}.`,
    `Student Grade: ${grade || 'G7'}.`,
    `Topic: ${loc?.title || ''} — ${loc?.summary || ''}`,
    prereqTitles.length ? `Related foundation skills: ${prereqTitles.join(', ')}` : '',
    item ? `Current Question: ${item.i18n_stem?.[locale] || item.i18n_stem?.['en-US']}` : '',
    misconception
      ? `Likely confusion: ${miscLabel}. Contrast example: "${misconception.wrong_example}" vs "${misconception.right_example}". Guiding angle: "${probe}".`
      : '',
    revealRule,
    'AUDIENCE & NOTATION RULES (STRICT):',
    '1. NEVER mention internal IDs, codes, or algorithm terms (never say M-MATH, core.math, BKT, FSRS, KST, OLM, or Scaffold Level).',
    '2. ALWAYS use natural textbook math notation (e.g., x², x³, ×, ÷, ≤, ≥, ≠, √, π) — NEVER programming syntax like `^2`, `*`, `<=`, or `sqrt()`.',
    '3. Keep it friendly, clear, age-appropriate, and fun to read.',
  ]
    .filter(Boolean)
    .join('\n');
}

function buildDeterministicSocraticFallback({
  concept,
  misconception,
  locale,
  scaffoldLevel,
  prereqTitles,
  studentMessage,
}) {
  const isZh = locale === 'zh-Hans' || locale === 'zh-Hant-HK';
  const isHkZh = locale === 'zh-Hant-HK';
  const locConcept = concept?.i18n?.[locale] || concept?.i18n?.['en-US'];
  const title = locConcept?.title || (isZh ? '这道题' : 'this topic');

  if (misconception) {
    const label = misconception.i18n_label?.[locale] || misconception.i18n_label?.['en-US'];
    const probe = isZh
      ? misconception.socratic_probe?.['zh-Hans'] || misconception.socratic_probe?.['en-US']
      : misconception.socratic_probe?.['en-US'];

    if (scaffoldLevel >= 3) {
      if (isHkZh) {
        return `我們先看一個換了數字的小例子，看完你就懂啦：\n\n• 小心這個常見陷阱：${label}\n• 容易寫錯：${misconception.wrong_example}\n• 課本正確寫法：${misconception.right_example}\n\n現在試試用同樣的步驟做原本那一題，把你的第一步寫給我看看！`;
      }
      if (isZh) {
        return `我们先看一个换了数字的小例子，看完就豁然开朗啦：\n\n• 小心这个常见小陷阱：${label}\n• 容易算错：${misconception.wrong_example}\n• 课本正确做法：${misconception.right_example}\n\n现在试试用同样的思路做原题，把你的第一步写出来看看吧！`;
      }
      return `Let's look at a quick twin example with different numbers first:\n\n• Watch out for this common trap: ${label}\n• Common slip: ${misconception.wrong_example}\n• Textbook way: ${misconception.right_example}\n\nNow try that same step on your question — what do you get first?`;
    }

    if (scaffoldLevel === 2) {
      const prereqLine = prereqTitles.length
        ? isHkZh
          ? `這一步會用到前面學過的「${prereqTitles[0]}」。`
          : isZh
            ? `这一步会用到之前学过的「${prereqTitles[0]}」。`
            : `This step connects back to "${prereqTitles[0]}".`
        : '';
      if (isHkZh) {
        return `差一點點就對了！這裡有個很常見的小陷阱：${label}。${prereqLine}\n\n想想看：${probe}`;
      }
      if (isZh) {
        return `差一点点就对啦！这里藏着一个很常见的小陷阱：${label}。${prereqLine}\n\n想想看：${probe}`;
      }
      return `You're super close! Watch out for a classic tricky spot: ${label}. ${prereqLine}\n\nQuick clue: ${probe}`;
    }

    // Gentle Hint 1
    if (isHkZh) {
      return `好問題！我們一起把「${title}」拆成一小步來檢查：\n\n先想想看：${probe}`;
    }
    if (isZh) {
      return `没关系，我们一起把「${title}」拆成一小步来想：\n\n先想想看：${probe}`;
    }
    return `Great question! Let's break "${title}" into one bite-sized step:\n\nFirst, think about this: ${probe}`;
  }

  const summary = locConcept?.summary || '';
  const firstMisc = concept?.misconceptions?.[0];
  const probe = firstMisc
    ? isZh
      ? firstMisc.socratic_probe?.['zh-Hans']
      : firstMisc.socratic_probe?.['en-US']
    : '';
  const echoHint = studentMessage?.trim()
    ? isHkZh
      ? '我看到你的想法了，真棒！'
      : isZh
        ? '我看到你的想法啦，很棒！'
        : 'Love how you are thinking through it! '
    : '';

  if (isHkZh) {
    return `${echoHint}做「${title}」時，記住這個關鍵小秘訣：${summary}\n\n${probe ? `先試著回答這個小問題：${probe}` : '你打算先寫出哪一步算式呢？'}`;
  }
  if (isZh) {
    return `${echoHint}做「${title}」时，记住这个小秘诀：${summary}\n\n${probe ? `先试着回答这个小问题：${probe}` : '你打算先写出哪一步算式呢？'}`;
  }
  return `${echoHint}Here is the key idea for "${title}": ${summary}\n\n${probe ? `Try this quick question first: ${probe}` : 'What is the very first step you want to try?'}`;
}

export function isGeminiConfigured() {
  return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 10);
}

/**
 * Generate a warm, textbook-aligned Socratic coaching reply.
 */
export async function generateSocraticReply({
  kg,
  conceptGuid,
  itemId = null,
  misconceptionId = null,
  locale = 'en-US',
  grade = 'G7',
  scaffoldLevel = 1,
  studentMessage = '',
  history = [],
}) {
  const concept = kg.conceptsByGuid.get(conceptGuid) || null;
  const item = itemId ? kg.itemsById.get(itemId) : null;
  const misconception = misconceptionId ? kg.misconceptionsById.get(misconceptionId) : null;
  const prereqTitles = (kg.prereqsOf.get(conceptGuid) || [])
    .map((e) => kg.conceptsByGuid.get(e.target_guid)?.i18n?.[locale]?.title)
    .filter(Boolean);

  const systemInstruction = buildSystemInstruction({
    concept,
    misconception,
    item,
    locale,
    grade,
    scaffoldLevel,
    prereqTitles,
  });

  if (isGeminiConfigured()) {
    try {
      const apiKey = process.env.GEMINI_API_KEY.trim();
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(DEFAULT_MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`;

      const contents = [];
      for (const turn of history.slice(-6)) {
        contents.push({
          role: turn.role === 'tutor' ? 'model' : 'user',
          parts: [{ text: turn.content }],
        });
      }
      contents.push({
        role: 'user',
        parts: [
          {
            text:
              studentMessage?.trim() ||
              'Can you give me a gentle hint for this problem without telling me the answer?',
          },
        ],
      });

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12_000);
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents,
          generationConfig: {
            temperature: 0.35,
            maxOutputTokens: 320,
          },
        }),
      });
      clearTimeout(timer);

      if (res.ok) {
        const data = await res.json();
        const text = data?.candidates?.[0]?.content?.parts
          ?.map((p) => p.text || '')
          .join('')
          .trim();
        if (text) {
          return {
            reply: text,
            provider: 'gemini',
            model: DEFAULT_MODEL,
            scaffoldLevel,
            groundedConceptGuid: conceptGuid,
            groundedMisconceptionId: misconceptionId,
          };
        }
      }
    } catch {
      // Fall through cleanly to deterministic KG-grounded Socratic coach
    }
  }

  return {
    reply: buildDeterministicSocraticFallback({
      concept,
      misconception,
      locale,
      scaffoldLevel,
      prereqTitles,
      studentMessage,
    }),
    provider: 'socratic_fallback',
    model: null,
    scaffoldLevel,
    groundedConceptGuid: conceptGuid,
    groundedMisconceptionId: misconceptionId,
  };
}
