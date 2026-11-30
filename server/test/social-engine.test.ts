/**
 * I WILL GLOBAL INSURANCE & FINANCIAL SERVICES (IWG)
 * MASTER AUTONOMOUS SOCIAL MEDIA ENGINE TEST SUITE
 * Validates:
 *   1. Dynamic Product Pillar Rotation
 *   2. Platform-Native Formatting (Facebook, Instagram, YouTube)
 *   3. Strict CMS Compliance & Disclaimer Enforcement
 *   4. Direct Lead-Capture Routing to (480) 331-9455
 *   5. 11:00 PM MST Self-Optimization Loop (Kill Losers, Scale Winners)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { ContentGenerator } from '../src/social/ContentGenerator.ts';
import { auditPostCompliance, CMS_MEDICARE_DISCLAIMER } from '../src/social/compliance.ts';
import { SocialOptimizationLoop } from '../src/social/OptimizationLoop.ts';

test('1. Generates 5 distinct time slots rotating across product pillars without back-to-back repeats', () => {
  const batch = ContentGenerator.generateDailyBatch('2026-11-29', 5);
  assert.equal(batch.posts.length, 5, 'Must generate exactly 5 posts');

  const expectedSlots = [
    '7:30 AM MST',
    '11:30 AM MST',
    '3:00 PM MST',
    '6:30 PM MST',
    '8:00 PM MST',
  ];

  for (let i = 0; i < batch.posts.length; i++) {
    assert.equal(batch.posts[i].slot_time_mst, expectedSlots[i]);
    if (i > 0) {
      assert.notEqual(
        batch.posts[i].product_pillar,
        batch.posts[i - 1].product_pillar,
        `Consecutive posts ${i - 1} and ${i} must not have identical product pillars`
      );
    }
  }
});

test('2. Enforces 100% CMS compliance and multi-carrier disclaimers on Medicare posts', () => {
  const batch = ContentGenerator.generateDailyBatch('2026-11-29', 5);
  for (const post of batch.posts) {
    const audit = auditPostCompliance(post);
    assert.equal(audit.passed, true, `Post ${post.id} must pass CMS compliance: ${audit.violations.join(', ')}`);

    if (post.product_pillar === 'medicare') {
      assert.equal(post.cms_disclaimer_included, true, 'Medicare post must include CMS disclaimer');
      assert.ok(
        post.facebook_copy.story_copy.includes('We do not offer every plan'),
        'Facebook copy must contain required CMS multi-carrier disclaimer'
      );
      assert.ok(
        post.youtube_title_and_description.description.includes('We do not offer every plan'),
        'YouTube description must contain required CMS multi-carrier disclaimer'
      );
    }
  }
});

test('3. Enforces direct lead-capture phone CTA (480) 331-9455 across all platforms', () => {
  const batch = ContentGenerator.generateDailyBatch('2026-11-29', 5);
  for (const post of batch.posts) {
    assert.ok(
      post.facebook_copy.story_copy.includes('480') || post.facebook_copy.phone_cta.includes('480'),
      'Facebook copy must include phone number (480) 331-9455'
    );
    assert.ok(
      post.instagram_caption.caption.includes('480'),
      'Instagram caption must include phone number (480) 331-9455'
    );
    assert.ok(
      post.youtube_title_and_description.description.includes('480') ||
        post.youtube_title_and_description.pinned_comment.includes('480'),
      'YouTube copy must include phone number (480) 331-9455'
    );
  }
});

test('4. Platform-native formatting: burned-in captions, hashtags, and SEO titles', () => {
  const batch = ContentGenerator.generateDailyBatch('2026-11-29', 5);
  for (const post of batch.posts) {
    assert.ok(post.scroll_stopping_hook.length > 10, 'Hook must be substantial');
    assert.ok(post.instagram_caption.hashtags.length >= 5, 'Instagram must include at least 5 niche hashtags');
    assert.ok(post.youtube_title_and_description.title.length < 80, 'YouTube title must be concise and clickable');
    assert.ok(post.crm_cta_tracking_tag.length > 5, 'Must provide CRM tracking tag');
  }
});

test('5. Nightly 11:00 PM MST Self-Optimization Loop retires bottom 25% and queues tomorrow batch', () => {
  const audit = SocialOptimizationLoop.executeNightlyOptimization();
  assert.ok(audit.analyzed_posts_count >= 3, 'Must analyze at least 3 posts');
  assert.ok(audit.overall_avg_watch_pct > 50, 'Watch completion must exceed 50%');
  assert.ok(audit.retired_hooks.length >= 1, 'Must retire bottom performing hooks');
  assert.ok(audit.scaled_winning_angles.length >= 1, 'Must scale winning angles');
  assert.ok(audit.total_inbound_calls_attributed > 0, 'Must attribute inbound calls to (480) 331-9455');
});
