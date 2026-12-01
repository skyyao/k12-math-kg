/**
 * Grounded Gemini API Socratic Math Tutor (LearnLM Pedagogical Guardrails).
 *
 * Uses GEMINI_API_KEY when set to call Gemini (`gemini-2.5-flash` default) with a
 * strict KG-grounded system prompt that:
 *  - Grounds every hint in the CanonicalConcept, triggered Misconception, and prerequisite DAG.
 *  - NEVER reveals the final numerical/algebraic answer on scaffold levels 1-2.
 *  - Uses authentic regional terminology (`zh-Hant-HK` uses 畢氏定理 / 線性函數 / 三角比).
 *  - Gracefully falls back to a deterministic KG-grounded Socratic coach when GEMINI_API_KEY
 *    is not configured, transparently reporting `provider: "socratic_fallback"`.
 */

const DEFAULT_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

function localeLabel(locale) {
  switch (locale) {
    case 'zh-Hans':
      return 'Simplified Chinese (Mainland China math terminology, e.g., 勾股定理, 一次函数)';
    case 'zh-Hant-HK':
      return 'Hong Kong Traditional Chinese (AUTHENTIC HK terminology ONLY: 畢氏定理, 線性函數, 聯立二元一次方程, 三角比, 框線圖 — NEVER use Simplified Chinese characters)';
    case 'en-HK':
      return 'Hong Kong EMI English (HCF, Pythagoras\' Theorem, Simultaneous Equations, Trapezium)';
    default:
      return 'US English (California Bay Area K-12 math terminology)';
  }
}

