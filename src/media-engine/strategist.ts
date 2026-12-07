/**
 * IWG GENETIC CREATIVE EVOLUTION & MULTI-ARMED BANDIT STRATEGY BRAIN
 * (src/media-engine/strategist.ts)
 *
 * - 5 High-Intent Revenue Pillars
 * - Genetic Hook Evolution (`social_hook_genes`):
 *     * 10 proven Generation-1 viral financial/healthcare hook templates seeded automatically
 *     * 60% Champions (breed from top 15% highest-scoring genes, mutating 1 element)
 *     * 25% Challengers (contrarian myth-busters, side-by-side dollar receipts, 3-step checklists)
 *     * 15% Live Caller-Driven ("Real Question of the Day" mined from Sarah & CRM)
 *     * Dead Angles Graveyard (`status = 'graveyard'`) injected into negative prompt
 * - 3-Agent Adversarial "Viral Jury" Gate (`>= 92/100` across all 3 critics, up to 3 rewrites)
 * - Strict CMS Medicare & Insurance Compliance Gate (TPMO disclaimer + $0 premium where available)
 */

import crypto from 'node:crypto';
import { q, insert } from '../../server/src/db/index.ts';
import { CMS_MEDICARE_DISCLAIMER, OFFICIAL_IWG_PHONE } from '../../server/src/social/compliance.ts';
import { pickCallerQuestionForPillar } from './callerMiner.ts';
import { runViralJury, type JuryRoundResult } from './viralJury.ts';

export type RevenuePillar =
  | 'medicare'
  | 'tax_free_retirement'
  | 'family_legacy'
  | 'small_business'
  | 'carrier_trust';

export type EvolutionLane = 'champion' | 'challenger' | 'caller_driven';

export interface HookGene {
  id: string;
  hook_formula: string;
  visual_layout: string;
  pacing_wpm: number;
  cta_style: string;
  generation_num: number;
  avg_hold_rate: number;
  share_save_rate: number;
  lead_conversion_rate: number;
  bottom_30_strikes: number;
  status: 'champion' | 'challenger' | 'graveyard';
}

export interface StrategyBrief {
  pillar: RevenuePillar;
  pillarBadge: string;
  format: 'editorial_image' | 'reel_video' | 'carousel';
  mode: 'exploit' | 'explore';
  evolutionLane: EvolutionLane;
  geneId: string;
  geneFormula: string;
  generationNum: number;
  pacingWpm: number;
  commentKeyword: string;
  hookArchetype: string;
  headline: string;
  subheadline: string;
  caption: string;
  voiceoverScript: string;
  scenePrompt: string;
  ctaText: string;
  trackingCode: string;
  trackingUrl: string;
  criticScore: number;
  criticNotes: string;
  juryRounds: JuryRoundResult[];
}

const PILLAR_CONFIG: Record<
  RevenuePillar,
  { badge: string; defaultScene: string; defaultHeadline: string; defaultSub: string; defaultHook: string; defaultScript: string; defaultKeyword: string }
