/**
 * I WILL GLOBAL INSURANCE & FINANCIAL SERVICES (IWG)
 * MASTER AUTONOMOUS CONTENT GENERATOR
 * Platform-Native, Multi-Pillar Daily Content Generation Engine
 */

import { auditPostCompliance } from './compliance.ts';
import type {
  DailySocialBatch,
  ProductPillar,
  SlotTimeMst,
  SocialPostPayload,
  VisualScene,
} from './types.ts';

export class ContentGenerator {
  /**
   * Generates a complete daily batch of 3 to 5 platform-native posts.
   * Rotates product pillars dynamically so no two consecutive posts share the same pillar.
   */
  public static generateDailyBatch(dateMst: string, count: number = 5): DailySocialBatch {
    const slots: { slot: SlotTimeMst; pillar: ProductPillar; format: any }[] = [
      {
        slot: '7:30 AM MST',
        pillar: 'medicare',
        format: 'short_form_video',
      },
      {
        slot: '11:30 AM MST',
        pillar: 'long_term_care',
        format: 'clarity_carousel',
      },
      {
        slot: '3:00 PM MST',
        pillar: 'health_plans',
        format: 'client_win_story',
      },
      {
        slot: '6:30 PM MST',
        pillar: 'wealth_accumulation',
        format: 'evening_check_in',
      },
      {
        slot: '8:00 PM MST',
        pillar: 'medicare',
        format: 'rapid_faq_prompt',
      },
    ];

    const selectedSlots = slots.slice(0, Math.max(3, Math.min(5, count)));
    const posts: SocialPostPayload[] = [];

    for (let i = 0; i < selectedSlots.length; i++) {
      const { slot, pillar, format } = selectedSlots[i];
      const rawPost = this.buildPost(dateMst, slot, pillar, format, i + 1);
      const audit = auditPostCompliance(rawPost);
      posts.push(audit.cleanPayload);
    }

    return {
      date_mst: dateMst,
      generated_at_iso: new Date().toISOString(),
      total_posts: posts.length,
      compliance_verified: posts.every((p) => p.cms_compliance_check_passed),
      posts,
    };
  }

  private static buildPost(
    dateMst: string,
    slot: SlotTimeMst,
    pillar: ProductPillar,
    format: any,
    index: number
  ): SocialPostPayload {
    const id = `iwg-post-${dateMst}-${index}`;

    switch (slot) {
      case '7:30 AM MST':
        return this.buildSlot1MorningHook(id, dateMst, slot, pillar);
      case '11:30 AM MST':
        return this.buildSlot2ClarityCarousel(id, dateMst, slot, pillar);
      case '3:00 PM MST':
        return this.buildSlot3ClientWin(id, dateMst, slot, pillar);
      case '6:30 PM MST':
        return this.buildSlot4EveningCheckIn(id, dateMst, slot, pillar);
      case '8:00 PM MST':
      default:
        return this.buildSlot5RapidFaq(id, dateMst, slot, pillar);
    }
  }