function buildSystemInstruction({ concept, misconception, item, locale, grade, scaffoldLevel, prereqTitles }) {
  const loc = concept?.i18n?.[locale] || concept?.i18n?.['en-US'];
  const miscLabel =
    misconception?.i18n_label?.[locale] || misconception?.i18n_label?.['en-US'] || 'General conceptual slip';
  const probe =
    misconception?.socratic_probe?.[locale === 'zh-Hans' || locale === 'zh-Hant-HK' ? 'zh-Hans' : 'en-US'] ||
    misconception?.socratic_probe?.['en-US'] ||
    '';

  const revealRule =
    scaffoldLevel >= 3
      ? 'The student is at Scaffold Level 3 (Worked Parallel Example). Walk through an ISOMORPHIC parallel example with DIFFERENT numbers step-by-step, then ask the student to solve the original problem.'
      : 'CRITICAL GUARDRAIL: Do NOT reveal the final answer or solve the exact problem for the student! Give ONE crisp conceptual hint and ask ONE focused Socratic question (<= 110 words).';

  return [
    'You are the k12.kai.sarl Grounded Socratic Math Tutor, designed following Google LearnLM pedagogy.',
    `Target Language & Terminology: ${localeLabel(locale)}.`,
    `Student Grade Level: ${grade || 'G7'}.`,
    `Canonical Concept (${concept?.guid || 'math'}): ${loc?.title || ''} — ${loc?.summary || ''}`,
    prereqTitles.length ? `Key Prerequisites: ${prereqTitles.join(', ')}` : '',
    item ? `Current Problem: ${item.i18n_stem?.[locale] || item.i18n_stem?.['en-US']}` : '',
    misconception
      ? `Diagnosed Misconception (${misconception.misconception_id}): ${miscLabel}. Typical pitfall: "${misconception.wrong_example}" vs correct principle: "${misconception.right_example}". Suggested Socratic probe: "${probe}".`
      : '',
    revealRule,
    'Keep tone encouraging, concise, concrete, and mathematically rigorous. End with a single actionable question for the student to try next.',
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
  const title = locConcept?.title || concept?.guid || 'this concept';

  if (misconception) {
    const label = misconception.i18n_label?.[locale] || misconception.i18n_label?.['en-US'];
    const probe = isZh
      ? misconception.socratic_probe?.['zh-Hans'] || misconception.socratic_probe?.['en-US']
      : misconception.socratic_probe?.['en-US'];

    if (scaffoldLevel >= 3) {
      if (isHkZh) {
        return `我們先把這道題放一旁，看看一個結構相似的對照例子：\n\n• 常見陷阱（${misconception.misconception_id}）：${label}\n• 錯誤示例：${misconception.wrong_example}\n• 正確思路：${misconception.right_example}\n\n現在請用同樣的方法，重新檢查原本題目的第一步，並告訴我你算出的中間式子！`;
      }
      if (isZh) {
        return `我们先把原题放一放，看一个结构相似的对照示例：\n\n• 常见错因（${misconception.misconception_id}）：${label}\n• 典型误区：${misconception.wrong_example}\n• 正确示范：${misconception.right_example}\n\n对照这个思路，请试着重新写出原题的第一步推导，发给我一起检查！`;
      }
      return `Let's pause the original problem and look at a parallel example of this exact rule:\n\n• Common trap (${misconception.misconception_id}): ${label}\n• Pitfall: ${misconception.wrong_example}\n• Correct pattern: ${misconception.right_example}\n\nNow apply that same check to the original problem — what do you get on your very first step?`;
    }

    if (scaffoldLevel === 2) {
      const prereqLine = prereqTitles.length
        ? isHkZh
          ? `這一步會用到前置概念「${prereqTitles[0]}」。`
          : isZh
            ? `这一步依赖前置知识点「${prereqTitles[0]}」。`
            : `Notice this step relies on the prerequisite skill: ${prereqTitles[0]}.`
        : '';
      if (isHkZh) {
        return `很好的嘗試！你的答案觸發了常見誤區（${misconception.misconception_id}）：${label}。${prereqLine}\n\n蘇格拉底引導提問：${probe}`;
      }
      if (isZh) {
        return `很好的尝试！这里触发了典型错因（${misconception.misconception_id}）：${label}。${prereqLine}\n\n引导思考：${probe}`;
      }
      return `Good try! Your choice matches a classic misconception (${misconception.misconception_id}): ${label}. ${prereqLine}\n\nGuiding question: ${probe}`;
    }

    // Scaffold level 1: pure Socratic probe without giving away the rule yet
    if (isHkZh) {
      return `先別急著看答案，我們針對「${title}」一步步檢查！\n\n試著先回答這個關鍵問題：${probe}`;
    }
    if (isZh) {
      return `先不急着看答案，我们围绕「${title}」来做一个快速检验！\n\n请先思考并回答：${probe}`;
    }
    return `Let's reason through **${title}** step by step without jumping to the answer!\n\nThink about this first: ${probe}`;
  }

  // Generic concept-grounded Socratic guidance when no specific misconception was selected
  const summary = locConcept?.summary || '';
  const firstMisc = concept?.misconceptions?.[0];
  const probe = firstMisc
    ? isZh
      ? firstMisc.socratic_probe?.['zh-Hans']
      : firstMisc.socratic_probe?.['en-US']
    : '';
  const echoHint = studentMessage?.trim()
    ? isZh
      ? `我看到你的想法了。`
      : `I see your reasoning. `
    : '';

  if (isHkZh) {
    return `${echoHint}針對「${title}」，核心要點是：${summary}\n\n${probe ? `先檢查這個關鍵點：${probe}` : '請先寫出你打算使用的第一步等式或性質！'}`;
  }
  if (isZh) {
    return `${echoHint}围绕「${title}」，核心概念是：${summary}\n\n${probe ? `先试着回答这个自检问题：${probe}` : '请先告诉我你打算怎么迈出第一步？'}`;
  }
  return `${echoHint}For **${title}**, remember the core idea: ${summary}\n\n${probe ? `Quick check question: ${probe}` : 'What is the very first step or property you want to apply?'}`;
}

export function isGeminiConfigured() {
  return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 10);
}

/**
 * Generate a grounded Socratic tutoring response using Gemini API if configured,
 * otherwise returning a deterministic KG-grounded Socratic response.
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
              `Please give me a Scaffold Level ${scaffoldLevel} Socratic hint for this problem without revealing the final answer.`,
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
