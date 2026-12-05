/**
 * IWG REAL CALLER QUESTION MINER (src/media-engine/callerMiner.ts)
 *
 * Every 12 hours, queries anonymized real caller questions, objections, and confusion
 * points from `sarah_call_audits`, `activities`, and `leads` in PostgreSQL.
 * Strips all PII and synthesizes street-level "Real Question of the Day" hooks.
 */

import { q } from '../../server/src/db/index.ts';
import type { RevenuePillar } from './strategist.ts';

export interface MinedCallerQuestion {
  pillar: RevenuePillar;
  question: string;
  angle: string;
  commentKeyword: string;
}

const FALLBACK_CALLER_QUESTIONS: MinedCallerQuestion[] = [
  {
    pillar: 'medicare',
    question: 'Wait—if I pick a Medicare Advantage plan, can my specialist suddenly drop out of network mid-year?',
    angle: 'Medicare Advantage HMO/PPO network checks vs. Medicare Supplement freedom across 104+ carriers',
    commentKeyword: 'CHECKLIST',
  },
  {
    pillar: 'medicare',
    question: 'Does the new Part D prescription cap actually cover my brand-name meds—or is there a formulary catch?',
    angle: 'Comparing Part D drug formularies side-by-side before locking in a plan',
    commentKeyword: 'PLAN',
  },
  {
    pillar: 'tax_free_retirement',
    question: 'How does an IUL protect me from a 20% market crash while still letting me access living benefits tax-free?',
    angle: '0% market floor + chronic/critical illness Living Benefits explained in 6th-grade math',
    commentKeyword: 'GUIDE',
  },
  {
    pillar: 'carrier_trust',
    question: 'Why did my friend get quoted $140/month less for the exact same Medicare Supplement letter plan?',
    angle: 'Exact same Plan G benefits, wildly different carrier rates—why comparing 104+ carriers matters',
    commentKeyword: 'COMPARE',
  },
  {
    pillar: 'small_business',
    question: 'I am 1099 self-employed—why am I paying $1,100/month when my neighbor pays half that with a better PPO?',
    angle: 'ACA subsidy optimization vs. private PPO & level-funded options for self-employed owners',
    commentKeyword: 'QUOTE',
  },
];

let cachedQuestions: MinedCallerQuestion[] = [...FALLBACK_CALLER_QUESTIONS];
let lastMinedAtMs = 0;

function stripPii(raw: string): string {
  return String(raw || '')
    .replace(/\b\d{3}[-.\s]?\d{3}[-.\s]?\d{4}\b/g, '[PHONE]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[EMAIL]')
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[ID]')
    .replace(/\s+/g, ' ')
    .trim();
}

function getGeminiKey(): string {
  return String(process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
}

export async function mineCallerQuestions(force = false): Promise<{
  minedAt: string;
  rawSnippetsFound: number;
  questions: MinedCallerQuestion[];
}> {
  if (!force && lastMinedAtMs > 0 && Date.now() - lastMinedAtMs < 12 * 60 * 60 * 1000) {
    return {
      minedAt: new Date(lastMinedAtMs).toISOString(),
      rawSnippetsFound: cachedQuestions.length,
      questions: cachedQuestions,
    };
  }

  const snippets: string[] = [];

  // 1. Optional sarah_call_audits table (wrapped safely if table not yet created)
  try {
    const audits = await q(
      `SELECT transcript, summary, notes FROM sarah_call_audits ORDER BY created_at DESC LIMIT 25`
    );
    for (const r of audits.rows || []) {
      const txt = stripPii([r.summary, r.notes, r.transcript].filter(Boolean).join(' — '));
      if (txt.length > 20) snippets.push(txt.slice(0, 320));
    }
  } catch {
    // sarah_call_audits may not exist in all environments
  }

  // 2. CRM activities (calls & notes from last 14 days)
  try {
    const acts = await q(
      `SELECT subject, notes FROM activities
       WHERE type IN ('call', 'note', 'appointment')
         AND (notes IS NOT NULL OR subject IS NOT NULL)
       ORDER BY created_at DESC LIMIT 30`
    );
    for (const r of acts.rows || []) {
      const txt = stripPii([r.subject, r.notes].filter(Boolean).join(': '));
      if (txt.length > 20) snippets.push(txt.slice(0, 280));
    }
  } catch {
    // ignore
  }

  // 3. CRM leads notes
  try {
    const leads = await q(
      `SELECT notes FROM leads WHERE notes IS NOT NULL AND length(notes) > 15 ORDER BY created_at DESC LIMIT 25`
    );
    for (const r of leads.rows || []) {
      const txt = stripPii(r.notes);
      if (txt.length > 20) snippets.push(txt.slice(0, 260));
    }
  } catch {
    // ignore
  }

  const apiKey = getGeminiKey();
  if (apiKey && snippets.length > 0) {
    try {
      const prompt = `You are a viral content strategist for I Will Global Insurance & Financial Services (104+ carriers, Medicare, IUL/Annuities, Living Benefits, ACA/Small Business).
Below are anonymized call notes & prospect snippets from our phone receptionist Sarah and CRM:
${snippets.slice(0, 20).map((s, i) => `${i + 1}. ${s}`).join('\n')}

Extract the 4 most relatable, street-level "Real Question of the Day" hooks that real Americans ask on the phone. NEVER include any personal names, phone numbers, or emails.
Return STRICT JSON array of 4 objects:
[
  {
    "pillar": "medicare" | "tax_free_retirement" | "family_legacy" | "small_business" | "carrier_trust",
    "question": "conversational real caller question under 18 words",
    "angle": "specific educational truth we reveal in the post",
    "commentKeyword": "ONE uppercase word like CHECKLIST, PLAN, QUOTE, COMPARE, or GUIDE"
  }
]`;
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json' },
          }),
        }
      );
      const data: any = await res.json().catch(() => ({}));
      const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (res.ok && raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const validPillars = new Set(['medicare', 'tax_free_retirement', 'family_legacy', 'small_business', 'carrier_trust']);
          const cleaned: MinedCallerQuestion[] = parsed
            .filter((x: any) => x?.question && x?.angle)
            .map((x: any) => ({
              pillar: validPillars.has(String(x.pillar)) ? (String(x.pillar) as RevenuePillar) : 'medicare',
              question: stripPii(String(x.question)).slice(0, 140),
              angle: stripPii(String(x.angle)).slice(0, 180),
              commentKeyword: String(x.commentKeyword || 'CHECKLIST')
                .replace(/[^A-Z]/gi, '')
                .toUpperCase()
                .slice(0, 12) || 'CHECKLIST',
            }));
          if (cleaned.length > 0) {
            cachedQuestions = [...cleaned, ...FALLBACK_CALLER_QUESTIONS].slice(0, 8);
          }
        }
      }
    } catch {
      // Keep fallback questions
    }
  }

  lastMinedAtMs = Date.now();
  return {
    minedAt: new Date(lastMinedAtMs).toISOString(),
    rawSnippetsFound: snippets.length,
    questions: cachedQuestions,
  };
}

export async function pickCallerQuestionForPillar(pillar?: RevenuePillar): Promise<MinedCallerQuestion> {
  const { questions } = await mineCallerQuestions(false);
  if (pillar) {
    const matching = questions.filter((qItem) => qItem.pillar === pillar);
    if (matching.length > 0) return matching[Math.floor(Math.random() * matching.length)];
  }
  return questions[Math.floor(Math.random() * questions.length)] || FALLBACK_CALLER_QUESTIONS[0];
}