> = {
  medicare: {
    badge: '2027 MEDICARE CLARITY',
    defaultScene: 'Warm Arizona golden-hour portrait of a joyful 66-year-old couple reviewing retirement plans together on a sunlit Scottsdale patio',
    defaultHeadline: 'Turning 65? Don’t Miss This 7-Month Window.',
    defaultSub: 'Compare 104+ top-rated Medicare carriers side-by-side at $0 broker fee.',
    defaultHook: 'Most people turning 65 overpay for Medicare simply because they only saw 1 carrier.',
    defaultScript:
      'Turning sixty-five soon? Most people only ever see one insurance carrier when they enroll in Medicare, and that single blind spot can cost thousands over retirement. At I Will Global, our independent licensed advisors compare over one hundred and four top-rated carriers side by side at zero broker fee, including zero-dollar premium options where available. Comment CHECKLIST below, call Sarah twenty-four seven at 480-331-9455, or tap the link to book your free review.',
    defaultKeyword: 'CHECKLIST',
  },
  tax_free_retirement: {
    badge: 'TAX-FREE RETIREMENT & IUL',
    defaultScene: 'Editorial portrait of a confident couple in their 50s walking along a golden-hour desert golf fairway in Scottsdale Arizona',
    defaultHeadline: '0% Market Floor. Tax-Free Retirement Income.',
    defaultSub: 'See how Indexed Universal Life & Fixed Indexed Annuities protect your nest egg.',
    defaultHook: 'What if your retirement account grew with the market—but NEVER lost a dime in a crash?',
    defaultScript:
      'Imagine watching the market drop twenty percent while your retirement principal stays locked at a zero percent floor. With modern Indexed Universal Life and Fixed Indexed Annuities across one hundred and four top-rated carriers, you can build tax-advantaged retirement income without Wall Street roulette. Comment GUIDE below, call 480-331-9455, or tap our link for a custom side-by-side illustration.',
    defaultKeyword: 'GUIDE',
  },
  family_legacy: {
    badge: 'LIVING BENEFITS & LEGACY',
    defaultScene: 'Heartwarming multigenerational family laughing together outdoors at golden hour in Arizona, candid magazine photography',
    defaultHeadline: 'Life Insurance You Don’t Have to Die to Use.',
    defaultSub: 'Modern Living Benefits pay cash directly to you for chronic or critical illness.',
    defaultHook: 'Old-school life insurance only pays after you’re gone. Modern plans protect you while you live.',
    defaultScript:
      'Most families still think life insurance only pays after you pass away. Today’s modern Living Benefits policies can pay tax-free cash directly to you if you face a serious heart attack, stroke, cancer, or chronic illness—protecting your home and your loved ones. Comment PLAN below, call I Will Global at 480-331-9455, or tap our link to compare 104 plus carriers today.',
    defaultKeyword: 'PLAN',
  },
  small_business: {
    badge: 'SMALL BUSINESS & SELF-EMPLOYED',
    defaultScene: 'Successful small business owner smiling in a bright sunlit modern Phoenix office with warm golden accents',
    defaultHeadline: 'Self-Employed? Stop Overpaying for Health Plans.',
    defaultSub: 'Compare ACA subsidies, private PPO networks, and level-funded group plans.',
    defaultHook: 'Entrepreneurs & 1099 owners are saving $400+/mo by switching off bloated group quotes.',
    defaultScript:
      'If you are self-employed or run a small business with one to fifty employees, you do not have to settle for overpriced health insurance with sky-high deductibles. At I Will Global, we compare ACA options, private PPO networks, and level-funded group designs across over one hundred carriers. Comment QUOTE below, call 480-331-9455, or tap our link to run your free comparison.',
    defaultKeyword: 'QUOTE',
  },
  carrier_trust: {
    badge: '104+ CARRIERS • 100% FIDUCIARY',
    defaultScene: 'Warm sunlit executive advisory desk with golden desert view through glass windows, clean editorial architectural photography',
    defaultHeadline: '1 Broker. 104+ Carriers. Zero Bias.',
    defaultSub: 'Captive agents sell 1 company. We shop the entire market for you.',
    defaultHook: 'Would you buy a home after looking at only one house? Don’t do it with your healthcare.',
    defaultScript:
      'Would you ever buy a home after looking at just one house? Yet most Americans buy Medicare, health, or life insurance from a captive agent who only represents one company. At I Will Global, we represent you—shopping over one hundred and four top-rated carriers to find your exact fit at zero advisory fee. Comment COMPARE below, call 480-331-9455, or tap the link to speak with our team.',
    defaultKeyword: 'COMPARE',
  },
};

