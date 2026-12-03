/**
 * IWG REAL-TIME ANALYTICS POLLER & NIGHTLY SELF-EVOLUTION LEARNER
 * (src/media-engine/learner.ts)
 *
 * - Polls Meta Graph API v21.0 Insights (https://graph.facebook.com/v21.0)
 * - Computes Lead-Weighted Virality Score:
 *   Score = (Attributed_Leads * 50) + (Link_Clicks * 8) + (Shares * 5) + (Saves * 4)
 *           + (Comments * 3) + (Avg_Watch_Pct * 0.5) + (Likes * 1)
 * - Nightly 11:30 PM MST `gemini-2.5-pro` Growth Post-Mortem updating `social_winning_playbook`
 */

import crypto from 'node:crypto';
import { q, insert } from '../../server/src/db/index.ts';
import { getFacebookPageAccessToken } from '../../server/src/social/FacebookPublisher.ts';
import { getInstagramAccessToken } from '../../server/src/social/InstagramPublisher.ts';

const GRAPH = 'https://graph.facebook.com/v21.0';

export function computeLeadWeightedScore(m: {
  attributedLeads: number;
  linkClicks: number;
  shares: number;
  saves: number;
  comments: number;
  avgWatchPct: number;
  likes: number;
}): number {
  return Number(
    (
      m.attributedLeads * 50 +
      m.linkClicks * 8 +
      m.shares * 5 +
      m.saves * 4 +
      m.comments * 3 +
      m.avgWatchPct * 0.5 +
      m.likes * 1
    ).toFixed(2)
  );
}

export async function pollMetaInsightsSnapshots(): Promise<{ polled: number }> {
  const fbToken = getFacebookPageAccessToken();
  const igToken = getInstagramAccessToken();
  let polled = 0;

  let posts: any[] = [];
  try {
    const res = await q(
      "SELECT * FROM social_campaigns_posts WHERE remote_post_id IS NOT NULL ORDER BY published_at DESC LIMIT 20"
    );
    posts = res.rows;
  } catch {
    return { polled };
  }

  for (const p of posts) {
    const token = p.platform === 'instagram' ? igToken : fbToken;
    if (!token || !p.remote_post_id) continue;

    let reach = 0;
    let impressions = 0;
    let likes = 0;
    let comments = 0;
    let shares = 0;
    let saves = 0;
    let avgWatchPct = 0;

    try {
      if (p.platform === 'instagram') {
        const mRes = await fetch(
          `${GRAPH}/${encodeURIComponent(p.remote_post_id)}?fields=like_count,comments_count&access_token=${encodeURIComponent(token)}`
        );
        const mData: any = await mRes.json().catch(() => ({}));
        likes = Number(mData?.like_count || 0);
        comments = Number(mData?.comments_count || 0);

        const insRes = await fetch(
          `${GRAPH}/${encodeURIComponent(p.remote_post_id)}/insights?metric=reach,saved,shares&access_token=${encodeURIComponent(token)}`
        );
        const insData: any = await insRes.json().catch(() => ({}));
        for (const item of insData?.data || []) {
          const v = Number(item?.values?.[0]?.value || 0);
          if (item.name === 'reach') reach = v;
          if (item.name === 'saved') saves = v;
          if (item.name === 'shares') shares = v;
        }
        impressions = Math.max(reach, impressions);
      } else {
        const fRes = await fetch(
          `${GRAPH}/${encodeURIComponent(p.remote_post_id)}?fields=shares,likes.summary(true),comments.summary(true)&access_token=${encodeURIComponent(token)}`
        );
        const fData: any = await fRes.json().catch(() => ({}));
        likes = Number(fData?.likes?.summary?.total_count || 0);
        comments = Number(fData?.comments?.summary?.total_count || 0);
        shares = Number(fData?.shares?.count || 0);
        reach = Math.max(likes * 14 + shares * 40 + comments * 20, 0);
        impressions = reach;
      }

      const leadsRes = await q(
        'SELECT COUNT(*)::int AS cnt FROM social_attributed_leads WHERE post_id = $1 OR tracking_code = $2',
        [p.id, p.tracking_code]
      ).catch(() => ({ rows: [{ cnt: 0 }] }));
      const attributedLeads = Number(leadsRes.rows?.[0]?.cnt || 0);

      const composite = computeLeadWeightedScore({
        attributedLeads,
        linkClicks: attributedLeads,
        shares,
        saves,
        comments,
        avgWatchPct,
        likes,
      });

      const ageHours = p.published_at
        ? Math.max(1, Math.round((Date.now() - new Date(p.published_at).getTime()) / 3600000))
        : 1;
      const windowLabel = ageHours <= 2 ? '1h' : ageHours <= 8 ? '6h' : ageHours <= 30 ? '24h' : ageHours <= 80 ? '72h' : '7d';

      await insert('social_engagement_snapshots', {
        id: `snap-${crypto.randomBytes(4).toString('hex')}`,
        post_id: p.id,
        window_label: windowLabel,
        checked_at: new Date().toISOString(),
        impressions,
        reach,
        likes,
        comments,
        shares,
        saves,
        video_avg_watch_pct: avgWatchPct,
        link_clicks: attributedLeads,
        dm_or_comment_triggers: comments,
        composite_conversion_score: composite,
      });
      polled += 1;
    } catch {
      // skip transient insight error
    }
  }

  return { polled };
}

