/**
 * IWG MEDIA MACHINE API & /go/:trackingCode ATTRIBUTION ROUTES
 * (server/src/routes/mediaMachine.ts)
 */

import { Router } from 'express';
import type { Request, Response } from 'express';
import crypto from 'node:crypto';
import { q, insert } from '../db/index.ts';
import { ensureBaselinePlaybook, ensureSeededHookGenes, type EvolutionLane, type RevenuePillar } from '../../../src/media-engine/strategist.ts';
import { generateAndPublishViralPost } from '../../../src/media-engine/publisherPipeline.ts';
import { harvestMetaCommentsOnce } from '../../../src/media-engine/leadHarvester.ts';
import { pollMetaInsightsSnapshots, runNightlyGrowthPostMortem } from '../../../src/media-engine/learner.ts';
import { runDailySeniorPhotoBatch, listDailySeniorAssets } from '../../../src/media-engine/dailySeniorPhotoFeeder.ts';
import fs from 'node:fs';
import path from 'node:path';
import { getInclusiveSeniorLibrarySummary } from '../../../src/media-engine/studio/seniorAssetLibrary.ts';
import { backfillExistingMediaDirectory, verifyAndBurn } from '../../../src/media-engine/uniquenessGuard.ts';
import { runCompetitorSpyAndAutoUpgrade, getCompetitorSpyOverview } from '../../../src/media-engine/competitorSpy.ts';
import { repoRoot } from '../config.ts';

export const mediaMachineRouter = Router();
export const publicTrackingRouter = Router();

/**
 * GET /api/media-machine/overview
 * Returns published posts with latest engagement & attributed lead counts + active playbook rules.
 */