  // ============================================================================
  // SLOT 1: 7:30 AM MST | "The Morning Wake-Up Hook" (Reels / Shorts)
  // ============================================================================
  private static buildSlot1MorningHook(
    id: string,
    dateMst: string,
    slot: SlotTimeMst,
    pillar: ProductPillar
  ): SocialPostPayload {
    const hook =
      'Turning 65 in the next 6 months? Miss this exact 7-month window and you could trigger a lifelong Part B penalty...';

    const scenes: VisualScene[] = [
      {
        timestamp: '0:00 - 0:03',
        scene_description:
          'Medium close-up of a sharp, empathetic advisor holding a calendar with a red circled date. Fast push-in.',
        on_screen_text: '⚠️ TURNING 65? WATCH THIS FIRST',
        spoken_voiceover:
          'Turning 65 in the next 6 months? If nobody has warned you about the 7-month Initial Enrollment Window, pay close attention.',
      },
      {
        timestamp: '0:03 - 0:12',
        scene_description:
          'B-roll cut: Senior couple looking puzzled at stacks of colorful insurance junk mail, shaking their heads.',
        on_screen_text: '❌ 10% Part B Penalty FOR LIFE',
        spoken_voiceover:
          'Most people get flooded with 50 different mailers. But if you miss your specific window without creditable coverage, Medicare adds a permanent 10% penalty to your Part B premium for every year you delayed.',
      },
      {
        timestamp: '0:12 - 0:24',
        scene_description:
          'Advisor at a modern desk pointing to a screen comparing 104+ national carriers side-by-side.',
        on_screen_text: '💡 Compare 104+ Carriers In Minutes',
        spoken_voiceover:
          'Even worse, calling just one insurance company means you only see their single product. At I Will Global, we compare 104+ top carriers side-by-side to make sure your doctors and prescriptions are protected.',
      },
      {
        timestamp: '0:24 - 0:32',
        scene_description:
          'Clean graphic displaying (480) 331-9455 with a friendly AI receptionist icon (Sarah) and booking confirmation screen.',
        on_screen_text: '📞 Call (480) 331-9455 | 24/7 Sarah Voice AI',
        spoken_voiceover:
          'Want our step-by-step Turning 65 Checklist? Call our office at (480) 331-9455 right now. Our 24/7 assistant Sarah will lock in a zero-pressure review with a licensed advisor.',
      },
    ];

    return {
      id,
      date_mst: dateMst,
      slot_time_mst: slot,
      product_pillar: pillar,
      format: 'short_form_video',
      scroll_stopping_hook: hook,
      video_script_and_visual_scenes: scenes,
      image_or_carousel_prompt:
        'Professional, warm 9:16 vertical video thumbnail: an experienced independent insurance advisor at a bright Arizona office desk, pointing to a clean timeline graphic with "Turning 65? Avoid The Penalty", modern typography, cinematic lighting.',
      facebook_copy: {
        story_copy: `Turning 65 soon? There’s one date you cannot afford to miss. ⏳

When you approach 65, your Initial Enrollment Period is strictly 7 months: 3 months before your birthday month, your birthday month, and 3 months after.

Miss it without qualifying employer coverage, and Medicare assesses a 10% Part B penalty for every 12-month period you were eligible but didn’t enroll. And that penalty sticks with you for life.

The biggest mistake we see? Calling a single "captive" insurance company. They can only sell you their own plan—even if your preferred doctor or hospital is out-of-network.

At I Will Global, we are an independent brokerage representing 104+ national carriers. We check your doctors, medications, and budget against every available option so you never face costly surprises.

👉 Have questions about your enrollment window?
Call our direct office line right now at (480) 331-9455. Our 24/7 receptionist Sarah will confirm a telephone appointment with one of our licensed advisors during normal business hours (Mon–Fri 8am–5pm MST).`,
        first_comment_link:
          'https://iwillglobal.com/medicare-checklist?utm_source=facebook&utm_medium=reel&utm_campaign=turning65_penalty',
        phone_cta: 'Call (480) 331-9455 to schedule your turning-65 consultation.',
      },
      instagram_caption: {
        caption: `Turning 65 in the next 6 months? 🛑 Do NOT let the Medicare 7-month window slip by.

A single missed deadline can add a lifetime 10% surcharge to your monthly Part B premium. 

Before you respond to stacks of mailers from single-carrier companies, know your rights. At I Will Global, we compare 104+ top carriers side-by-side to make sure your doctors, hospitals, and prescriptions stay covered without surprise bills.

💬 Comment "MEDICARE" below and we’ll DM you our complimentary 2026 Turning-65 Enrollment Checklist!
Or call our office directly at (480) 331-9455 to book an appointment with a licensed independent advisor.`,
        burned_in_captions_preview: [
          'TURNING 65 IN 6 MONTHS?',
          'The 7-Month Window You Cannot Miss',
          'Avoid Lifelong Part B Penalties',
          'Compare 104+ Carriers Side-By-Side',
          'Call (480) 331-9455',
        ],
        comment_trigger_keyword: 'MEDICARE',
        hashtags: [
          '#MedicareTurning65',
          '#MedicareSupplement',
          '#MedicareAdvantage',
          '#RetirementPlanning',
          '#ArizonaSeniors',
          '#HealthcareCoverage',
          '#IWillGlobal',
        ],
      },
      youtube_title_and_description: {
        title: 'Turning 65? Avoid the LIFETIME Medicare Part B Penalty! #Shorts',
        description: `Are you turning 65 in the next 6 months? Missing your 7-month Initial Enrollment Period can trigger a permanent 10% penalty on your Medicare Part B premium. 

In this video, discover:
1. The exact 7-month enrollment timeline.
2. Why shopping a single captive carrier costs you more.
3. How comparing 104+ carriers protects your doctor network and prescription costs.

📞 Need personal guidance? Call I Will Global 24/7 at (480) 331-9455.
Sarah, our AI receptionist, will confirm a phone appointment with a licensed advisor.`,
        pinned_comment:
          'Turning 65? Call (480) 331-9455 or visit https://iwillglobal.com to book your telephone consultation with an independent advisor representing 104+ carriers.',
        tags: [
          'medicare turning 65',
          'medicare penalty part b',
          'medicare supplement vs advantage',
          'i will global',
          'arizona medicare advisor',
        ],
      },
      cms_compliance_check_passed: true,
      cms_disclaimer_included: true,
      crm_cta_tracking_tag: 'FB_REEL_MED_T65_0730',
      status: 'scheduled',
    };
  }

