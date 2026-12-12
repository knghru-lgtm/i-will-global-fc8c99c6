#!/usr/bin/env node
/**
 * I WILL GLOBAL INSURANCE & FINANCIAL SERVICES (IWG)
 * 24/7 DAILY 5-POST SOCIAL MEDIA SCHEDULER + GENETIC EVOLUTION & VELOCITY BOOSTER
 * (America/Phoenix MST, UTC-7 year-round)
 *
 * Publishes 5 compliance-checked posts every single day to:
 *   - Facebook:  https://www.facebook.com/IWGIAHealthCareAgent
 *   - Instagram: https://www.instagram.com/iwillglobal/
 *
 * Daily Slots (America/Phoenix MST):
 *   1. 7:30 AM MST
 *   2. 11:30 AM MST
 *   3. 3:00 PM MST
 *   4. 6:30 PM MST
 *   5. 8:00 PM MST
 *   + Every 2 minutes during first 60 minutes after any post publishes (Velocity Booster!)
 *   + Every 5 minutes normal comment harvesting -> CRM hot leads
 *   + Every 30 minutes Meta Insights + Retention Drop-Off Auto-Correction
 *   + Every 12 hours Real Caller Question Mining from Sarah / CRM
 *   + 11:00 PM MST Nightly Social Optimization Loop
 *   + 11:30 PM MST Nightly Gemini 2.5 Pro Growth Post-Mortem + Genetic Evolution
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContentGenerator } from '../../server/src/social/ContentGenerator.ts';
import { SocialOptimizationLoop } from '../../server/src/social/OptimizationLoop.ts';
import {
  FACEBOOK_PAGE_URL,
  getFacebookPageAccessToken,
  publishPostToFacebook,
} from '../../server/src/social/FacebookPublisher.ts';
import {
  INSTAGRAM_URL,
  getInstagramAccessToken,
  publishPostToInstagram,
} from '../../server/src/social/InstagramPublisher.ts';
import { harvestMetaCommentsOnce } from '../../src/media-engine/leadHarvester.ts';
import { pollMetaInsightsSnapshots, runNightlyGrowthPostMortem } from '../../src/media-engine/learner.ts';
import { ensureSeededHookGenes } from '../../src/media-engine/strategist.ts';
import { mineCallerQuestions } from '../../src/media-engine/callerMiner.ts';
import { runDailySeniorPhotoBatch } from '../../src/media-engine/dailySeniorPhotoFeeder.ts';
import { runCompetitorSpyAndAutoUpgrade } from '../../src/media-engine/competitorSpy.ts';
import { generateAndPublishXPost, startXOAuth2Refresher } from '../../src/media-engine/publishers/xPublisher.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const QUEUE_DIR = path.join(REPO_ROOT, 'server', 'data', 'social_queue');

function hydrateEnv() {
  for (const envPath of [path.join(REPO_ROOT, '.env'), path.join(REPO_ROOT, 'server', '.env')]) {
    if (!fs.existsSync(envPath)) continue;
    const raw = fs.readFileSync(envPath, 'utf-8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = val;
    }
  }
}

function getArizonaNowMinutes() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Phoenix',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date());
  const h = Number(parts.find((p) => p.type === 'hour')?.value || 0) % 24;
  const m = Number(parts.find((p) => p.type === 'minute')?.value || 0);
  return h * 60 + m;
}

const SLOT_MINUTES_MST = {
  '7:30 AM MST': 7 * 60 + 30,
  '10:30 AM MST': 10 * 60 + 30,
  '1:30 PM MST': 13 * 60 + 30,
  '4:30 PM MST': 16 * 60 + 30,
  '7:30 PM MST': 19 * 60 + 30,
};

let lastOptimizedDate = '';
let lastNightlyPostMortemDate = '';
let lastDailySeniorBatchDate = '';
let lastCompetitorSpyDate = '';
let lastInsightsPollMs = 0;
let lastCallerMineMs = 0;
let lastCommentHarvestMs = 0;
let lastPublishedAtMs = 0;
let lastMissingTokenWarnMs = 0;
let genesSeeded = false;

async function tick() {
  hydrateEnv();
  fs.mkdirSync(QUEUE_DIR, { recursive: true });

  if (!genesSeeded) {
    genesSeeded = true;
    startXOAuth2Refresher();
    try {
      const genes = await ensureSeededHookGenes();
      console.log(`[Social Scheduler] Genetic Hook Pool active: ${genes.length} genes loaded.`);
    } catch {}
  }

  const todayMst = SocialOptimizationLoop.getTodayDateMst();
  const nowMinutes = getArizonaNowMinutes();
  const queueFile = path.join(QUEUE_DIR, `queue-${todayMst}.json`);

  // 4:30 AM MST Daily Autonomous Competitor Ad Spy & Queue Auto-Upgrader
  if (nowMinutes >= 4 * 60 + 30 && lastCompetitorSpyDate !== todayMst) {
    lastCompetitorSpyDate = todayMst;
    try {
      const spyRes = await runCompetitorSpyAndAutoUpgrade({ upgradeQueuedPosts: true, maxQueueUpgrades: 2 });
      console.log(
        `[Social Scheduler] 4:30 AM MST Competitor Spy complete: ${spyRes.benchmarksCaptured.length} benchmarks (${spyRes.harvestSource}), ${spyRes.queuedPostsUpgraded.length} queued posts auto-upgraded.`
      );
    } catch (err) {
      console.error('[Social Scheduler] Competitor Spy error:', err?.message || err);
    }
  }

  // 6:00 AM MST Daily 65+ Multicultural Photo Generator & Queue Feeder (4 fresh photos/day)
  if (nowMinutes >= 6 * 60 && lastDailySeniorBatchDate !== todayMst) {
    lastDailySeniorBatchDate = todayMst;
    try {
      const batchRes = await runDailySeniorPhotoBatch({ dateMst: todayMst, forceRegenerate: false });
      if (batchRes.generatedCount > 0) {
        console.log(
          `[Social Scheduler] 6:00 AM MST Daily 65+ Photo Feeder: generated ${batchRes.generatedCount} fresh multicultural photos -> ${batchRes.queueFile}`
        );
      }
    } catch (photoErr) {
      console.error('[Social Scheduler] 6:00 AM MST Daily 65+ Photo Feeder error:', photoErr?.message || photoErr);
    }
  }

  let batch;
  if (fs.existsSync(queueFile)) {
    batch = JSON.parse(fs.readFileSync(queueFile, 'utf-8'));
  } else {
    batch = ContentGenerator.generateDailyBatch(todayMst, 5);
    fs.writeFileSync(queueFile, JSON.stringify(batch, null, 2), 'utf-8');
    console.log(`[Social Scheduler] Generated 5 daily posts for ${todayMst} -> ${queueFile}`);
  }

  const hasFbToken = Boolean(getFacebookPageAccessToken());
  const hasIgToken = Boolean(getInstagramAccessToken());

  if (!hasFbToken && !hasIgToken) {
    if (Date.now() - lastMissingTokenWarnMs > 3600_000) {
      lastMissingTokenWarnMs = Date.now();
      console.warn(
        `[Social Scheduler] Waiting for FACEBOOK_PAGE_ACCESS_TOKEN in .env to publish 5x/day to ${FACEBOOK_PAGE_URL} & ${INSTAGRAM_URL}.`
      );
    }
  } else {
    for (const post of batch.posts) {
      const slotMin = SLOT_MINUTES_MST[post.slot_time_mst] ?? 0;
      if (nowMinutes < slotMin) continue;

      if (hasFbToken) {
        try {
          const fbRes = await publishPostToFacebook(post);
          if (!fbRes.skipped) {
            if (fbRes.ok) lastPublishedAtMs = Date.now();
            console.log(
              `[Social Scheduler] Facebook (${post.slot_time_mst}): ${fbRes.ok ? `PUBLISHED ${fbRes.facebookPostId}` : `ERROR ${fbRes.reason}`}`
            );
          }
        } catch (fbErr) {
          console.error(`[Social Scheduler] Facebook (${post.slot_time_mst}) error:`, fbErr?.message || fbErr);
        }
      }
      if (hasIgToken) {
        try {
          const igRes = await publishPostToInstagram(post);
          if (!igRes.skipped) {
            if (igRes.ok) lastPublishedAtMs = Date.now();
            console.log(
              `[Social Scheduler] Instagram (${post.slot_time_mst}): ${igRes.ok ? `PUBLISHED ${igRes.instagramMediaId}` : `ERROR ${igRes.reason}`}`
            );
          }
        } catch (igErr) {
          console.error(`[Social Scheduler] Instagram (${post.slot_time_mst}) error:`, igErr?.message || igErr);
        }
      }
      if (!post.x_tweet_id && process.env.X_OAUTH2_ACCESS_TOKEN) {
        try {
          const xRes = await generateAndPublishXPost();
          if (xRes.ok && xRes.tweetId) {
            post.x_tweet_id = xRes.tweetId;
            post.x_permalink = xRes.permalink;
            fs.writeFileSync(queueFile, JSON.stringify(batch, null, 2));
            console.log(`[Social Scheduler] X (@iwillglobal_, ${post.slot_time_mst}): PUBLISHED ${xRes.permalink}`);
          }
        } catch (xErr) {
          console.error(`[Social Scheduler] X (${post.slot_time_mst}) error:`, xErr?.message || xErr);
        }
      }
    }
  }

  // First-60-Minute Algorithmic Velocity Booster:
  // Poll comments every 2 minutes during the first 60 minutes after any post publishes, and every 5 minutes thereafter!
  const inVelocityWindow = lastPublishedAtMs > 0 && Date.now() - lastPublishedAtMs < 60 * 60 * 1000;
  const harvestIntervalMs = inVelocityWindow ? 2 * 60 * 1000 : 5 * 60 * 1000;
  if (Date.now() - lastCommentHarvestMs >= harvestIntervalMs - 5000) {
    lastCommentHarvestMs = Date.now();
    try {
      const h = await harvestMetaCommentsOnce();
      if (h.repliedComments > 0 || h.leadsCreated > 0) {
        console.log(
          `[Social Scheduler] Lead Harvester (${inVelocityWindow ? '2-min Velocity Window' : '5-min Standard'}): checked=${h.checkedPosts}, replies=${h.repliedComments}, hotLeads=${h.leadsCreated}`
        );
      }
    } catch {}
  }

  // Every 12 hours: Mine anonymized real caller questions from Sarah / CRM
  if (Date.now() - lastCallerMineMs > 12 * 60 * 60 * 1000) {
    lastCallerMineMs = Date.now();
    try {
      const mined = await mineCallerQuestions(true);
      console.log(
        `[Social Scheduler] Caller Question Miner: scanned=${mined.rawSnippetsFound} snippets, activeQuestions=${mined.questions.length}`
      );
    } catch {}
  }

  // Every 30 minutes: Poll Meta Insights API + Retention Drop-Off Auto-Correction
  if (Date.now() - lastInsightsPollMs > 30 * 60 * 1000) {
    lastInsightsPollMs = Date.now();
    try {
      const ins = await pollMetaInsightsSnapshots();
      if (ins.polled > 0) {
        console.log(
          `[Social Scheduler] Insights Poller: captured=${ins.polled} snapshots, retentionCorrections=${ins.retentionCorrections}`
        );
      }
    } catch {}
  }

  // 11:00 PM MST Nightly Optimization Loop
  if (nowMinutes >= 23 * 60 && lastOptimizedDate !== todayMst) {
    lastOptimizedDate = todayMst;
    SocialOptimizationLoop.executeNightlyOptimization();
  }

  // 11:30 PM MST Nightly Gemini 2.5 Pro Growth Post-Mortem + Genetic Evolution
  if (nowMinutes >= 23 * 60 + 30 && lastNightlyPostMortemDate !== todayMst) {
    lastNightlyPostMortemDate = todayMst;
    try {
      const evo = await runNightlyGrowthPostMortem();
      console.log(
        `[Social Scheduler] Nightly Evolution: rulesPromoted=${evo.promoted}, genesPromoted=${evo.genesPromoted}, graveyarded=${evo.genesGraveyarded} (${evo.summary})`
      );
    } catch {}
  }
}

console.log(
  `[Social Scheduler] Started 24/7 Genetic Evolution & Velocity Scheduler (America/Phoenix) -> Facebook: ${FACEBOOK_PAGE_URL} | Instagram: ${INSTAGRAM_URL}`
);
void tick();
// Base 2-minute heartbeat supports the 2-minute First-60-Min Algorithmic Velocity Booster cleanly
setInterval(() => {
  tick().catch((err) => console.error('[Social Scheduler Error]', err?.message || err));
}, 2 * 60 * 1000);