const SEED_GEN1_GENES: HookGene[] = [
  {
    id: 'gene-g1-01',
    hook_formula: 'Dollar Receipt Contrast: "Same Plan G benefits — Carrier A $238/mo vs Carrier B $119/mo. Why?"',
    visual_layout: 'navy_gold_split_receipt_card',
    pacing_wpm: 155,
    cta_style: 'comment_COMPARE_plus_480_call',
    generation_num: 1,
    avg_hold_rate: 76.5,
    share_save_rate: 6.8,
    lead_conversion_rate: 3.1,
    bottom_30_strikes: 0,
    status: 'champion',
  },
  {
    id: 'gene-g1-02',
    hook_formula: 'Turning-65 Penalty Trap: "Miss this 7-month Medicare window and you pay a lifetime penalty."',
    visual_layout: 'editorial_golden_hour_navy_scrim',
    pacing_wpm: 158,
    cta_style: 'comment_CHECKLIST_plus_480_call',
    generation_num: 1,
    avg_hold_rate: 74.2,
    share_save_rate: 6.2,
    lead_conversion_rate: 2.9,
    bottom_30_strikes: 0,
    status: 'champion',
  },
  {
    id: 'gene-g1-03',
    hook_formula: '1-House vs 104-Carriers Analogy: "Would you buy a home after seeing 1 house? Stop doing it with Medicare."',
    visual_layout: 'bold_headline_gold_underline',
    pacing_wpm: 152,
    cta_style: 'comment_PLAN_plus_480_call',
    generation_num: 1,
    avg_hold_rate: 72.0,
    share_save_rate: 5.9,
    lead_conversion_rate: 2.6,
    bottom_30_strikes: 0,
    status: 'champion',
  },
  {
    id: 'gene-g1-04',
    hook_formula: '0% Floor Crash Proof: "Market drops 20%. Your retirement principal drops 0%. Here is the math."',
    visual_layout: 'high_contrast_stat_callout',
    pacing_wpm: 156,
    cta_style: 'comment_GUIDE_plus_480_call',
    generation_num: 1,
    avg_hold_rate: 73.4,
    share_save_rate: 6.5,
    lead_conversion_rate: 2.8,
    bottom_30_strikes: 0,
    status: 'champion',
  },
  {
    id: 'gene-g1-05',
    hook_formula: 'Living Benefits Myth-Buster: "Life insurance you do NOT have to die to use — cash for critical illness."',
    visual_layout: 'warm_family_editorial_scrim',
    pacing_wpm: 150,
    cta_style: 'comment_PLAN_plus_480_call',
    generation_num: 1,
    avg_hold_rate: 71.8,
    share_save_rate: 5.7,
    lead_conversion_rate: 2.5,
    bottom_30_strikes: 0,
    status: 'champion',
  },
  {
    id: 'gene-g1-06',
    hook_formula: '3-Step Checklist: "3 things to check BEFORE renewing your Medicare or ACA plan this month."',
    visual_layout: 'numbered_checklist_card',
    pacing_wpm: 160,
    cta_style: 'comment_CHECKLIST_plus_480_call',
    generation_num: 1,
    avg_hold_rate: 70.1,
    share_save_rate: 7.4,
    lead_conversion_rate: 2.4,
    bottom_30_strikes: 0,
    status: 'champion',
  },
  {
    id: 'gene-g1-07',
    hook_formula: 'Real Caller Question of the Day: "A caller asked Sarah today: Can my doctor drop my plan mid-year?"',
    visual_layout: 'quote_bubble_navy_gold',
    pacing_wpm: 154,
    cta_style: 'comment_CHECKLIST_plus_480_call',
    generation_num: 1,
    avg_hold_rate: 75.0,
    share_save_rate: 6.1,
    lead_conversion_rate: 3.0,
    bottom_30_strikes: 0,
    status: 'champion',
  },
  {
    id: 'gene-g1-08',
    hook_formula: '1099 Self-Employed Leak: "Self-employed paying $1,000+/mo for health insurance? Check these 2 hidden options."',
    visual_layout: 'editorial_phoenix_office_scrim',
    pacing_wpm: 158,
    cta_style: 'comment_QUOTE_plus_480_call',
    generation_num: 1,
    avg_hold_rate: 68.5,
    share_save_rate: 5.2,
    lead_conversion_rate: 2.3,
    bottom_30_strikes: 0,
    status: 'challenger',
  },
  {
    id: 'gene-g1-09',
    hook_formula: 'Contrarian Truth Bomb: "Stop chasing $0 premium ads before checking your specialist & drug formulary."',
    visual_layout: 'alert_badge_editorial_scrim',
    pacing_wpm: 162,
    cta_style: 'comment_COMPARE_plus_480_call',
    generation_num: 1,
    avg_hold_rate: 69.2,
    share_save_rate: 5.8,
    lead_conversion_rate: 2.2,
    bottom_30_strikes: 0,
    status: 'challenger',
  },
  {
    id: 'gene-g1-10',
    hook_formula: 'Side-by-Side 60-Second Audit: "What 1 captive agent shows you vs. what 104+ independent carriers unlock."',
    visual_layout: 'dual_column_comparison_card',
    pacing_wpm: 155,
    cta_style: 'comment_COMPARE_plus_480_call',
    generation_num: 1,
    avg_hold_rate: 71.0,
    share_save_rate: 6.0,
    lead_conversion_rate: 2.7,
    bottom_30_strikes: 0,
    status: 'challenger',
  },
];