  // ============================================================================
  // SLOT 2: 11:30 AM MST | "Clarity Carousel" (Instagram + Facebook Slides)
  // ============================================================================
  private static buildSlot2ClarityCarousel(
    id: string,
    dateMst: string,
    slot: SlotTimeMst,
    pillar: ProductPillar
  ): SocialPostPayload {
    const hook =
      'Most families believe Medicare covers nursing home and long-term care costs. Here is the reality...';

    const carouselSlides = [
      'Slide 1: High-contrast title card: "The $108,000 Surprise: Does Medicare Cover Long-Term Care?" Clean bold typography on navy background.',
      'Slide 2: Graphic breakdown: "What Medicare Actually Pays: Up to 100 days of skilled rehabilitative care ONLY following a qualifying 3-day hospital stay."',
      'Slide 3: Contrast card: "What Medicare Does NOT Pay: Custodial care, assisted living, memory care, or ongoing in-home assistance (bathing, dressing, meals)."',
      'Slide 4: Cost reality check: "Average annual cost of a private room in an assisted living or nursing facility in Arizona exceeds $95,000–$115,000/year."',
      'Slide 5: Action & Solution: "Modern Asset Protection & Hybrid LTC: How living-benefits and asset-based strategies shield your home and retirement savings."',
      'Slide 6: Direct Call To Action: "Protect Your Life Savings. Call (480) 331-9455 or comment ASSETS to get our complimentary Long-Term Care Guide."',
    ];

    return {
      id,
      date_mst: dateMst,
      slot_time_mst: slot,
      product_pillar: pillar,
      format: 'clarity_carousel',
      scroll_stopping_hook: hook,
      image_or_carousel_prompt: carouselSlides,
      facebook_copy: {
        story_copy: `One of the most heartbreaking surprises we witness is when adult children discover that Medicare does NOT pay for ongoing nursing home or assisted living care. 💔

Here is the straightforward breakdown:
• Medicare covers up to 100 days of skilled rehabilitation following a qualifying inpatient hospital stay.
• Medicare covers ZERO long-term custodial care (help with daily living activities like dressing, bathing, or medication management).

When a cognitive or mobility decline happens, families are often forced to spend down their personal savings and 401(k) accounts to qualify for Medicaid.

The good news? You don’t have to risk your family home or life savings. Modern hybrid long-term care and asset-based protection plans allow you to lock in care benefits—and if you never need the care, the principal passes tax-free to your children.

We shop across 104+ top-rated carriers to design an asset protection shield customized for your retirement goals.

👉 Protect your estate before a health crisis strikes.
Call our office 24/7 at (480) 331-9455 to schedule a consultation with an IWG advisor (Mon–Fri 8am–5pm MST).`,
        first_comment_link:
          'https://iwillglobal.com/long-term-care-guide?utm_source=facebook&utm_medium=carousel&utm_campaign=ltc_mythbuster',
        phone_cta: 'Call (480) 331-9455 to review your asset protection options.',
      },
      instagram_caption: {
        caption: `Swipe through to see why relying on Medicare for Long-Term Care could cost your family over $100,000/year. ➡️

The reality: Medicare does NOT cover custodial care or extended assisted living stays. Without a dedicated strategy, families often exhaust their retirement nest eggs in less than 36 months.

Modern hybrid policies offer:
✅ Guaranteed in-home and facility care funding
✅ Asset protection for your home and savings
✅ Return of premium or tax-free death benefit if care is never needed

💬 Comment "ASSETS" to receive our 2026 Asset Protection & Long-Term Care Blueprint.
Or speak with Sarah, our 24/7 receptionist, at (480) 331-9455 to schedule your review.`,
        burned_in_captions_preview: [
          'Does Medicare Cover Nursing Care?',
          'The 100-Day Limit',
          'Custodial Care Is 100% Out-of-Pocket',
          'Shield Your Home & Nest Egg',
          'Call (480) 331-9455',
        ],
        comment_trigger_keyword: 'ASSETS',
        hashtags: [
          '#LongTermCare',
          '#AssetProtection',
          '#ElderLaw',
          '#RetirementSavings',
          '#EstatePlanning',
          '#IWillGlobal',
          '#FinancialSecurity',
        ],
      },
      youtube_title_and_description: {
        title: 'Does Medicare Cover Nursing Homes? The Shocking Truth! #Community',
        description: `Think Medicare will cover long-term care or assisted living when you retire? Think again. Medicare only covers short-term skilled rehab (up to 100 days). 

Learn how modern hybrid long-term care and living-benefit solutions protect your home and life savings from devastating facility costs.

📞 Schedule an appointment with an I Will Global advisor: Call (480) 331-9455 (answered 24/7).`,
        pinned_comment:
          'Don’t wait for a diagnosis to think about asset protection. Call (480) 331-9455 to book a review with our independent brokerage team.',
        tags: [
          'medicare nursing home',
          'long term care insurance',
          'asset protection retirement',
          'hybrid ltc',
          'i will global',
        ],
      },
      cms_compliance_check_passed: true,
      cms_disclaimer_included: false,
      crm_cta_tracking_tag: 'IG_CAROUSEL_LTC_1130',
      status: 'scheduled',
    };
  }

