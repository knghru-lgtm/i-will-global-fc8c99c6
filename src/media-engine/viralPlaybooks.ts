/**
 * FORTUNE-500 VIRAL INSURANCE CREATIVE ENGINE & 120+ ACTIVE 65+ SCENE MATRIX
 * (src/media-engine/viralPlaybooks.ts)
 *
 * Strictly Post-AEP & CMS-Compliant (ZERO mentions of AEP, Annual Enrollment Period, or Open Enrollment rush).
 * Encodes 6 high-converting Fortune-500 insurance creative frameworks + 120+ unique active 65+ scenarios
 * across 10 multicultural communities, with distinct platform-native copy for Facebook vs Instagram.
 */

import { CMS_MEDICARE_DISCLAIMER, OFFICIAL_IWG_PHONE } from '../../server/src/social/compliance.ts';
import { listRecentUsedScenes } from './uniquenessGuard.ts';

export const FORBIDDEN_POST_AEP_REGEX =
  /\b(AEP|Annual Enrollment Period|Open Enrollment rush|December 7 deadline|Dec\.?\s*7 deadline)\b/gi;

export function assertPostAepCompliant(text: string): string {
  return String(text || '')
    .replace(FORBIDDEN_POST_AEP_REGEX, 'complimentary plan and benefit review')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export const TEN_ETHNIC_COMMUNITIES = [
  'Black / African American seniors',
  'Hispanic / Latino seniors',
  'East Asian seniors',
  'Filipino / Southeast Asian seniors',
  'South Asian seniors',
  'Native American / Indigenous Southwest seniors',
  'Middle Eastern / North African seniors',
  'Native Hawaiian / Pacific Islander seniors',
  'White / Caucasian seniors',
  'Multicultural 65+ friend & family group',
] as const;

export const TWELVE_ACTIVITIES = [
  { slug: 'farmers-market', label: 'browsing vibrant heirloom produce and fresh flowers' },
  { slug: 'pickleball-doubles', label: 'playing energetic doubles pickleball with joyful high-fives' },
  { slug: 'botanical-walk', label: 'strolling along a sunlit desert botanical garden trail' },
  { slug: 'morning-espresso', label: 'enjoying morning coffee and fresh fruit together' },
  { slug: 'golf-fairway', label: 'teeing off and laughing on a lush green fairway' },
  { slug: 'family-cooking', label: 'cooking a colorful healthy meal with adult children and grandkids' },
  { slug: 'ebike-trail', label: 'riding comfort cruiser e-bikes along a scenic paved pathway' },
  { slug: 'art-ceramics', label: 'painting watercolors and shaping handmade pottery' },
  { slug: 'coastal-stroll', label: 'walking hand in hand with warm laughter during a getaway' },
  { slug: 'backyard-dinner', label: 'hosting a warm golden-hour patio dinner with close friends' },
  { slug: 'raised-bed-garden', label: 'harvesting ripe tomatoes and fragrant basil together' },
  { slug: 'acoustic-courtyard', label: 'enjoying live acoustic music and iced tea in warm sunlight' },
] as const;

export const TEN_SETTINGS = [
  { slug: 'scottsdale-terrace', label: 'on a sunlit Scottsdale terracotta patio at golden hour' },
  { slug: 'red-rock-overlook', label: 'beside a scenic Arizona red-rock canyon overlook at sunset' },
  { slug: 'palm-community-park', label: 'in a lush palm-lined neighborhood park with warm morning light' },
  { slug: 'sunlit-chef-kitchen', label: 'in a bright sunlit modern home kitchen with warm wood accents' },
  { slug: 'weekend-plaza-market', label: 'at a bustling open-air weekend artisan farmers market' },
  { slug: 'coastal-boardwalk', label: 'along a breezy sunlit Pacific coastal boardwalk at golden hour' },
  { slug: 'courtyard-bistro', label: 'at an intimate olive-tree courtyard cafe with dappled sunlight' },
  { slug: 'lakeside-dock', label: 'near a calm mountain lake wooden promenade in crisp morning sun' },
  { slug: 'community-studio', label: 'inside a sunlit neighborhood creative studio with floor-to-ceiling windows' },
  { slug: 'stringlight-garden', label: 'in a blooming desert-oasis backyard garden under warm evening sun' },
] as const;

// 10 communities x 12 activities x 10 settings = 1,200 unique active 65+ lifestyle combinations (120+ per community)
export interface ActiveSeniorScenario {
  ethnicGroup: string;
  activitySlug: string;
  settingSlug: string;
  cameraStyle: string;
  scenePrompt: string;
}

const CAMERA_STYLES = [
  'shot on 35mm Leica editorial lens, f/2.8 natural shallow depth of field, authentic silver hair and natural skin texture, warm golden-hour rim lighting, candid joyful motion, zero text or watermarks',
  'shot on 50mm Hasselblad lifestyle portrait lens, soft morning sunlight, genuine candid laughter, crisp editorial color grading, natural 65+ wrinkles and warmth, zero text or watermarks',
  'shot on 28mm documentary editorial lens, warm late-afternoon Arizona sunlight, rich natural textures, vibrant authentic lifestyle framing, zero text or watermarks',
];

export async function pickUnusedScenario(excludeKeys: Set<string> = new Set()): Promise<ActiveSeniorScenario> {
  const recent = await listRecentUsedScenes();
  const blockedSceneKeys = new Set<string>(excludeKeys);
  const recentGroups = recent.slice(0, 3).map((r) => r.ethnic_group);
  for (const r of recent) {
    blockedSceneKeys.add(`${r.activity_slug}::${r.setting_slug}`);
  }

  // Prefer communities not used in the last 3 posts
  const preferredGroups = TEN_ETHNIC_COMMUNITIES.filter((g) => !recentGroups.includes(g));
  const poolGroups = preferredGroups.length > 0 ? preferredGroups : [...TEN_ETHNIC_COMMUNITIES];

  const shuffledGroups = [...poolGroups].sort(() => Math.random() - 0.5);
  const shuffledActivities = [...TWELVE_ACTIVITIES].sort(() => Math.random() - 0.5);
  const shuffledSettings = [...TEN_SETTINGS].sort(() => Math.random() - 0.5);

  for (const ethnicGroup of shuffledGroups) {
    for (const act of shuffledActivities) {
      for (const set of shuffledSettings) {
        const key = `${act.slug}::${set.slug}`;
        if (blockedSceneKeys.has(key)) continue;
        const cameraStyle = CAMERA_STYLES[Math.floor(Math.random() * CAMERA_STYLES.length)];
        return {
          ethnicGroup,
          activitySlug: act.slug,
          settingSlug: set.slug,
          cameraStyle,
          scenePrompt: `Vibrant, active ${ethnicGroup} aged 65 to 74 ${act.label} ${set.label}, ${cameraStyle}.`,
        };
      }
    }
  }

  // Fallback with unique timestamped suffix if all 120 combinations were exhausted in 120 days
  const g = shuffledGroups[0];
  const act = shuffledActivities[0];
  const set = shuffledSettings[0];
  const cameraStyle = CAMERA_STYLES[0];
  return {
    ethnicGroup: g,
    activitySlug: `${act.slug}-${Date.now().toString(36).slice(-3)}`,
    settingSlug: set.slug,
    cameraStyle,
    scenePrompt: `Vibrant, active ${g} aged 65 to 74 ${act.label} ${set.label}, ${cameraStyle}.`,
  };
}

export type ViralArchetypeId =
  | 'lemonade_radical_clarity'
  | 'hidden_benefit_audit'
  | 'geico_statefarm_microstory'
  | 'scary_question_plainly'
  | 'one_tap_community_poll'
  | 'vindemiatrix_fastcut_reel';

export interface ViralArchetypeSpec {
  id: ViralArchetypeId;
  name: string;
  badge: string;
  headline: string;
  subheadline: string;
  ctaText: string;
  igKeyword: string;
  voiceoverScript?: string;
}

export const FORTUNE_500_VIRAL_ARCHETYPES: Record<ViralArchetypeId, ViralArchetypeSpec> = {
  lemonade_radical_clarity: {
    id: 'lemonade_radical_clarity',
    name: 'Lemonade-Style Radical Clarity Card',
    badge: '1 SHELF VS. 104+ CARRIERS',
    headline: '1 Captive Shelf vs. 104+ Carriers Checked for You.',
    subheadline: 'Complimentary 65+ benefit & doctor-network checkup — keep your trusted doctors with zero broker fee.',
    ctaText: `FREE 104+ CARRIER CHECKUP • CALL ${OFFICIAL_IWG_PHONE}`,
    igKeyword: 'DOCTORS',
  },
  hidden_benefit_audit: {
    id: 'hidden_benefit_audit',
    name: 'The Hidden Benefit Audit',
    badge: 'UNCLAIMED 65+ BENEFITS',
    headline: '3 Everyday Plan Benefits Most 65+ Members Never Activate.',
    subheadline: 'Dental, vision, OTC allowances & prescription savings — let us verify every benefit you already qualify for.',
    ctaText: `ACTIVATE YOUR BENEFITS • ${OFFICIAL_IWG_PHONE}`,
    igKeyword: 'BENEFITS',
  },
  geico_statefarm_microstory: {
    id: 'geico_statefarm_microstory',
    name: 'GEICO/State-Farm Relatable Micro-Story',
    badge: 'SMART 65+ CHECKUP',
    headline: 'You Check Every Avocado. Check Your Doctor Directory Too.',
    subheadline: 'A 10-minute complimentary plan review confirms your doctors and prescriptions stay covered without surprises.',
    ctaText: `COMPLIMENTARY REVIEW • ${OFFICIAL_IWG_PHONE}`,
    igKeyword: 'REVIEW',
  },
  scary_question_plainly: {
    id: 'scary_question_plainly',
    name: 'The Scary Question Answered Plainly',
    badge: 'PLAIN-ENGLISH CLARITY',
    headline: 'Does Checking Your Plan Benefits Cancel Your Doctor? No.',
    subheadline: 'Reviewing your coverage never changes your plan — keeping your doctors and prescriptions always comes first.',
    ctaText: `ZERO-PRESSURE REVIEW • ${OFFICIAL_IWG_PHONE}`,
    igKeyword: 'CLARITY',
  },
  one_tap_community_poll: {
    id: 'one_tap_community_poll',
    name: '1-Tap Community Poll / Micro-Engagement Trigger',
    badge: 'QUICK 65+ POLL',
    headline: 'Quick Check: Are All Your Specialists Still In-Network?',
    subheadline: 'Comment YES, NOT YET, or REVIEW — our licensed specialists verify your entire care team across 104+ carriers.',
    ctaText: `VERIFY YOUR SPECIALISTS • ${OFFICIAL_IWG_PHONE}`,
    igKeyword: 'REVIEW',
  },
  vindemiatrix_fastcut_reel: {
    id: 'vindemiatrix_fastcut_reel',
    name: '24-Second Vindemiatrix Fast-Cut Explainer Reel',
    badge: '24-SEC BENEFIT BRIEF',
    headline: 'Keep Your Doctors. Unlock Every Benefit You Deserve.',
    subheadline: 'Independent 104+ carrier complimentary plan & prescription checkup — $0 broker fee.',
    ctaText: `CALL SARAH 24/7 • ${OFFICIAL_IWG_PHONE}`,
    igKeyword: 'DOCTORS',
    voiceoverScript:
      "Most people never realize their current Medicare or 65-plus health plan has extra benefits sitting unused—or that doctor directories can shift quietly during the year. At I Will Global, we do quick, complimentary plan and benefit reviews across over one hundred and four top-rated carriers, making sure you keep your trusted doctors and prescriptions covered with zero pressure. Call us today at 480-331-9455.",
  },
};

export function pickDistinctArchetypesForPair(): {
  facebook: ViralArchetypeSpec;
  instagram: ViralArchetypeSpec;
} {
  const feedIds: ViralArchetypeId[] = [
    'lemonade_radical_clarity',
    'hidden_benefit_audit',
    'geico_statefarm_microstory',
    'scary_question_plainly',
    'one_tap_community_poll',
  ];
  const shuffled = [...feedIds].sort(() => Math.random() - 0.5);
  return {
    facebook: FORTUNE_500_VIRAL_ARCHETYPES[shuffled[0]],
    instagram: FORTUNE_500_VIRAL_ARCHETYPES[shuffled[1]],
  };
}

export function buildPlatformNativeCopy(params: {
  archetype: ViralArchetypeSpec;
  platform: 'facebook' | 'instagram';
  trackingUrl: string;
}): string {
  const { archetype, platform, trackingUrl } = params;

  if (platform === 'facebook') {
    const body = [
      `${archetype.headline}`,
      '',
      `Here is the difference between calling a single captive insurance company (1 shelf) versus having an independent licensed specialist run a complimentary plan and benefit review across 104+ top-rated carriers:`,
      '',
      `✅ Verify every primary care doctor, specialist, and preferred hospital remains in-network with zero surprises.`,
      `✅ Check that every extra benefit and allowance you qualify for is actually activated and working for you.`,
      `✅ Compare prescription tiers, Medicare Supplement options, or Special Enrollment opportunities side-by-side—with zero pressure and $0 broker fee.`,
      '',
      `Looking never changes your current coverage, and keeping your doctors always comes first.`,
      '',
      `📅 Book your complimentary 15-minute review: ${trackingUrl}`,
      `📞 Or call Sarah on our 24/7 Helpline: ${OFFICIAL_IWG_PHONE}`,
      '',
      CMS_MEDICARE_DISCLAIMER,
    ].join('\n');
    return assertPostAepCompliant(body);
  }

  // Instagram-native: scannable, save/share optimized, instant 1-word keyword trigger
  const igBody = [
    `${archetype.headline}`,
    '',
    `${archetype.subheadline}`,
    '',
    `Save this post so you remember to check 3 things this quarter:`,
    `1️⃣ Are all of your doctors & specialists still in-network?`,
    `2️⃣ Are your prescriptions on the lowest available copay tier?`,
    `3️⃣ Are you actually using every extra benefit built into your plan?`,
    '',
    `💬 Comment "${archetype.igKeyword}" or "REVIEW" below and our licensed team will send your complimentary 104+ carrier checklist.`,
    `📞 24/7 Helpline: ${OFFICIAL_IWG_PHONE}`,
    '',
    `${CMS_MEDICARE_DISCLAIMER}`,
    '',
    `#IWillGlobal #MedicareClarity #Active65Plus #KeepYourDoctors #RetirementWellness #ArizonaSeniors #PlanReview`,
  ].join('\n');
  return assertPostAepCompliant(igBody);
}