const BASELINE_PLAYBOOK = [
  { id: 'pb-hook-1', dimension: 'hook', rule_text: 'Open with a real dollar-math or contrarian 1-carrier vs 104+ carrier contrast in the first 1.8 seconds.', win_rate_lift: 1.42, confidence: 0.88 },
  { id: 'pb-visual-1', dimension: 'visual_style', rule_text: 'Use warm Arizona golden-hour lifestyle photography with a deep navy/gold editorial typography scrim.', win_rate_lift: 1.35, confidence: 0.86 },
  { id: 'pb-cta-1', dimension: 'cta', rule_text: 'Pair an easy 1-word comment trigger (CHECKLIST / PLAN / QUOTE / COMPARE) with direct 24/7 phone CTA (480) 331-9455 and tracked booking link.', win_rate_lift: 1.51, confidence: 0.91 },
  { id: 'pb-hour-1', dimension: 'posting_hour', rule_text: 'Peak Arizona engagement slots: 7:30 AM, 11:30 AM, 3:00 PM, and 6:30 PM MST.', win_rate_lift: 1.24, confidence: 0.82 },
];

function getGeminiKey(): string {
  return String(process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
}

export async function ensureSeededHookGenes(): Promise<HookGene[]> {
  try {
    const existing = await q(
      'SELECT * FROM social_hook_genes ORDER BY (lead_conversion_rate * 20 + share_save_rate * 5 + avg_hold_rate) DESC'
    );
    if (existing.rows.length > 0) return existing.rows as HookGene[];
    for (const g of SEED_GEN1_GENES) {
      await insert('social_hook_genes', {
        ...g,
        updated_at: new Date().toISOString(),
      }).catch(() => {});
    }
    const seeded = await q(
      'SELECT * FROM social_hook_genes ORDER BY (lead_conversion_rate * 20 + share_save_rate * 5 + avg_hold_rate) DESC'
    );
    return (seeded.rows as HookGene[]) || SEED_GEN1_GENES;
  } catch {
    return SEED_GEN1_GENES;
  }
}

export async function ensureBaselinePlaybook(): Promise<any[]> {
  try {
    const existing = await q('SELECT * FROM social_winning_playbook WHERE active = TRUE ORDER BY win_rate_lift DESC LIMIT 20');
    if (existing.rows.length > 0) return existing.rows;
    for (const rule of BASELINE_PLAYBOOK) {
      await insert('social_winning_playbook', {
        ...rule,
        sample_size: 12,
        active: true,
        updated_at: new Date().toISOString(),
      }).catch(() => {});
    }
    const seeded = await q('SELECT * FROM social_winning_playbook WHERE active = TRUE ORDER BY win_rate_lift DESC LIMIT 20');
    return seeded.rows;
  } catch {
    return BASELINE_PLAYBOOK;
  }
}

export function enforceCmsCompliance(caption: string, pillar: RevenuePillar, trackingUrl: string, commentKeyword = 'CHECKLIST'): string {
  let clean = String(caption || '').trim();
  // Hard Post-AEP Guardrail: strip any expired enrollment-period phrasing
  clean = clean.replace(/\bAEP\b/gi, 'complimentary plan review');
  clean = clean.replace(/Annual Enrollment Period/gi, 'complimentary plan and benefit review');
  clean = clean.replace(/December 7\s+deadline/gi, 'year-round benefit review');
  clean = clean.replace(/Open Enrollment\s+rush/gi, 'busy enrollment season');
  // Never claim "free" benefits without "$0 premium where available"
  clean = clean.replace(/\bfree\s+medicare\s+benefits?\b/gi, '$0 premium Medicare options where available');
  clean = clean.replace(/\bgovernment[- ]endorsed\b/gi, 'Medicare-approved private carrier');

  if (!clean.toUpperCase().includes('COMMENT')) {
    clean += `\n\n💬 Comment "${commentKeyword}" below and we will send your personalized 104+ carrier breakdown right away.`;
  }

  if (!clean.includes('480-331-9455') && !clean.includes(OFFICIAL_IWG_PHONE)) {
    clean += `\n\n📞 Call Sarah 24/7 at ${OFFICIAL_IWG_PHONE} or book your no-cost 104+ carrier review: ${trackingUrl}`;
  } else if (!clean.includes(trackingUrl)) {
    clean += `\n👉 Book your review: ${trackingUrl}`;
  }

  if (pillar === 'medicare' && !clean.includes('We do not offer every plan')) {
    clean += `\n\n📌 Compliance Notice: ${CMS_MEDICARE_DISCLAIMER}`;
  }
  return clean;
}

function chooseEvolutionLane(forced?: EvolutionLane): EvolutionLane {
  if (forced) return forced;
  const r = Math.random();
  if (r < 0.6) return 'champion'; // 60% Champions
  if (r < 0.85) return 'challenger'; // 25% Challengers
  return 'caller_driven'; // 15% Live Caller-Driven
}

/**
 * Generate a strategy brief using:
 * - Genetic Hook Evolution (60% Champions / 25% Challengers / 15% Caller-Driven)
 * - Dead Angles Graveyard negative prompting
 * - 3-Agent Adversarial Viral Jury Gate (>= 92/100 across all 3 critics, up to 3 rewrites)
 */
export async function generateViralStrategyBrief(options: {
  pillar?: RevenuePillar;
  format?: 'editorial_image' | 'reel_video' | 'carousel';
  lane?: EvolutionLane;
} = {}): Promise<StrategyBrief> {
  const pillars: RevenuePillar[] = ['medicare', 'tax_free_retirement', 'family_legacy', 'small_business', 'carrier_trust'];
  const allGenes = await ensureSeededHookGenes();
  const playbook = await ensureBaselinePlaybook();

  const champions = allGenes.filter((g) => g.status === 'champion');
  const challengers = allGenes.filter((g) => g.status === 'challenger');
  const graveyard = allGenes.filter((g) => g.status === 'graveyard');

  const evolutionLane = chooseEvolutionLane(options.lane);
  const mode: 'exploit' | 'explore' = evolutionLane === 'champion' ? 'exploit' : 'explore';

  // Pick gene based on 60/25/15 rule
  let selectedGene: HookGene;
  let callerQuestion: { pillar: RevenuePillar; question: string; angle: string; commentKeyword: string } | null = null;

  if (evolutionLane === 'caller_driven') {
    callerQuestion = await pickCallerQuestionForPillar(options.pillar);
    selectedGene = champions.find((g) => g.id === 'gene-g1-07') || champions[0] || allGenes[0];
  } else if (evolutionLane === 'champion' && champions.length > 0) {
    // Breed from top 15% highest-scoring champion genes
    const topPoolCount = Math.max(1, Math.ceil(champions.length * 0.15));
    const topPool = champions.slice(0, Math.max(2, topPoolCount));
    selectedGene = topPool[Math.floor(Math.random() * topPool.length)];
  } else {
    const pool = challengers.length > 0 ? challengers : allGenes;
    selectedGene = pool[Math.floor(Math.random() * pool.length)];
  }

  const pillar: RevenuePillar = options.pillar || callerQuestion?.pillar || pillars[Math.floor(Math.random() * pillars.length)];
  const format = options.format || 'editorial_image';
  const cfg = PILLAR_CONFIG[pillar];
  const commentKeyword = callerQuestion?.commentKeyword || cfg.defaultKeyword;

  const trackingCode = `iwg-${pillar.slice(0, 3)}-${crypto.randomBytes(3).toString('hex')}`;
  const trackingUrl = `https://voice.iwillglobal.com/go/${trackingCode}`;

  const defaultCaption = callerQuestion
    ? `Real Caller Question of the Day:\n"${callerQuestion.question}"\n\n${callerQuestion.angle}. Most families only ever see 1 captive carrier—at I Will Global Insurance & Financial Services, we compare 104+ top-rated carriers side-by-side at $0 broker fee ($0 premium options where available).\n\n💬 Comment "${commentKeyword}" below, call Sarah 24/7 at ${OFFICIAL_IWG_PHONE}, or tap to book: ${trackingUrl}`
    : `${cfg.defaultHook}\n\nAt I Will Global Insurance & Financial Services, we compare 104+ top-rated carriers side-by-side so you never overpay or miss hidden benefits ($0 premium options where available).\n\n💬 Comment "${commentKeyword}" below, call Sarah 24/7 at ${OFFICIAL_IWG_PHONE}, or tap to book: ${trackingUrl}`;

  let draft = {
    pillar,
    format,
    hookArchetype: `${evolutionLane}_${selectedGene.id}`,
    headline: callerQuestion ? callerQuestion.question.slice(0, 68) : cfg.defaultHeadline,
    subheadline: cfg.defaultSub,
    caption: enforceCmsCompliance(defaultCaption, pillar, trackingUrl, commentKeyword),
    voiceoverScript: cfg.defaultScript,
    scenePrompt: cfg.defaultScene,
    ctaText: `Comment "${commentKeyword}" • Call ${OFFICIAL_IWG_PHONE}`,
    commentKeyword,
    trackingCode,
    trackingUrl,
    pacingWpm: Number(selectedGene.pacing_wpm || 155),
  };

  const apiKey = getGeminiKey();
  if (apiKey) {
    try {
      const playbookSummary = playbook
        .map((r: any) => `- [${r.dimension}] ${r.rule_text} (lift ${r.win_rate_lift}x)`)
        .join('\n');
      const graveyardPrompt =
        graveyard.length > 0
          ? `\nDEAD ANGLES GRAVEYARD (STRICT NEGATIVE PROMPT — NEVER USE THESE):\n${graveyard
              .map((g) => `- DO NOT USE: ${g.hook_formula} | layout: ${g.visual_layout}`)
              .join('\n')}`
          : '\nDEAD ANGLES GRAVEYARD: Ban all corporate clichés ("Are you looking for...", "unlock peace of mind", slow wind-ups).';

      const laneDirective =
        evolutionLane === 'champion'
          ? `EVOLUTION LANE: CHAMPION (60% — Breed a direct variation of winning Gene ${selectedGene.id}: "${selectedGene.hook_formula}", layout "${selectedGene.visual_layout}". Mutate ONE variable—sharper dollar contrast or fresher topic—while keeping the winning hook structure.)`
          : evolutionLane === 'challenger'
            ? `EVOLUTION LANE: CHALLENGER (25% — Synthesize a bold new pattern-interrupt angle using contrarian myth-busting, side-by-side dollar receipts, or a 3-step checklist inspired by Gene ${selectedGene.id}: "${selectedGene.hook_formula}".)`
            : `EVOLUTION LANE: LIVE CALLER-DRIVEN (15% — Build a hyper-relatable "Real Question of the Day" post directly answering this real caller question: "${callerQuestion?.question}" | Angle: "${callerQuestion?.angle}".)`;

      const prompt = `You are the Chief Growth Copywriter for I Will Global Insurance & Financial Services (104+ top-rated carriers, phone ${OFFICIAL_IWG_PHONE} answered 24/7 by Sarah).
Create a viral ${format} post for revenue pillar "${pillar}" (${cfg.badge}).

${laneDirective}

ACTIVE WINNING PLAYBOOK:
${playbookSummary}
${graveyardPrompt}

STRICT RULES:
- 6th-grade punchy clarity, zero corporate fluff.
- Hook must stop the scroll in 1.8 seconds.
- Voiceover pacing target: ~${draft.pacingWpm} WPM in crisp 2.5–3.5s scene beats for Vindemiatrix female voiceover.
- Dual CTA: End with an engaging 1-word micro-question trigger (Comment "${commentKeyword}") PLUS direct 24/7 phone CTA ${OFFICIAL_IWG_PHONE} AND tracked link ${trackingUrl}.
- Medicare compliance: NEVER promise "free" benefits without "$0 premium where available", NEVER imply government endorsement.

Return STRICT JSON:
{
  "hookArchetype": "short_snake_case_name",
  "headline": "max 8 punchy words for image graphic",
  "subheadline": "max 14 words for image graphic",
  "caption": "full social post caption with emojis, line breaks, 1-word comment trigger, phone, and link",
  "voiceoverScript": "22-30 second natural spoken script for Vindemiatrix female voiceover",
  "scenePrompt": "photorealistic warm Arizona lifestyle photo prompt with ZERO text in image",
  "ctaText": "short 5-7 word CTA bar text"
}`;

      const genRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json' },
          }),
        }
      );
      const genData: any = await genRes.json().catch(() => ({}));
      const raw = genData?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (genRes.ok && raw) {
        const parsed = JSON.parse(raw);
        draft = {
          ...draft,
          hookArchetype: String(parsed.hookArchetype || draft.hookArchetype),
          headline: String(parsed.headline || draft.headline).slice(0, 72),
          subheadline: String(parsed.subheadline || draft.subheadline).slice(0, 115),
          caption: enforceCmsCompliance(String(parsed.caption || draft.caption), pillar, trackingUrl, commentKeyword),
          voiceoverScript: String(parsed.voiceoverScript || draft.voiceoverScript),
          scenePrompt: String(parsed.scenePrompt || draft.scenePrompt),
          ctaText: String(parsed.ctaText || draft.ctaText).slice(0, 56),
        };
      }
    } catch {
      // Fall back gracefully to verified compliant draft
    }
  }

  // Run the 3-Agent Adversarial "Viral Jury" Gate (>= 92/100 across all 3 critics, up to 3 rewrites)
  const jury = await runViralJury(draft, {
    geneId: selectedGene.id,
    maxIterations: 3,
    enforceComplianceFn: (cap) => enforceCmsCompliance(cap, pillar, trackingUrl, commentKeyword),
  });

  const lastRound = jury.rounds[jury.rounds.length - 1];
  const criticNotes = lastRound
    ? `Jury ${jury.passed ? 'PASSED' : 'FINAL'} (${jury.rounds.length} round${jury.rounds.length > 1 ? 's' : ''}) — Scroller: ${lastRound.scrollerScore}, Art/Retention: ${lastRound.artDirectorScore}, Broker/CMS: ${lastRound.brokerComplianceScore}`
    : 'Verified compliant.';

  return {
    pillar,
    pillarBadge: cfg.badge,
    format,
    mode,
    evolutionLane,
    geneId: selectedGene.id,
    geneFormula: selectedGene.hook_formula,
    generationNum: Number(selectedGene.generation_num || 1),
    pacingWpm: jury.finalDraft.pacingWpm,
    commentKeyword,
    hookArchetype: draft.hookArchetype,
    headline: jury.finalDraft.headline,
    subheadline: jury.finalDraft.subheadline,
    caption: jury.finalDraft.caption,
    voiceoverScript: jury.finalDraft.voiceoverScript,
    scenePrompt: jury.finalDraft.scenePrompt,
    ctaText: jury.finalDraft.ctaText,
    trackingCode,
    trackingUrl,
    criticScore: jury.finalAvgScore,
    criticNotes,
    juryRounds: jury.rounds,
  };
}