  // ============================================================================
  // SLOT 3: 3:00 PM MST | "Real-World Scenario / Client Win Story"
  // ============================================================================
  private static buildSlot3ClientWin(
    id: string,
    dateMst: string,
    slot: SlotTimeMst,
    pillar: ProductPillar
  ): SocialPostPayload {
    const hook =
      'Why calling just ONE insurance company almost guarantees you overpay for health coverage...';

    const scenes: VisualScene[] = [
      {
        timestamp: '0:00 - 0:04',
        scene_description:
          'Split screen: On the left, an agent in a branded polo with only one company logo. On the right, an IWG advisor viewing a multi-carrier dashboard.',
        on_screen_text: 'Captive Agent vs Independent Brokerage',
        spoken_voiceover:
          'When you call a big-name insurance company, the agent can only offer you their single in-house plan. Even if their rate just jumped 22%.',
      },
      {
        timestamp: '0:04 - 0:15',
        scene_description:
          'Graphic illustrating a self-employed business owner in Scottsdale who was paying $1,420/month with a $9,000 deductible.',
        on_screen_text: 'Client Win: Saved $610/Month ($7,320/Year)',
        spoken_voiceover:
          'Last week, a self-employed contractor came to us. His renewal spiked to over fourteen hundred dollars a month. Because we represent 104+ carriers, we searched the entire market.',
      },
      {
        timestamp: '0:15 - 0:26',
        scene_description:
          'Clean side-by-side comparison chart showing identical PPO doctor networks with lower deductible and lower monthly outlay.',
        on_screen_text: 'Same Doctors, Better Deductible, Massive Savings',
        spoken_voiceover:
          'We found a comprehensive plan that kept his exact doctors, lowered his family deductible, and saved him six hundred and ten dollars every single month. That is over seven thousand dollars back in his pocket.',
      },
      {
        timestamp: '0:26 - 0:34',
        scene_description:
          'Call screen with phone number (480) 331-9455 and Sarah instant booking animation.',
        on_screen_text: 'Get Your Complimentary Multi-Carrier Rate Comparison\n(480) 331-9455',
        spoken_voiceover:
          'Stop overpaying for health coverage. Call (480) 331-9455 right now to have Sarah schedule your rate comparison with an independent advisor.',
      },
    ];

    return {
      id,
      date_mst: dateMst,
      slot_time_mst: slot,
      product_pillar: pillar,
      format: 'client_win_story',
      scroll_stopping_hook: hook,
      video_script_and_visual_scenes: scenes,
      image_or_carousel_prompt:
        'Photorealistic image of a relieved small business owner reviewing a side-by-side insurance comparison sheet with an independent advisor in a professional Arizona office setting. Natural sunlight, high resolution.',
      facebook_copy: {
        story_copy: `If your health insurance premium jumped this year, you aren’t alone. But accepting that increase without shopping the market is a costly mistake. 📉

Here is what happens when you call a "captive" agent:
They work for one company. If their company raises rates by 20%, that agent has to justify it because they don’t have any other products to show you.

Here is what happens when you work with I Will Global:
We are an independent brokerage representing 104+ top national carriers. We work for YOU, not the insurance company.

Case in point: A self-employed client in Phoenix was facing a renewal of $1,420/month with a massive deductible. We audited his doctors, prescriptions, and health needs across our carrier network. 

The result?
✅ Maintained his preferred doctor and hospital network
✅ Decreased his family deductible by $3,000
✅ Saved $610 every single month ($7,320 annually)

Why leave your family’s budget to chance?

📞 Call (480) 331-9455 to compare your current health plan across 104+ carriers. Sarah, our 24/7 receptionist, will set up your telephone appointment with an advisor during business hours (Mon–Fri 8am–5pm MST).`,
        first_comment_link:
          'https://iwillglobal.com/health-plans?utm_source=facebook&utm_medium=story&utm_campaign=client_win_savings',
        phone_cta: 'Call (480) 331-9455 for an unbiased multi-carrier health plan audit.',
      },
      instagram_caption: {
        caption: `Are you paying the "loyalty penalty" on your health insurance? 💸

Most people don’t realize that insurance companies count on you staying comfortable and absorbing rate hikes year after year. 

Because we represent 104+ national carriers, we recently saved a local business owner $610/MONTH while keeping his family’s primary care doctors and pediatricians in-network.

Never settle for a single quote.

💬 Comment "COMPARE" and we’ll send you our 3-Minute Health Plan Rate Check!
Or dial (480) 331-9455 right now to speak with our 24/7 receptionist Sarah and lock in your appointment.`,
        burned_in_captions_preview: [
          'Stop Paying The Loyalty Penalty',
          'One Company vs 104+ Carriers',
          'Client Saved $610/Month ($7,320/Year)',
          'Same Doctors, Better Outlay',
          'Call (480) 331-9455',
        ],
        comment_trigger_keyword: 'COMPARE',
        hashtags: [
          '#HealthInsurance',
          '#SmallBusinessHealth',
          '#SelfEmployedHealth',
          '#ScottsdaleBusiness',
          '#InsuranceBroker',
          '#IWillGlobal',
          '#SaveMoney',
        ],
      },
      youtube_title_and_description: {
        title: 'How a Self-Employed Pro Saved $7,320 on Health Insurance! #Shorts',
        description: `Think you’re stuck with your health insurance rate hike? Watch how this self-employed client saved $610 every month by shopping 104+ carriers through an independent brokerage instead of calling a single captive company.

Key Takeaways:
• Captive agents only sell one product.
• Independent brokers shop the entire market on your behalf.
• You can keep your doctors while lowering your monthly outlay.

📞 Ready to audit your coverage? Call (480) 331-9455 24/7 to book an advisor appointment.`,
        pinned_comment:
          'Get your rate comparison across 104+ carriers today. Call (480) 331-9455 or visit https://iwillglobal.com.',
        tags: [
          'health insurance self employed',
          'save money on health insurance',
          'captive agent vs broker',
          'i will global',
          'phoenix health insurance',
        ],
      },
      cms_compliance_check_passed: true,
      cms_disclaimer_included: false,
      crm_cta_tracking_tag: 'FB_STORY_HEALTH_1500',
      status: 'scheduled',
    };
  }