mediaMachineRouter.get('/overview', async (_req: Request, res: Response) => {
  try {
    const playbook = await ensureBaselinePlaybook();
    const genes = await ensureSeededHookGenes();
    const critiquesRes = await q(
      'SELECT * FROM social_post_critiques ORDER BY created_at DESC LIMIT 30'
    ).catch(() => ({ rows: [] as any[] }));
    const postsRes = await q(
      `SELECT p.*,
        COALESCE((SELECT impressions FROM social_engagement_snapshots s WHERE s.post_id = p.id ORDER BY s.checked_at DESC LIMIT 1), 0) AS impressions,
        COALESCE((SELECT reach FROM social_engagement_snapshots s WHERE s.post_id = p.id ORDER BY s.checked_at DESC LIMIT 1), 0) AS reach,
        COALESCE((SELECT likes FROM social_engagement_snapshots s WHERE s.post_id = p.id ORDER BY s.checked_at DESC LIMIT 1), 0) AS likes,
        COALESCE((SELECT comments FROM social_engagement_snapshots s WHERE s.post_id = p.id ORDER BY s.checked_at DESC LIMIT 1), 0) AS comments,
        COALESCE((SELECT shares FROM social_engagement_snapshots s WHERE s.post_id = p.id ORDER BY s.checked_at DESC LIMIT 1), 0) AS shares,
        COALESCE((SELECT saves FROM social_engagement_snapshots s WHERE s.post_id = p.id ORDER BY s.checked_at DESC LIMIT 1), 0) AS saves,
        COALESCE((SELECT video_avg_watch_pct FROM social_engagement_snapshots s WHERE s.post_id = p.id ORDER BY s.checked_at DESC LIMIT 1), 0) AS video_avg_watch_pct,
        COALESCE((SELECT composite_conversion_score FROM social_engagement_snapshots s WHERE s.post_id = p.id ORDER BY s.checked_at DESC LIMIT 1), p.predicted_virality_score) AS composite_conversion_score,
        COALESCE((SELECT COUNT(*)::int FROM social_attributed_leads l WHERE l.post_id = p.id OR l.tracking_code = p.tracking_code), 0) AS leads_generated
       FROM social_campaigns_posts p
       ORDER BY COALESCE(p.published_at, p.created_at) DESC
       LIMIT 40`
    ).catch(() => ({ rows: [] as any[] }));

    const leadsRes = await q(
      'SELECT COUNT(*)::int AS total_leads FROM social_attributed_leads'
    ).catch(() => ({ rows: [{ total_leads: 0 }] }));

    return res.json({
      ok: true,
      posts: postsRes.rows,
      playbook,
      genes,
      critiques: critiquesRes.rows,
      summary: {
        totalPosts: postsRes.rows.length,
        totalAttributedLeads: Number(leadsRes.rows?.[0]?.total_leads || 0),
        activeRules: playbook.length,
        totalGenes: genes.length,
        championGenes: genes.filter((g) => g.status === 'champion').length,
        challengerGenes: genes.filter((g) => g.status === 'challenger').length,
        graveyardGenes: genes.filter((g) => g.status === 'graveyard').length,
        scheduleMst: ['7:30 AM MST', '11:30 AM MST', '3:00 PM MST', '6:30 PM MST', '8:00 PM MST'],
        evolutionSchedule: {
          velocityBooster: 'Every 2 min for first 60 min after publish (5 min standard)',
          callerQuestionMining: 'Every 12 hours (Sarah + CRM)',
          insightsAndRetentionCorrection: 'Every 30 minutes',
          nightlyGeneticEvolution: '11:30 PM MST daily',
        },
      },
    });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

mediaMachineRouter.get('/competitor-spy/overview', async (_req: Request, res: Response) => {
  try {
    return res.json(await getCompetitorSpyOverview());
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

mediaMachineRouter.post('/competitor-spy/run', async (req: Request, res: Response) => {
  try {
    const maxQueueUpgrades = Number(req.body?.maxQueueUpgrades || 2);
    const result = await runCompetitorSpyAndAutoUpgrade({
      upgradeQueuedPosts: req.body?.upgradeQueuedPosts !== false,
      maxQueueUpgrades,
    });
    return res.json(result);
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

mediaMachineRouter.post('/vault/backfill', async (_req: Request, res: Response) => {
  try {
    const pubMedia = path.join(repoRoot, 'public', 'media');
    const srvMedia = path.join(repoRoot, 'server', 'public', 'media');
    const r1 = await backfillExistingMediaDirectory(pubMedia);
    const r2 = await backfillExistingMediaDirectory(srvMedia);

    const findFirstImage = (dir: string): string | null => {
      if (!fs.existsSync(dir)) return null;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          const found = findFirstImage(p);
          if (found) return found;
        } else if (/\.(jpg|jpeg|png)$/i.test(e.name)) {
          return p;
        }
      }
      return null;
    };

    const sampleImg = findFirstImage(pubMedia) || findFirstImage(srvMedia);
    let duplicateRejectionProof: any = null;
    if (sampleImg) {
      try {
        await verifyAndBurn({
          filePath: sampleImg,
          ethnicGroup: 'test',
          activitySlug: 'dup-test',
          settingSlug: 'dup-test',
          cameraStyle: 'test',
          platform: 'facebook',
        });
        duplicateRejectionProof = { blocked: false, error: 'UNEXPECTED_PASS' };
      } catch (err: any) {
        duplicateRejectionProof = {
          blocked: true,
          sampleImg,
          code: err?.code || 'DUPLICATE_OR_SIMILAR_IMAGE_BLOCKED',
          hammingDistance: err?.hammingDistance ?? 0,
          message: err?.message || String(err),
        };
      }
    }

    return res.json({
      ok: true,
      publicMediaBackfill: r1,
      serverMediaBackfill: r2,
      duplicateRejectionProof,
    });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

/**
 * POST /api/media-machine/publish-now
 * 1-click "Generate & Publish Viral Post Now"
 */
mediaMachineRouter.post('/publish-now', async (req: Request, res: Response) => {
  try {
    const pillar = req.body?.pillar as RevenuePillar | undefined;
    const format = (req.body?.format as 'editorial_image' | 'reel_video' | 'carousel') || 'editorial_image';
    const lane = req.body?.lane as EvolutionLane | undefined;
    const result = await generateAndPublishViralPost({ pillar, format, lane });
    return res.json(result);
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

/**
 * POST /api/media-machine/harvest
 * Triggers immediate comment harvesting + Meta Insights polling + optional nightly evolution.
 */
mediaMachineRouter.post('/harvest', async (req: Request, res: Response) => {
  try {
    const harvest = await harvestMetaCommentsOnce();
    const insights = await pollMetaInsightsSnapshots();
    const evolution = req.body?.runEvolution ? await runNightlyGrowthPostMortem() : null;
    return res.json({ ok: true, harvest, insights, evolution });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

/**
 * POST /api/media/generate-daily-seniors (and /api/media-machine/generate-daily-seniors)
 * Generates a fresh 4-photo 65+ multicultural batch (3x 4:5 + 1x 9:16), vision-gates each >= 8.8/10,
 * composites IWG branded versions, and injects directly into the IWG social queue.
 */
mediaMachineRouter.post('/generate-daily-seniors', async (req: Request, res: Response) => {
  try {
    const forceRegenerate = req.body?.forceRegenerate !== false;
    const dateMst = req.body?.dateMst ? String(req.body.dateMst) : undefined;
    const result = await runDailySeniorPhotoBatch({ dateMst, forceRegenerate });
    return res.json(result);
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

/**
 * GET /api/media/daily-seniors (and /api/media-machine/daily-seniors)
 * Returns generated 65+ multicultural assets for the CRM gallery view.
 */
mediaMachineRouter.get('/daily-seniors', async (req: Request, res: Response) => {
  try {
    const limit = Math.min(100, Math.max(1, Number(req.query?.limit || 40)));
    const assets = await listDailySeniorAssets(limit);
    const studioSummary = getInclusiveSeniorLibrarySummary();
    return res.json({ ok: true, assets, studioSummary });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

/**
 * GET /go/:trackingCode
 * High-converting mobile micro-landing capture page that attributes exact post_id -> CRM leads
 * and provides 1-tap Call Sarah (480-331-9455) + instant consultation booking.
 */
publicTrackingRouter.get('/:trackingCode', async (req: Request, res: Response) => {
  const code = String(req.params.trackingCode || '').replace(/[^a-zA-Z0-9_-]/g, '');
  let postHeadline = 'Compare 104+ Top-Rated Insurance Carriers at $0 Broker Fee';
  let postId: string | null = null;
  try {
    const found = await q(
      'SELECT id, hook_text FROM social_campaigns_posts WHERE tracking_code = $1 OR tracking_code LIKE $2 LIMIT 1',
      [code, `${code}%`]
    );
    if (found.rows[0]) {
      postId = found.rows[0].id;
      postHeadline = found.rows[0].hook_text || postHeadline;
    }
  } catch {}

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>I Will Global — Free 104+ Carrier Review</title>
  <style>
    body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#051039;color:#fff;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
    .card{max-width:460px;width:100%;background:#0f1d4d;border:1.5px solid #c8963e;border-radius:20px;padding:28px;box-shadow:0 20px 50px rgba(0,0,0,0.45)}
    .badge{display:inline-block;background:rgba(200,150,62,0.2);border:1px solid #f3cf7a;color:#ffd88a;padding:6px 14px;border-radius:999px;font-size:12px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;margin-bottom:14px}
    h1{font-size:24px;line-height:1.22;margin:0 0 10px}
    p{color:#cbd5e1;font-size:14px;line-height:1.5;margin:0 0 18px}
    .call-btn{display:block;text-align:center;background:linear-gradient(135deg,#c8963e,#f3cf7a);color:#051039;font-weight:900;font-size:17px;padding:15px;border-radius:12px;text-decoration:none;margin-bottom:16px}
    label{display:block;font-size:12px;color:#cbd5e1;margin-bottom:4px;font-weight:600}
    input,select{width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid #334155;background:#09143a;color:#fff;margin-bottom:12px;font-size:15px}
    button{width:100%;padding:14px;border:none;border-radius:12px;background:#0284c7;color:#fff;font-weight:800;font-size:16px;cursor:pointer}
    .msg{margin-top:12px;font-size:14px;color:#6ee7b7;font-weight:700;text-align:center}
    .disc{margin-top:16px;font-size:11px;color:#94a3b8;line-height:1.4}
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">I Will Global • 104+ Carriers Compared</div>
    <h1>${postHeadline.replace(/</g, '&lt;')}</h1>
    <p>Speak with Sarah 24/7 or request your free 1-on-1 comparison across Medicare, Life/IUL, Annuities, and Health plans.</p>
    <a class="call-btn" href="tel:+14803319455">📞 Tap to Call Sarah Now: (480) 331-9455</a>
    <form id="leadForm">
      <label>Full Name</label>
      <input name="name" required placeholder="Your full name" />
      <label>Phone Number</label>
      <input name="phone" required placeholder="(480) 555-0199" />
      <label>Coverage Interest</label>
      <select name="interest">
        <option>Medicare Advantage / Supplement / Part D</option>
        <option>Tax-Free Retirement (IUL / Annuity)</option>
        <option>Life Insurance / Living Benefits / Final Expense</option>
        <option>Individual or Small Business Health Plan</option>
      </select>
      <button type="submit">Book My Free 104+ Carrier Review →</button>
      <div class="msg" id="msg"></div>
    </form>
    <div class="disc">We do not offer every plan available in your area. Currently we represent 104+ organizations. Please contact Medicare.gov, 1-800-MEDICARE, or your local State Health Insurance Program (SHIP) to get information on all of your options.</div>
  </div>
  <script>
    document.getElementById('leadForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const r = await fetch('/api/go/${code}/lead', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: fd.get('name'), phone: fd.get('phone'), interest: fd.get('interest'), postId: ${JSON.stringify(postId)} })
      });
      const d = await r.json();
      document.getElementById('msg').textContent = d.ok ? '✅ Confirmed! Our licensed advisor team has received your request.' : 'Please call (480) 331-9455 directly.';
    });
  </script>
</body>
</html>`);
});

/**
 * POST /api/go/:trackingCode/lead
 * Logs attributed lead into IWG CRM `leads` + `social_attributed_leads`
 */
publicTrackingRouter.post('/:trackingCode/lead', async (req: Request, res: Response) => {
  try {
    const code = String(req.params.trackingCode || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const name = String(req.body?.name || 'Social Prospect').trim();
    const phone = String(req.body?.phone || '').trim();
    const interest = String(req.body?.interest || 'Medicare / Insurance Review').trim();
    const postId = req.body?.postId ? String(req.body.postId) : null;

    const leadId = `lead-go-${crypto.randomBytes(4).toString('hex')}`;
    const parts = name.split(/\s+/);
    await insert('leads', {
      id: leadId,
      first_name: parts[0] || 'Social',
      last_name: parts.slice(1).join(' ') || 'Lead',
      phone,
      email: String(req.body?.email || ''),
      source: 'social_landing_go',
      status: 'new',
      notes: `Tracked social landing /go/${code}. Interest: ${interest}`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    await insert('social_attributed_leads', {
      id: `sal-${crypto.randomBytes(4).toString('hex')}`,
      post_id: postId,
      tracking_code: code,
      lead_id: leadId,
      channel: 'landing_link',
      caller_or_prospect_name: name,
      phone,
      keyword_triggered: interest,
      utm_source: 'social_go',
      created_at: new Date().toISOString(),
    });

    return res.json({ ok: true, leadId, trackingCode: code });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});