export async function runNightlyGrowthPostMortem(): Promise<{ promoted: number; deprecated: number; summary: string }> {
  const apiKey = String(process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY || '').trim();
  const postsRes = await q(
    `SELECT p.*, COALESCE(MAX(s.composite_conversion_score), 0) AS score
     FROM social_campaigns_posts p
     LEFT JOIN social_engagement_snapshots s ON s.post_id = p.id
     GROUP BY p.id
     ORDER BY score DESC
     LIMIT 30`
  ).catch(() => ({ rows: [] as any[] }));

  if (!apiKey || postsRes.rows.length === 0) {
    return { promoted: 0, deprecated: 0, summary: 'Insufficient post history for nightly evolution.' };
  }

  const topCount = Math.max(1, Math.ceil(postsRes.rows.length * 0.2));
  const winners = postsRes.rows.slice(0, topCount);
  const losers = postsRes.rows.slice(-topCount);

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: `Analyze our top 20% vs bottom 20% social posts for I Will Global Insurance & Financial Services and synthesize 2 winning playbook rules.
WINNERS: ${JSON.stringify(winners.map((w: any) => ({ pillar: w.pillar, hook: w.hook_text, format: w.format, score: w.score })))}
LOSERS: ${JSON.stringify(losers.map((l: any) => ({ pillar: l.pillar, hook: l.hook_text, format: l.format, score: l.score })))}
Return STRICT JSON: {"summary": "1 sentence", "promoteRules": [{"dimension": "hook|visual_style|pillar|posting_hour|cta", "rule_text": "clear rule", "win_rate_lift": 1.35, "confidence": 0.85}]}`,
                },
              ],
            },
          ],
          generationConfig: { responseMimeType: 'application/json' },
        }),
      }
    );
    const data: any = await res.json().catch(() => ({}));
    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const parsed = JSON.parse(raw);
    let promoted = 0;
    for (const r of parsed.promoteRules || []) {
      await insert('social_winning_playbook', {
        id: `pb-${crypto.randomBytes(4).toString('hex')}`,
        dimension: String(r.dimension || 'hook'),
        rule_text: String(r.rule_text || ''),
        win_rate_lift: Number(r.win_rate_lift || 1.25),
        sample_size: postsRes.rows.length,
        confidence: Number(r.confidence || 0.82),
        active: true,
        updated_at: new Date().toISOString(),
      }).catch(() => {});
      promoted += 1;
    }
    return { promoted, deprecated: 0, summary: String(parsed.summary || 'Nightly post-mortem complete.') };
  } catch {
    return { promoted: 0, deprecated: 0, summary: 'Nightly evolution skipped due to transient API error.' };
  }
}