  // ============================================================================
  // SLOT 4: 6:30 PM MST | "Evening Family & Legacy Check-In"
  // ============================================================================
  private static buildSlot4EveningCheckIn(
    id: string,
    dateMst: string,
    slot: SlotTimeMst,
    pillar: ProductPillar
  ): SocialPostPayload {
    const hook =
      'If your life insurance policy was written more than 5 years ago, you might be missing living benefits that pay YOU while you are alive...';

    const scenes: VisualScene[] = [
      {
        timestamp: '0:00 - 0:04',
        scene_description:
          'Warm, cinematic shot of a couple in their 40s/50s sitting at their kitchen island looking at a policy folder.',
        on_screen_text: 'Old Life Insurance vs Modern Living Benefits',
        spoken_voiceover:
          'Did you know life insurance has evolved completely? If your policy is older than 5 years, it probably only pays out if you pass away.',
      },
      {
        timestamp: '0:04 - 0:14',
        scene_description:
          'Graphic breakdown of living benefits: Critical illness, chronic illness, heart attack, stroke, and cancer coverage.',
        on_screen_text: 'Living Benefits: Access Cash While Alive',
        spoken_voiceover:
          'Modern policies include Living Benefits. That means if you experience a heart attack, stroke, cancer diagnosis, or critical injury, you can access your benefit while you are still alive to pay medical bills and mortgage payments.',
      },
      {
        timestamp: '0:14 - 0:25',
        scene_description:
          'Advisor illustrating tax-advantaged retirement wealth accumulation and principal protection.',
        on_screen_text: 'Principal Protection + Tax-Advantaged Growth',
        spoken_voiceover:
          'Even better, modern indexed structures allow you to grow your wealth with zero downside market risk. Your principal is locked in, and your gains are protected.',
      },
      {
        timestamp: '0:25 - 0:34',
        scene_description:
          'Warm outro screen with (480) 331-9455 and Sarah 24/7 Voice AI scheduler confirmation.',
        on_screen_text: 'Book A Complimentary Policy Review\n(480) 331-9455',
        spoken_voiceover:
          'Does your current policy protect you while you live? Call our team at (480) 331-9455 tonight. Sarah will schedule your telephone policy review during normal business hours.',
      },
    ];

    return {
      id,
      date_mst: dateMst,
      slot_time_mst: slot,
      product_pillar: pillar,
      format: 'evening_check_in',
      scroll_stopping_hook: hook,
      video_script_and_visual_scenes: scenes,
      image_or_carousel_prompt:
        'Warm, cinematic evening photography: a happy, relaxed family in a cozy home living room, soft ambient lighting, natural candid smiles, representing financial peace of mind. Professional 9:16 vertical framing.',
      facebook_copy: {
        story_copy: `Most people think life insurance only benefits the people you leave behind. 

That was true 20 years ago. Today, it’s only half the story. 🛡️

Modern life insurance policies with Living Benefits can be accessed while you are alive and well if you ever face:
• A major cancer diagnosis
• A heart attack or stroke
• A chronic illness requiring daily care
• An unexpected debilitating injury

Instead of draining your retirement accounts to cover medical bills and daily living expenses, your living benefits can provide tax-free funds directly to you.

Plus, modern tax-advantaged structures offer principal protection against stock market downturns—ensuring your wealth grows steadily without the fear of market crashes.

When was the last time someone audited your family’s policy?

📞 Call (480) 331-9455 to schedule a 15-minute policy audit with an I Will Global advisor. Our 24/7 assistant Sarah will reserve your spot Monday–Friday (8am–5pm MST).`,
        first_comment_link:
          'https://iwillglobal.com/living-benefits?utm_source=facebook&utm_medium=reel&utm_campaign=living_benefits_audit',
        phone_cta: 'Call (480) 331-9455 to review your family’s policy benefits.',
      },
      instagram_caption: {
        caption: `Life insurance that pays YOU while you’re alive? Yes, it exists. ✨

Old policies: You die, someone else gets paid.
Modern policies: Includes Living Benefits that accelerate tax-free cash directly to you if you suffer a critical, chronic, or terminal illness.

Protect your family AND your health.

💬 Comment "LIVING" below and we’ll send you our Living Benefits Comparison Guide!
Or call our office line at (480) 331-9455 to book an appointment with our independent advisory team.`,
        burned_in_captions_preview: [
          'Life Insurance Has Changed',
          'Access Cash While Alive',
          'Heart Attack, Stroke & Cancer Cover',
          'Protect Your Family’s Lifestyle',
          'Call (480) 331-9455',
        ],
        comment_trigger_keyword: 'LIVING',
        hashtags: [
          '#LivingBenefits',
          '#LifeInsurance',
          '#WealthAccumulation',
          '#FinancialFreedom',
          '#EstatePlanning',
          '#IWillGlobal',
          '#LegacyPlanning',
        ],
      },
      youtube_title_and_description: {
        title: 'Life Insurance That Pays YOU While You Are Alive! #Shorts',
        description: `Think life insurance only pays out after you’re gone? Modern life insurance includes Living Benefits that you can access during critical illnesses like cancer, heart attack, or stroke.

Protect your retirement and income while you live.

📞 Call (480) 331-9455 24/7 to schedule your policy review with an I Will Global independent advisor.`,
        pinned_comment:
          'Audit your existing policy today. Call (480) 331-9455 or visit https://iwillglobal.com.',
        tags: [
          'living benefits life insurance',
          'life insurance while alive',
          'indexed universal life',
          'wealth building',
          'i will global',
        ],
      },
      cms_compliance_check_passed: true,
      cms_disclaimer_included: false,
      crm_cta_tracking_tag: 'IG_REEL_WEALTH_1830',
      status: 'scheduled',
    };
  }

