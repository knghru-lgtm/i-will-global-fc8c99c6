/**
 * IWG VIRAL MEDIA END-TO-END PUBLISHER PIPELINE (src/media-engine/publisherPipeline.ts)
 *
 * ZERO-DUPLICATE PERCEPTUAL IMAGE LOCK + FORTUNE-500 VIRAL INSURANCE CREATIVE ENGINE:
 *   - Generates TWO completely separate, unique active 65+ photos per campaign slot
 *     (one native to Facebook, one native to Instagram — NEVER shared across platforms).
 *   - Enforces `uniquenessGuard.verifyAndBurn()` (SHA-256 + 64-bit dHash Hamming > 10
 *     + 120-day scene cooldown) INSIDE the publish transport layer before ANY
 *     `https://graph.facebook.com/v21.0` publish call can execute.
 *   - Strictly Post-AEP & CMS-Compliant (zero mentions of AEP / Annual Enrollment Period).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { insert, q } from '../../server/src/db/index.ts';
import {
  getFacebookPageAccessToken,
  resolveFacebookPageId,
} from '../../server/src/social/FacebookPublisher.ts';
import {
  INSTAGRAM_URL,
  getInstagramAccessToken,
  resolveInstagramAccountId,
} from '../../server/src/social/InstagramPublisher.ts';
import { generateViralStrategyBrief, type EvolutionLane, type RevenuePillar } from './strategist.ts';
import type { JuryRoundResult } from './viralJury.ts';
import { renderEditorialImage, renderShortFormReel } from './studio/mediaStudio.ts';
import {
  verifyAndBurn,
  updateVaultRemotePostId,
  type BurnedImageReceipt,
} from './uniquenessGuard.ts';
import {
  pickUnusedScenario,
  pickDistinctArchetypesForPair,
  buildPlatformNativeCopy,
  assertPostAepCompliant,
  type ActiveSeniorScenario,
  type ViralArchetypeSpec,
} from './viralPlaybooks.ts';

const GRAPH = 'https://graph.facebook.com/v21.0';

export interface PlatformPublishOutcome {
  ok: boolean;
  postId?: string;
  mediaId?: string;
  permalink?: string;
  error?: string;
  archetype?: string;
  vault_image_id?: string;
  perceptualDhash64?: string;
  rawSha256?: string;
  finalSha256?: string;
  publicMediaUrl?: string;
  scenario?: {
    ethnicGroup: string;
    activitySlug: string;
    settingSlug: string;
  };
}

export interface ViralPublishRunResult {
  ok: boolean;
  trackingCode: string;
  trackingUrl: string;
  pillar: RevenuePillar;
  format: 'editorial_image' | 'reel_video' | 'carousel';
  evolutionLane: EvolutionLane;
  geneId: string;
  generationNum: number;
  commentKeyword: string;
  headline: string;
  criticScore: number;
  criticNotes: string;
  juryRounds: JuryRoundResult[];
  qualityScore: number;
  localMediaPath: string;
  publicMediaUrl: string;
  facebook: PlatformPublishOutcome;
  instagram: PlatformPublishOutcome;
}

async function generateAndBurnUniqueImageForPlatform(params: {
  platform: 'facebook' | 'instagram';
  slugPrefix: string;
  archetype: ViralArchetypeSpec;
  excludeSceneKeys: Set<string>;
  maxAttempts?: number;
}): Promise<{
  filePath: string;
  publicUrl: string;
  qualityScore: number;
  scenario: ActiveSeniorScenario;
  receipt: BurnedImageReceipt;
}> {
  const maxAttempts = params.maxAttempts ?? 4;
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const scenario = await pickUnusedScenario(params.excludeSceneKeys);
    params.excludeSceneKeys.add(`${scenario.activitySlug}::${scenario.settingSlug}`);

    const slug = `${params.slugPrefix}-${params.platform}-a${attempt}-${crypto.randomBytes(3).toString('hex')}`;
    const img = await renderEditorialImage({
      slug,
      headline: assertPostAepCompliant(params.archetype.headline),
      subheadline: assertPostAepCompliant(params.archetype.subheadline),
      pillarBadge: assertPostAepCompliant(params.archetype.badge),
      scenePrompt: scenario.scenePrompt,
      ctaText: assertPostAepCompliant(params.archetype.ctaText),
      format: 'feed_4_5',
    });

    try {
      const buf = fs.readFileSync(img.filePath);
      const receipt = await verifyAndBurn({
        rawBuffer: buf,
        finalBuffer: buf,
        filePath: img.filePath,
        ethnicGroup: scenario.ethnicGroup,
        activitySlug: scenario.activitySlug,
        settingSlug: scenario.settingSlug,
        cameraStyle: scenario.cameraStyle,
        platform: params.platform,
      });

      return {
        filePath: img.filePath,
        publicUrl: img.publicUrl,
        qualityScore: img.qualityScore,
        scenario,
        receipt,
      };
    } catch (err: any) {
      lastError = err;
      console.warn(
        `[UniquenessGuard] Rejected ${params.platform} attempt ${attempt}/${maxAttempts}: ${err?.message || err}`
      );
    }
  }

  throw lastError || new Error(`DUPLICATE_OR_SIMILAR_IMAGE_BLOCKED: Failed to mint unique ${params.platform} image`);
}

export async function generateAndPublishViralPost(options: {
  pillar?: RevenuePillar;
  format?: 'editorial_image' | 'reel_video' | 'carousel';
  lane?: EvolutionLane;
  dryRun?: boolean;
} = {}): Promise<ViralPublishRunResult> {
  const format = options.format || 'editorial_image';
  const brief = await generateViralStrategyBrief({ pillar: options.pillar, format, lane: options.lane });
  const isVideo = format === 'reel_video';
  const archetypes = pickDistinctArchetypesForPair();
  const excludeSceneKeys = new Set<string>();

  // Render TWO completely distinct, vault-burned images (never shared between FB & IG)
  const fbAsset = await generateAndBurnUniqueImageForPlatform({
    platform: 'facebook',
    slugPrefix: brief.trackingCode,
    archetype: archetypes.facebook,
    excludeSceneKeys,
  });

  const igAsset = await generateAndBurnUniqueImageForPlatform({
    platform: 'instagram',
    slugPrefix: brief.trackingCode,
    archetype: archetypes.instagram,
    excludeSceneKeys,
  });

  let reelVideoUrl = '';
  let reelLocalPath = '';
  if (isVideo) {
    const reel = await renderShortFormReel({
      slug: `${brief.trackingCode}-reel-${Date.now().toString(36)}`,
      headline: assertPostAepCompliant(archetypes.instagram.headline),
      subheadline: assertPostAepCompliant(archetypes.instagram.subheadline),
      pillarBadge: assertPostAepCompliant(archetypes.instagram.badge),
      scenePrompt: igAsset.scenario.scenePrompt,
      voiceoverScript: assertPostAepCompliant(brief.voiceoverScript),
      ctaText: assertPostAepCompliant(archetypes.instagram.ctaText),
    });
    reelVideoUrl = reel.publicVideoUrl;
    reelLocalPath = reel.mp4Path;
  }

  const fbCaption = buildPlatformNativeCopy({
    archetype: archetypes.facebook,
    platform: 'facebook',
    trackingUrl: brief.trackingUrl,
  });
  const igCaption = buildPlatformNativeCopy({
    archetype: archetypes.instagram,
    platform: 'instagram',
    trackingUrl: brief.trackingUrl,
  });

  // 1. Publish to Facebook Page (107201877374484) — STRICTLY GATED by fbAsset.receipt.vault_image_id
  const fbResult: PlatformPublishOutcome = {
    ok: false,
    archetype: archetypes.facebook.id,
    vault_image_id: fbAsset.receipt.vault_image_id,
    perceptualDhash64: fbAsset.receipt.perceptualDhash64,
    rawSha256: fbAsset.receipt.rawSha256,
    finalSha256: fbAsset.receipt.finalSha256,
    publicMediaUrl: fbAsset.publicUrl,
    scenario: {
      ethnicGroup: fbAsset.scenario.ethnicGroup,
      activitySlug: fbAsset.scenario.activitySlug,
      settingSlug: fbAsset.scenario.settingSlug,
    },
  };

  if (!fbAsset.receipt?.vault_image_id) {
    throw new Error('PRE_PUBLISH_UNIQUENESS_GATE_BLOCKED: Missing Facebook vault_image_id');
  }

  const fbToken = getFacebookPageAccessToken();
  if (options.dryRun) {
    fbResult.ok = true;
    fbResult.permalink = `dry-run://facebook/${fbAsset.receipt.vault_image_id}`;
  } else if (fbToken) {
    try {
      const { pageId } = await resolveFacebookPageId(fbToken);
      let postId = '';
      if (isVideo && reelVideoUrl) {
        const res = await fetch(`${GRAPH}/${encodeURIComponent(pageId)}/videos`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            file_url: reelVideoUrl,
            title: assertPostAepCompliant(archetypes.facebook.headline),
            description: fbCaption,
            access_token: fbToken,
          }).toString(),
        });
        const data: any = await res.json().catch(() => ({}));
        if (res.ok && data?.id) postId = String(data.id);
      }
      if (!postId) {
        const res = await fetch(`${GRAPH}/${encodeURIComponent(pageId)}/photos`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            url: fbAsset.publicUrl,
            caption: fbCaption,
            published: 'true',
            access_token: fbToken,
          }).toString(),
        });
        const data: any = await res.json().catch(() => ({}));
        if (res.ok && (data?.post_id || data?.id)) {
          postId = String(data.post_id || data.id);
        } else {
          fbResult.error = data?.error?.message || res.statusText;
        }
      }
      if (postId) {
        fbResult.ok = true;
        fbResult.postId = postId;
        const cleanPostId = postId.includes('_') ? postId.split('_')[1] : postId;
        fbResult.permalink = `https://www.facebook.com/${pageId}/posts/${cleanPostId}`;
        await updateVaultRemotePostId(fbAsset.receipt.vault_image_id, postId);

        const fbRecordId = `scp-${crypto.randomBytes(5).toString('hex')}`;
        await insert('social_campaigns_posts', {
          id: fbRecordId,
          platform: 'facebook',
          format,
          pillar: brief.pillar,
          hook_archetype: archetypes.facebook.id,
          hook_text: archetypes.facebook.headline,
          caption: fbCaption,
          cta_type: 'call_and_book',
          tracking_code: `${brief.trackingCode}-fb`,
          media_urls: JSON.stringify([fbAsset.publicUrl]),
          remote_post_id: postId,
          permalink: fbResult.permalink,
          published_at: new Date().toISOString(),
          predicted_virality_score: brief.criticScore,
          quality_gate_score: fbAsset.qualityScore,
          status: 'published',
        }).catch(() => {});
        await q('UPDATE social_post_critiques SET post_id = $1 WHERE tracking_code = $2 AND post_id IS NULL', [
          fbRecordId,
          brief.trackingCode,
        ]).catch(() => {});
      }
    } catch (err: any) {
      fbResult.error = err?.message || String(err);
    }
  } else {
    fbResult.error = 'FACEBOOK_PAGE_ACCESS_TOKEN missing';
  }

  // 2. Publish to Instagram Business (@iwillglobal / 17841422862447554) — STRICTLY GATED by igAsset.receipt.vault_image_id
  const igResult: PlatformPublishOutcome = {
    ok: false,
    archetype: archetypes.instagram.id,
    vault_image_id: igAsset.receipt.vault_image_id,
    perceptualDhash64: igAsset.receipt.perceptualDhash64,
    rawSha256: igAsset.receipt.rawSha256,
    finalSha256: igAsset.receipt.finalSha256,
    publicMediaUrl: igAsset.publicUrl,
    scenario: {
      ethnicGroup: igAsset.scenario.ethnicGroup,
      activitySlug: igAsset.scenario.activitySlug,
      settingSlug: igAsset.scenario.settingSlug,
    },
  };

  if (!igAsset.receipt?.vault_image_id) {
    throw new Error('PRE_PUBLISH_UNIQUENESS_GATE_BLOCKED: Missing Instagram vault_image_id');
  }

  const igToken = getInstagramAccessToken();
  if (options.dryRun) {
    igResult.ok = true;
    igResult.permalink = `dry-run://instagram/${igAsset.receipt.vault_image_id}`;
  } else if (igToken) {
    try {
      const { igAccountId } = await resolveInstagramAccountId(igToken);
      const containerParams: Record<string, string> =
        isVideo && reelVideoUrl
          ? {
              media_type: 'REELS',
              video_url: reelVideoUrl,
              caption: igCaption.slice(0, 2190),
              access_token: igToken,
            }
          : {
              image_url: igAsset.publicUrl,
              caption: igCaption.slice(0, 2190),
              access_token: igToken,
            };

      let cRes = await fetch(`${GRAPH}/${encodeURIComponent(igAccountId)}/media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(containerParams).toString(),
      });
      let cData: any = await cRes.json().catch(() => ({}));

      // If REELS container fails, fall back cleanly to Instagram's unique burned 4:5 JPEG (never a shared fallback)
      if ((!cRes.ok || !cData?.id) && isVideo) {
        cRes = await fetch(`${GRAPH}/${encodeURIComponent(igAccountId)}/media`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            image_url: igAsset.publicUrl,
            caption: igCaption.slice(0, 2190),
            access_token: igToken,
          }).toString(),
        });
        cData = await cRes.json().catch(() => ({}));
      }

      if (cRes.ok && cData?.id) {
        const containerId = String(cData.id);
        for (let i = 0; i < 15; i++) {
          const stRes = await fetch(
            `${GRAPH}/${encodeURIComponent(containerId)}?fields=status_code&access_token=${encodeURIComponent(igToken)}`
          );
          const stData: any = await stRes.json().catch(() => ({}));
          const code = String(stData?.status_code || '').toUpperCase();
          if (!code || code === 'FINISHED') break;
          if (code === 'ERROR' || code === 'EXPIRED') break;
          await new Promise((r) => setTimeout(r, 2500));
        }

        const pRes = await fetch(`${GRAPH}/${encodeURIComponent(igAccountId)}/media_publish`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ creation_id: containerId, access_token: igToken }).toString(),
        });
        const pData: any = await pRes.json().catch(() => ({}));
        if (pRes.ok && pData?.id) {
          igResult.ok = true;
          igResult.mediaId = String(pData.id);
          await updateVaultRemotePostId(igAsset.receipt.vault_image_id, igResult.mediaId);

          let permalink = INSTAGRAM_URL;
          try {
            const pmRes = await fetch(
              `${GRAPH}/${encodeURIComponent(igResult.mediaId)}?fields=permalink&access_token=${encodeURIComponent(igToken)}`
            );
            const pmData: any = await pmRes.json().catch(() => ({}));
            if (pmRes.ok && pmData?.permalink) permalink = String(pmData.permalink);
          } catch {}
          igResult.permalink = permalink;

          await insert('social_campaigns_posts', {
            id: `scp-${crypto.randomBytes(5).toString('hex')}`,
            platform: 'instagram',
            format,
            pillar: brief.pillar,
            hook_archetype: archetypes.instagram.id,
            hook_text: archetypes.instagram.headline,
            caption: igCaption,
            cta_type: 'comment_keyword',
            tracking_code: `${brief.trackingCode}-ig`,
            media_urls: JSON.stringify([igAsset.publicUrl]),
            remote_post_id: igResult.mediaId,
            permalink,
            published_at: new Date().toISOString(),
            predicted_virality_score: brief.criticScore,
            quality_gate_score: igAsset.qualityScore,
            status: 'published',
          }).catch(() => {});
        } else {
          igResult.error = pData?.error?.message || pRes.statusText;
        }
      } else {
        igResult.error = cData?.error?.message || cRes.statusText;
      }
    } catch (err: any) {
      igResult.error = err?.message || String(err);
    }
  } else {
    igResult.error = 'INSTAGRAM_ACCESS_TOKEN missing';
  }

  return {
    ok: fbResult.ok || igResult.ok,
    trackingCode: brief.trackingCode,
    trackingUrl: brief.trackingUrl,
    pillar: brief.pillar,
    format,
    evolutionLane: brief.evolutionLane,
    geneId: brief.geneId,
    generationNum: brief.generationNum,
    commentKeyword: archetypes.instagram.igKeyword,
    headline: archetypes.facebook.headline,
    criticScore: brief.criticScore,
    criticNotes: brief.criticNotes,
    juryRounds: brief.juryRounds,
    qualityScore: Math.min(fbAsset.qualityScore, igAsset.qualityScore),
    localMediaPath: reelLocalPath || fbAsset.filePath,
    publicMediaUrl: fbAsset.publicUrl,
    facebook: fbResult,
    instagram: igResult,
  };
}
