/**
 * I WILL GLOBAL INSURANCE & FINANCIAL SERVICES (IWG)
 * CMS & Advertising Compliance Gatekeeper
 * Strictly audits posts against CMS 42 CFR § 422.2267, FTC guidelines, and IWG brand standards.
 */

import type { ProductPillar, SocialPostPayload } from './types.ts';

export const CMS_MEDICARE_DISCLAIMER =
  'We do not offer every plan available in your area. Currently we represent 104+ organizations which offer over 1,500 products in your area. Please contact Medicare.gov, 1-800-MEDICARE, or your local State Health Insurance Program (SHIP) to get information on all of your options. Not affiliated with or endorsed by any government agency.';

export const OFFICIAL_IWG_PHONE = '(480) 331-9455';
export const OFFICIAL_IWG_RAW_PHONE = '+14803319455';

export const CMS_BANNED_WORDS = [
  'free coverage',
  'free medicare',
  'free insurance',
  'free plan',
  'free review',
  'free consultation',
  'no cost to you',
  'government endorsed',
  'government-sponsored',
  'official medicare program',
  '#1 plan',
  'number one plan',
  'best plan in arizona',
  'cheapest coverage guaranteed',
  'guaranteed lowest price',
];

export interface ComplianceAuditResult {
  passed: boolean;
  violations: string[];
  disclaimerAppended: boolean;
  cleanPayload: SocialPostPayload;
}

/**
 * Validates a social post against CMS advertising regulations and IWG CRM standards.
 */
export function auditPostCompliance(post: SocialPostPayload): ComplianceAuditResult {
  const violations: string[] = [];
  let disclaimerAppended = false;
  const clean = JSON.parse(JSON.stringify(post)) as SocialPostPayload;

  const textToScan = [
    clean.scroll_stopping_hook,
    clean.facebook_copy.story_copy,
    clean.instagram_caption.caption,
    clean.youtube_title_and_description.title,
    clean.youtube_title_and_description.description,
    ...(clean.video_script_and_visual_scenes?.map((s) => `${s.spoken_voiceover} ${s.on_screen_text}`) || []),
  ].join(' ').toLowerCase();

  // 1. Scan for banned CMS terms (excluding legitimate tax terms like 'tax-free')
  for (const banned of CMS_BANNED_WORDS) {
    if (textToScan.includes(banned)) {
      violations.push(`Found prohibited marketing term "${banned}" in content`);
    }
  }

  // Also ban standalone 'free' if not preceded by 'tax-'
  const standaloneFreeMatches = textToScan.match(/(?<!tax-)\bfree\b/gi);
  if (standaloneFreeMatches && standaloneFreeMatches.length > 0) {
    violations.push('Found prohibited marketing term "free" (CMS compliance requires "complimentary" or "no-obligation")');
  }

  // 2. Medicare-specific CMS multi-carrier disclaimer enforcement
  if (clean.product_pillar === 'medicare') {
    const hasDisclaimerInFb = clean.facebook_copy.story_copy.includes('We do not offer every plan');
    const hasDisclaimerInYt = clean.youtube_title_and_description.description.includes('We do not offer every plan');

    if (!hasDisclaimerInFb) {
      clean.facebook_copy.story_copy += `\n\n📌 Compliance Notice:\n${CMS_MEDICARE_DISCLAIMER}`;
      disclaimerAppended = true;
    }
    if (!hasDisclaimerInYt) {
      clean.youtube_title_and_description.description += `\n\nCompliance Notice:\n${CMS_MEDICARE_DISCLAIMER}`;
      disclaimerAppended = true;
    }
    clean.cms_disclaimer_included = true;
  }

  // 3. Verify Direct Lead-Capture Routing to (480) 331-9455
  const hasPhoneInFb = clean.facebook_copy.story_copy.includes('480') || clean.facebook_copy.phone_cta.includes('480');
  const hasPhoneInIg = clean.instagram_caption.caption.includes('480');
  const hasPhoneInYt = clean.youtube_title_and_description.description.includes('480') || clean.youtube_title_and_description.pinned_comment.includes('480');

  if (!hasPhoneInFb || !hasPhoneInIg || !hasPhoneInYt) {
    violations.push('Missing direct lead-capture phone CTA (480) 331-9455 across one or more platforms');
  }

  // 4. Verify No Lazy Openings
  const lazyOpenings = ['happy tuesday', 'happy monday', 'looking for insurance', 'hello everyone', 'did you know?'];
  const hookLower = clean.scroll_stopping_hook.toLowerCase();
  for (const lazy of lazyOpenings) {
    if (hookLower.startsWith(lazy)) {
      violations.push(`Lazy or low-converting opening hook detected: "${lazy}"`);
    }
  }

  const passed = violations.length === 0;
  clean.cms_compliance_check_passed = passed;

  return {
    passed,
    violations,
    disclaimerAppended,
    cleanPayload: clean,
  };
}