  // ============================================================================
  // SLOT 5: 8:00 PM MST | "Direct Q&A + Instant Action Prompt"
  // ============================================================================
  private static buildSlot5RapidFaq(
    id: string,
    dateMst: string,
    slot: SlotTimeMst,
    pillar: ProductPillar
  ): SocialPostPayload {
    const hook =
      'Real Question: "Can I switch my Medicare Advantage or Supplement plan if I am not happy with my current coverage?"';

    const scenes: VisualScene[] = [
      {
        timestamp: '0:00 - 0:03',
        scene_description:
          'Advisor holding a phone with an incoming notification graphic showing the viewer question.',
        on_screen_text: 'Q: Can I switch my Medicare plan?',
        spoken_voiceover:
          'Here is a question we hear every single week: Can I change my Medicare plan if I am unhappy with my doctors or costs?',
      },
      {
        timestamp: '0:03 - 0:12',
        scene_description:
          'On-screen highlights showing Special Enrollment Periods, Medicare Supplement reviews, doctor-network verification, and benefit activation.',
        on_screen_text: 'Yes! Complimentary Plan & Benefit Reviews',
        spoken_voiceover:
          'The answer is YES. Now that the busy enrollment rush is behind us, we conduct complimentary plan and benefit reviews year-round—checking Special Enrollment options, Medicare Supplement savings, prescription costs, and making sure every extra benefit you deserve is activated while keeping your preferred doctors.',
      },
      {
        timestamp: '0:12 - 0:20',
        scene_description:
          'Screen showing 104+ carriers and Sarah instant voice dialer confirmation at (480) 331-9455.',
        on_screen_text: 'Call (480) 331-9455 Tonight | Sarah Answers 24/7',
        spoken_voiceover:
          'Don’t stay trapped in a plan that doesn’t fit. Call (480) 331-9455 right now. Our 24/7 assistant Sarah will get your review booked in under 60 seconds.',
      },
    ];

    return {
      id,
      date_mst: dateMst,
      slot_time_mst: slot,
      product_pillar: pillar,
      format: 'rapid_faq_prompt',
      scroll_stopping_hook: hook,
      video_script_and_visual_scenes: scenes,
      image_or_carousel_prompt:
        'Clean, punchy vertical Q&A graphic card: Dark navy background, golden yellow question bubble "Can I switch Medicare plans?", crisp white typography, certified broker stamp at the bottom.',
      facebook_copy: {
        story_copy: `Quick Q&A for your evening: "Can I review or upgrade my Medicare coverage now that the busy enrollment rush is behind us?" 🙋‍♂️

Short answer: YES. 

You aren't locked out of getting the benefits you deserve. Through our complimentary Plan & Benefit Reviews, we help you:
1. Verify all your doctors, specialists, and hospitals remain in-network with zero surprises.
2. Confirm every extra benefit and allowance you qualify for is actually activated and accessible.
3. Compare across 104+ top-rated carriers for Special Enrollment opportunities, Medicare Supplement savings, prescription cost checks, or ancillary coverage upgrades—with zero pressure.

And remember: We represent 104+ top carriers, so our loyalty is strictly to you.

📞 Call (480) 331-9455 tonight. Sarah, our 24/7 virtual assistant, will book your complimentary plan review during business hours (Mon–Sat 9am–7pm MST).`,
        first_comment_link:
          'https://iwillglobal.com/medicare-faq?utm_source=facebook&utm_medium=faq&utm_campaign=switch_plan_faq',
        phone_cta: 'Call (480) 331-9455 to check your Medicare switching eligibility.',
      },
      instagram_caption: {
        caption: `Think you’re stuck with your Medicare plan? Think again. 💡

Depending on enrollment windows or qualifying life events, you have the right to switch plans to get better doctor networks, lower copays, or added benefits.

Never stay in a plan that causes you stress.

💬 Comment "SWITCH" to get our Medicare Enrollment Calendar!
Or call (480) 331-9455 right now to reserve a phone consultation with our independent team.`,
        burned_in_captions_preview: [
          'Can You Switch Medicare Plans?',
          'Yes! Here Are The Windows',
          'Check Your Doctor Networks',
          'Compare 104+ Carriers',
          'Call (480) 331-9455',
        ],
        comment_trigger_keyword: 'SWITCH',
        hashtags: [
          '#MedicareFAQ',
          '#MedicareAdvantage',
          '#Medigap',
          '#HealthcareTips',
          '#RetirementChecklist',
          '#IWillGlobal',
        ],
      },
      youtube_title_and_description: {
        title: 'Can I Switch Medicare Plans? (Quick Answer!) #Shorts',
        description: `Unhappy with your Medicare coverage? You aren't locked in forever. Learn the key windows to change plans and protect your doctor network.

📞 Call (480) 331-9455 to schedule a telephone review with an independent advisor representing 104+ carriers.`,
        pinned_comment:
          'Questions about switching Medicare plans? Call (480) 331-9455 or visit https://iwillglobal.com.',
        tags: [
          'medicare benefit review',
          'medicare doctor network check',
          'medicare supplement review',
          'i will global',
          'medicare questions answered',
        ],
      },
      cms_compliance_check_passed: true,
      cms_disclaimer_included: true,
      crm_cta_tracking_tag: 'YT_SHORT_MED_FAQ_2000',
      status: 'scheduled',
    };
  }
}
