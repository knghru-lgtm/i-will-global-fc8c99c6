#!/usr/bin/env node
/**
 * I WILL GLOBAL INSURANCE & FINANCIAL SERVICES (IWG)
 * MASTER AUTONOMOUS SOCIAL MEDIA CLI RUNNER
 * Usage:
 *   node scripts/social/run-social-engine.mjs --generate [count]
 *   node scripts/social/run-social-engine.mjs --publish-facebook [--dry-run] [--limit=1]
 *   node scripts/social/run-social-engine.mjs --verify-facebook
 *   node scripts/social/run-social-engine.mjs --optimize
 *   node scripts/social/run-social-engine.mjs --audit
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContentGenerator } from '../../server/src/social/ContentGenerator.ts';
import { SocialOptimizationLoop } from '../../server/src/social/OptimizationLoop.ts';
import {
  FACEBOOK_PAGE_URL,
  publishBatchToFacebook,
  verifyFacebookPageConnection,
} from '../../server/src/social/FacebookPublisher.ts';
import {
  INSTAGRAM_URL,
  publishBatchToInstagram,
  verifyInstagramConnection,
} from '../../server/src/social/InstagramPublisher.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const QUEUE_DIR = path.join(REPO_ROOT, 'server', 'data', 'social_queue');

for (const envPath of [path.join(REPO_ROOT, '.env'), path.join(REPO_ROOT, 'server', '.env')]) {
  if (!fs.existsSync(envPath)) continue;
  for (const line of fs.readFileSync(envPath, 'utf-8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq <= 0) continue;
    const k = t.slice(0, eq).trim();
    const v = t.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    if (process.env[k] === undefined) process.env[k] = v;
  }
}

fs.mkdirSync(QUEUE_DIR, { recursive: true });

async function main() {
  const args = process.argv.slice(2);
  const mode = args[0] || '--generate';

  const todayMst = SocialOptimizationLoop.getTodayDateMst();

  if (mode === '--optimize') {
    console.log('========================================================================');
    console.log('🚀 RUNNING NIGHTLY 11:00 PM MST SOCIAL SELF-OPTIMIZATION LOOP');
    console.log('========================================================================\n');
    const audit = SocialOptimizationLoop.executeNightlyOptimization();
    console.log('\nAudit Summary:');
    console.log(`- Analyzed Posts: ${audit.analyzed_posts_count}`);
    console.log(`- Avg Watch Completion: ${audit.overall_avg_watch_pct}%`);
    console.log(`- Avg Thumb-Stop Rate: ${audit.overall_thumb_stop_pct}%`);
    console.log(`- Total Attributed Calls to (480) 331-9455: ${audit.total_inbound_calls_attributed}`);
    console.log(`- Retired Hooks: ${audit.retired_hooks.length}`);
    console.log(`- Scaled Winning Angles: ${audit.scaled_winning_angles.length}`);
    console.log('========================================================================\n');
    return;
  }

  if (mode === '--verify-facebook') {
    const status = await verifyFacebookPageConnection();
    console.log(JSON.stringify(status, null, 2));
    if (!status.connected) {
      process.exitCode = 1;
    }
    return;
  }

  if (mode === '--publish-facebook') {
    const dryRun = args.includes('--dry-run');
    const limitArg = args.find((a) => a.startsWith('--limit='));
    const limit = limitArg ? parseInt(limitArg.split('=')[1], 10) : undefined;
    const queueFile = path.join(QUEUE_DIR, `queue-${todayMst}.json`);
    const batch = fs.existsSync(queueFile)
      ? JSON.parse(fs.readFileSync(queueFile, 'utf-8'))
      : ContentGenerator.generateDailyBatch(todayMst, 5);
    if (!fs.existsSync(queueFile)) {
      fs.writeFileSync(queueFile, JSON.stringify(batch, null, 2), 'utf-8');
    }
    console.log(`📢 Publishing IWG social batch (${todayMst}) to ${FACEBOOK_PAGE_URL}${dryRun ? ' [DRY RUN]' : ''}...`);
    const results = await publishBatchToFacebook(batch, { dryRun, limit });
    console.log(JSON.stringify({ targetPageUrl: FACEBOOK_PAGE_URL, results }, null, 2));
    if (results.some((r) => !r.ok)) {
      process.exitCode = 1;
    }
    return;
  }

  if (mode === '--verify-all') {
    const [facebook, instagram] = await Promise.all([
      verifyFacebookPageConnection(),
      verifyInstagramConnection(),
    ]);
    console.log(JSON.stringify({ facebook, instagram }, null, 2));
    if (!facebook.connected || !instagram.connected) {
      process.exitCode = 1;
    }
    return;
  }

  if (mode === '--publish-all') {
    const dryRun = args.includes('--dry-run');
    const limitArg = args.find((a) => a.startsWith('--limit='));
    const limit = limitArg ? parseInt(limitArg.split('=')[1], 10) : undefined;
    const queueFile = path.join(QUEUE_DIR, `queue-${todayMst}.json`);
    const batch = fs.existsSync(queueFile)
      ? JSON.parse(fs.readFileSync(queueFile, 'utf-8'))
      : ContentGenerator.generateDailyBatch(todayMst, 5);
    if (!fs.existsSync(queueFile)) {
      fs.writeFileSync(queueFile, JSON.stringify(batch, null, 2), 'utf-8');
    }
    console.log(`📢 Publishing 5-post batch (${todayMst}) to Facebook (${FACEBOOK_PAGE_URL}) & Instagram (${INSTAGRAM_URL})${dryRun ? ' [DRY RUN]' : ''}...`);
    const fbResults = await publishBatchToFacebook(batch, { dryRun, limit });
    const igResults = await publishBatchToInstagram(batch, { dryRun, limit });
    console.log(JSON.stringify({ facebook: fbResults, instagram: igResults }, null, 2));
    if (fbResults.some((r) => !r.ok) || igResults.some((r) => !r.ok)) {
      process.exitCode = 1;
    }
    return;
  }

  // Default: Generate and display today's 5-post daily batch
  const count = args[1] ? parseInt(args[1], 10) : 5;
  console.log('========================================================================');
  console.log(`🚀 IWG AUTONOMOUS SOCIAL MEDIA ENGINE: GENERATING ${count} POSTS FOR ${todayMst}`);
  console.log(`Target Platforms: Facebook (${FACEBOOK_PAGE_URL}) | Instagram (${INSTAGRAM_URL}) | YouTube (Shorts)`);
  console.log('Direct Routing: (480) 331-9455 -> Sarah 24/7 Voice AI Receptionist');
  console.log('========================================================================\n');

  const batch = ContentGenerator.generateDailyBatch(todayMst, count);
  const queueFile = path.join(QUEUE_DIR, `queue-${todayMst}.json`);
  fs.writeFileSync(queueFile, JSON.stringify(batch, null, 2), 'utf-8');

  console.log(`✅ Daily Batch Generated & Compliance-Checked (Total: ${batch.total_posts} posts)`);
  console.log(`Saved Queue File: ${queueFile}\n`);

  batch.posts.forEach((p, idx) => {
    console.log(`------------------------------------------------------------------------`);
    console.log(`POST #${idx + 1} | SLOT: ${p.slot_time_mst} | PILLAR: ${p.product_pillar.toUpperCase()} | FORMAT: ${p.format}`);
    console.log(`HOOK: "${p.scroll_stopping_hook}"`);
    console.log(`FB CTA: "${p.facebook_copy.phone_cta}"`);
    console.log(`IG KEYWORD: "Comment ${p.instagram_caption.comment_trigger_keyword}"`);
    console.log(`YT TITLE: "${p.youtube_title_and_description.title}"`);
    console.log(`CMS COMPLIANCE PASSED: ${p.cms_compliance_check_passed ? 'YES' : 'NO'}`);
    console.log(`CRM TAG: ${p.crm_cta_tracking_tag}`);
  });
  console.log(`------------------------------------------------------------------------\n`);
}

main().catch((err) => {
  console.error('[Social Engine CLI Error]', err);
  process.exit(1);
});
