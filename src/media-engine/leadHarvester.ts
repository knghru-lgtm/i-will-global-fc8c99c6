/**
 * IWG COMMENT-TO-LEAD & ENGAGEMENT AUTO-HARVESTER (src/media-engine/leadHarvester.ts)
 *
 * Polls Facebook Page (107201877374484) & Instagram Business (17841422862447554) comments
 * via Meta Graph API v21.0 (https://graph.facebook.com/v21.0):
 *   - Likes genuine user comments
 *   - Replies warmly with compliant CTA + 480-331-9455 + tracked /go/:trackingCode booking link
 *   - Creates hot leads in IWG CRM (`leads` + `social_attributed_leads`) on trigger keywords
 */

import crypto from 'node:crypto';
import { q, insert } from '../../server/src/db/index.ts';
import { getFacebookPageAccessToken } from '../../server/src/social/FacebookPublisher.ts';
import { getInstagramAccessToken } from '../../server/src/social/InstagramPublisher.ts';
import { OFFICIAL_IWG_PHONE } from '../../server/src/social/compliance.ts';

const GRAPH = 'https://graph.facebook.com/v21.0';
const TRIGGER_RE = /\b(medicare|quote|review|help|plan|info|iul|annuity|life|health|cost|price|call)\b|\?/i;

const processedCommentIds = new Set<string>();

export async function harvestMetaCommentsOnce(): Promise<{
  checkedPosts: number;
  repliedComments: number;
  leadsCreated: number;
}> {
  const fbToken = getFacebookPageAccessToken();
  const igToken = getInstagramAccessToken();
  const pageId = String(process.env.FACEBOOK_PAGE_ID || '107201877374484').trim();
  let checkedPosts = 0;
  let repliedComments = 0;
  let leadsCreated = 0;

  if (!fbToken && !igToken) {
    return { checkedPosts, repliedComments, leadsCreated };
  }

  let recentPosts: any[] = [];
  try {
    const res = await q(
      'SELECT id, platform, remote_post_id, tracking_code FROM social_campaigns_posts WHERE remote_post_id IS NOT NULL ORDER BY published_at DESC LIMIT 12'
    );
    recentPosts = res.rows;
  } catch {
    return { checkedPosts, repliedComments, leadsCreated };
  }

  for (const post of recentPosts) {
    const token = post.platform === 'instagram' ? igToken : fbToken;
    if (!token || !post.remote_post_id) continue;
    checkedPosts += 1;

    try {
      const fields = post.platform === 'instagram' ? 'id,text,username,timestamp' : 'id,message,from,created_time';
      const cRes = await fetch(
        `${GRAPH}/${encodeURIComponent(post.remote_post_id)}/comments?fields=${fields}&limit=20&access_token=${encodeURIComponent(token)}`
      );
      const cData: any = await cRes.json().catch(() => ({}));
      const comments = Array.isArray(cData?.data) ? cData.data : [];

      for (const c of comments) {
        const cid = String(c.id || '');
        if (!cid || processedCommentIds.has(cid)) continue;
        // Skip our own Page/IG comments
        if (String(c.from?.id || '') === pageId || String(c.username || '').toLowerCase() === 'iwillglobal') {
          processedCommentIds.add(cid);
          continue;
        }
        processedCommentIds.add(cid);

        const text = String(c.message || c.text || '').trim();
        const author = String(c.from?.name || c.username || 'Social Prospect').trim();
        if (!text) continue;

        const isHotTrigger = TRIGGER_RE.test(text);
        const trackingUrl = `https://voice.iwillglobal.com/go/${post.tracking_code}`;

        // 1. Like comment on Facebook
        if (post.platform === 'facebook') {
          await fetch(`${GRAPH}/${encodeURIComponent(cid)}/likes`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ access_token: token }).toString(),
          }).catch(() => {});
        }

        // 2. Warm compliant public reply
        const replyMsg = isHotTrigger
          ? `Hi ${author}! We would love to help compare 104+ top-rated carriers for you at $0 broker fee. Tap here to grab a quick time slot: ${trackingUrl} or call Sarah 24/7 at ${OFFICIAL_IWG_PHONE}!`
          : `Thank you for engaging with I Will Global, ${author}! Reach our licensed team anytime at ${OFFICIAL_IWG_PHONE} or ${trackingUrl}.`;

        const replyEndpoint = post.platform === 'instagram' ? `${cid}/replies` : `${cid}/comments`;
        const rRes = await fetch(`${GRAPH}/${encodeURIComponent(replyEndpoint)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ message: replyMsg, access_token: token }).toString(),
        }).catch(() => null);
        if (rRes?.ok) repliedComments += 1;

        // 3. Create hot lead in IWG CRM + social_attributed_leads
        if (isHotTrigger) {
          const leadId = `lead-soc-${crypto.randomBytes(4).toString('hex')}`;
          const parts = author.split(/\s+/);
          await insert('leads', {
            id: leadId,
            first_name: parts[0] || 'Social',
            last_name: parts.slice(1).join(' ') || 'Prospect',
            phone: '(Pending Social Reply)',
            email: '',
            source: `social_${post.platform}`,
            status: 'new',
            notes: `Auto-harvested from ${post.platform} post ${post.tracking_code}. Comment: "${text}"`,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }).catch(() => {});

          await insert('social_attributed_leads', {
            id: `sal-${crypto.randomBytes(4).toString('hex')}`,
            post_id: post.id,
            tracking_code: post.tracking_code,
            lead_id: leadId,
            channel: `${post.platform}_comment`,
            caller_or_prospect_name: author,
            keyword_triggered: text.slice(0, 80),
            utm_source: post.platform,
            created_at: new Date().toISOString(),
          }).catch(() => {});
          leadsCreated += 1;
        }
      }
    } catch {
      // continue to next post
    }
  }

  return { checkedPosts, repliedComments, leadsCreated };
}
