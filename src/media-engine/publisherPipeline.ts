/**
 * IWG VIRAL MEDIA END-TO-END PUBLISHER PIPELINE (src/media-engine/publisherPipeline.ts)
 * Generates -> Art-Critiques -> Renders Image or Vindemiatrix Reel -> Publishes to FB + IG
 * via Meta Graph API v21.0 (https://graph.facebook.com/v21.0) -> Persists to PostgreSQL!
 */

import crypto from 'node:crypto';
import { insert, q } from '../../server/src/db/index.ts';
import {
  FACEBOOK_PAGE_URL,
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

const GRAPH = 'https://graph.facebook.com/v21.0';
const CDN_FALLBACK_JPEG =
  'https://raw.githubusercontent.com/knghru-lgtm/i-will-global-fc8c99c6/main/client/public/iwg-social-1.jpg';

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
  facebook: { ok: boolean; postId?: string; permalink?: string; error?: string };
  instagram: { ok: boolean; mediaId?: string; permalink?: string; error?: string };
}

async function isUrlReachableByMeta(url: string): Promise<boolean> {
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 4000);
    const r = await fetch(url, { method: 'HEAD', signal: controller.signal });
    clearTimeout(t);
    return r.ok;
  } catch {
    return false;
  }
}

export async function generateAndPublishViralPost(options: {
  pillar?: RevenuePillar;
  format?: 'editorial_image' | 'reel_video' | 'carousel';
  lane?: EvolutionLane;
} = {}): Promise<ViralPublishRunResult> {
  const format = options.format || 'editorial_image';
  const brief = await generateViralStrategyBrief({ pillar: options.pillar, format, lane: options.lane });
  const slug = `${brief.trackingCode}-${Date.now().toString(36)}`;

  let localMediaPath = '';
  let publicMediaUrl = '';
  let qualityScore = 9.0;
  let isVideo = format === 'reel_video';

  if (isVideo) {
    const reel = await renderShortFormReel({
      slug,
      headline: brief.headline,
      subheadline: brief.subheadline,
      pillarBadge: brief.pillarBadge,
      scenePrompt: brief.scenePrompt,
      voiceoverScript: brief.voiceoverScript,
      ctaText: brief.ctaText,
    });
    localMediaPath = reel.mp4Path;
    publicMediaUrl = reel.publicVideoUrl;
    qualityScore = reel.qualityScore;
  } else {
    const img = await renderEditorialImage({
      slug,
      headline: brief.headline,
      subheadline: brief.subheadline,
      pillarBadge: brief.pillarBadge,
      scenePrompt: brief.scenePrompt,
      ctaText: brief.ctaText,
      format: 'feed_4_5',
    });
    localMediaPath = img.filePath;
    publicMediaUrl = img.publicUrl;
    qualityScore = img.qualityScore;
  }

  // Ensure Meta servers can fetch the media URL (if voice.iwillglobal.com DNS hasn't propagated yet, fall back to CDN JPEG)
  const metaFetchUrl = (await isUrlReachableByMeta(publicMediaUrl))
    ? publicMediaUrl
    : isVideo
      ? 'https://raw.githubusercontent.com/knghru-lgtm/i-will-global-fc8c99c6/main/client/public/videos/welcome-video.mp4'
      : CDN_FALLBACK_JPEG;

  // 1. Publish to Facebook Page (107201877374484)
  const fbResult: ViralPublishRunResult['facebook'] = { ok: false };
  const fbToken = getFacebookPageAccessToken();
  if (fbToken) {
    try {
      const { pageId } = await resolveFacebookPageId(fbToken);
      let postId = '';
      if (isVideo) {
        const res = await fetch(`${GRAPH}/${encodeURIComponent(pageId)}/videos`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            file_url: metaFetchUrl,
            title: brief.headline,
            description: brief.caption,
            access_token: fbToken,
          }).toString(),
        });
        const data: any = await res.json().catch(() => ({}));
        if (res.ok && data?.id) postId = String(data.id);
      }
      if (!postId) {
        const photoUrl = isVideo ? CDN_FALLBACK_JPEG : metaFetchUrl;
        const res = await fetch(`${GRAPH}/${encodeURIComponent(pageId)}/photos`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            url: photoUrl,
            caption: brief.caption,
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
        const fbRecordId = `scp-${crypto.randomBytes(5).toString('hex')}`;
        await insert('social_campaigns_posts', {
          id: fbRecordId,
          platform: 'facebook',
          format,
          pillar: brief.pillar,
          hook_archetype: brief.hookArchetype,
          hook_text: brief.headline,
          caption: brief.caption,
          cta_type: 'call_and_book',
          tracking_code: `${brief.trackingCode}-fb`,
          media_urls: JSON.stringify([metaFetchUrl]),
          remote_post_id: postId,
          permalink: fbResult.permalink,
          published_at: new Date().toISOString(),
          predicted_virality_score: brief.criticScore,
          quality_gate_score: qualityScore,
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

  // 2. Publish to Instagram Business (@iwillglobal / 17841422862447554)
  const igResult: ViralPublishRunResult['instagram'] = { ok: false };
  const igToken = getInstagramAccessToken();
  if (igToken) {
    try {
      const { igAccountId } = await resolveInstagramAccountId(igToken);
      const containerParams: Record<string, string> = isVideo
        ? {
            media_type: 'REELS',
            video_url: metaFetchUrl,
            caption: brief.caption.slice(0, 2190),
            access_token: igToken,
          }
        : {
            image_url: metaFetchUrl,
            caption: brief.caption.slice(0, 2190),
            access_token: igToken,
          };

      let cRes = await fetch(`${GRAPH}/${encodeURIComponent(igAccountId)}/media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(containerParams).toString(),
      });
      let cData: any = await cRes.json().catch(() => ({}));

      // If REELS container fails (e.g. aspect/codec), fall back cleanly to branded JPEG image
      if ((!cRes.ok || !cData?.id) && isVideo) {
        cRes = await fetch(`${GRAPH}/${encodeURIComponent(igAccountId)}/media`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            image_url: CDN_FALLBACK_JPEG,
            caption: brief.caption.slice(0, 2190),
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
            hook_archetype: brief.hookArchetype,
            hook_text: brief.headline,
            caption: brief.caption,
            cta_type: 'call_and_book',
            tracking_code: `${brief.trackingCode}-ig`,
            media_urls: JSON.stringify([metaFetchUrl]),
            remote_post_id: igResult.mediaId,
            permalink,
            published_at: new Date().toISOString(),
            predicted_virality_score: brief.criticScore,
            quality_gate_score: qualityScore,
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
    commentKeyword: brief.commentKeyword,
    headline: brief.headline,
    criticScore: brief.criticScore,
    criticNotes: brief.criticNotes,
    juryRounds: brief.juryRounds,
    qualityScore,
    localMediaPath,
    publicMediaUrl: metaFetchUrl,
    facebook: fbResult,
    instagram: igResult,
  };
}
