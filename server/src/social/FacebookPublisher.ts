/**
 * I WILL GLOBAL INSURANCE & FINANCIAL SERVICES (IWG)
 * OFFICIAL FACEBOOK PAGE PUBLISHER (Meta Graph API v21.0)
 *
 * Permanently targets: https://www.facebook.com/IWGIAHealthCareAgent
 * Required env vars for live publishing:
 *   - FACEBOOK_PAGE_ACCESS_TOKEN (or META_PAGE_ACCESS_TOKEN) with pages_manage_posts & pages_read_engagement
 *   - FACEBOOK_PAGE_ID (optional — auto-resolved from handle IWGIAHealthCareAgent if omitted)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DailySocialBatch, SocialPostPayload } from './types.ts';

export const FACEBOOK_PAGE_HANDLE = 'IWGIAHealthCareAgent';
export const FACEBOOK_PAGE_URL = 'https://www.facebook.com/IWGIAHealthCareAgent';
const GRAPH_API_BASE = 'https://graph.facebook.com/v21.0';
const PUBLIC_MEDIA_BASE = String(
  process.env.SOCIAL_MEDIA_CDN_BASE ||
    'https://raw.githubusercontent.com/knghru-lgtm/i-will-global-fc8c99c6/main/client/public'
).replace(/\/+$/, '');

const BRANDED_VIDEO_POOL = [
  `${PUBLIC_MEDIA_BASE}/videos/welcome-video.mp4`,
  `${PUBLIC_MEDIA_BASE}/videos/medicare-guide-2027.mp4`,
];

const BRANDED_IMAGE_POOL = [
  `${PUBLIC_MEDIA_BASE}/iwg-social-1.jpg`,
  `${PUBLIC_MEDIA_BASE}/iwg-social-2.jpg`,
];

export function selectFacebookMediaAsset(post: SocialPostPayload): {
  kind: 'video' | 'photo';
  url: string;
} {
  const isVideoSlot = post.format === 'short_form_video' || post.format === 'evening_check_in';
  const hashSeed = Array.from(String(post.id || '0')).reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  if (isVideoSlot) {
    return {
      kind: 'video',
      url: BRANDED_VIDEO_POOL[hashSeed % BRANDED_VIDEO_POOL.length],
    };
  }
  return {
    kind: 'photo',
    url: BRANDED_IMAGE_POOL[hashSeed % BRANDED_IMAGE_POOL.length],
  };
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const LEDGER_PATH = path.join(REPO_ROOT, 'server', 'data', 'social_queue', 'published-facebook.json');

export interface PublishedFacebookRecord {
  local_post_id: string;
  date_mst: string;
  slot_time_mst: string;
  facebook_post_id: string;
  facebook_comment_id?: string | null;
  facebook_page_url: string;
  published_at_iso: string;
}

export interface FacebookPublishResult {
  ok: boolean;
  pageUrl: string;
  pageId?: string;
  localPostId: string;
  facebookPostId?: string;
  facebookCommentId?: string | null;
  skipped?: boolean;
  reason?: string;
}

export function getFacebookPageAccessToken(): string {
  return String(
    process.env.FACEBOOK_PAGE_ACCESS_TOKEN ||
      process.env.META_PAGE_ACCESS_TOKEN ||
      ''
  ).trim();
}

export function loadPublishedLedger(): PublishedFacebookRecord[] {
  try {
    if (fs.existsSync(LEDGER_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf-8'));
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch {
    // ignore corrupt ledger
  }
  return [];
}

function savePublishedLedger(records: PublishedFacebookRecord[]): void {
  fs.mkdirSync(path.dirname(LEDGER_PATH), { recursive: true });
  fs.writeFileSync(LEDGER_PATH, JSON.stringify(records, null, 2), 'utf-8');
}

export async function resolveFacebookPageId(accessToken: string): Promise<{
  pageId: string;
  pageName: string;
  pageLink: string;
}> {
  const explicitId = String(process.env.FACEBOOK_PAGE_ID || process.env.META_PAGE_ID || '').trim();
  const targetLookup = explicitId || FACEBOOK_PAGE_HANDLE;
  const url = `${GRAPH_API_BASE}/${encodeURIComponent(targetLookup)}?fields=id,name,link,username&access_token=${encodeURIComponent(accessToken)}`;
  const res = await fetch(url);
  const data: any = await res.json();
  if (!res.ok || !data?.id) {
    throw new Error(
      `Meta Graph API failed to resolve Facebook Page (${FACEBOOK_PAGE_URL}): ${data?.error?.message || res.statusText}`
    );
  }
  const pageLink = String(data.link || FACEBOOK_PAGE_URL);
  const username = String(data.username || '');
  if (
    username &&
    username.toLowerCase() !== FACEBOOK_PAGE_HANDLE.toLowerCase() &&
    !pageLink.toLowerCase().includes(FACEBOOK_PAGE_HANDLE.toLowerCase())
  ) {
    throw new Error(
      `Refusing to post: resolved Facebook Page "${data.name}" (${pageLink}) does not match required Page ${FACEBOOK_PAGE_URL}.`
    );
  }
  return {
    pageId: String(data.id),
    pageName: String(data.name || FACEBOOK_PAGE_HANDLE),
    pageLink,
  };
}

export async function verifyFacebookPageConnection(): Promise<{
  configured: boolean;
  connected: boolean;
  targetPageUrl: string;
  targetPageHandle: string;
  pageId?: string;
  pageName?: string;
  publishedCount: number;
  error?: string;
}> {
  const ledger = loadPublishedLedger();
  const token = getFacebookPageAccessToken();
  if (!token) {
    return {
      configured: false,
      connected: false,
      targetPageUrl: FACEBOOK_PAGE_URL,
      targetPageHandle: FACEBOOK_PAGE_HANDLE,
      publishedCount: ledger.length,
      error: 'Missing FACEBOOK_PAGE_ACCESS_TOKEN (or META_PAGE_ACCESS_TOKEN) in environment.',
    };
  }
  try {
    const resolved = await resolveFacebookPageId(token);
    return {
      configured: true,
      connected: true,
      targetPageUrl: FACEBOOK_PAGE_URL,
      targetPageHandle: FACEBOOK_PAGE_HANDLE,
      pageId: resolved.pageId,
      pageName: resolved.pageName,
      publishedCount: ledger.length,
    };
  } catch (err: any) {
    return {
      configured: true,
      connected: false,
      targetPageUrl: FACEBOOK_PAGE_URL,
      targetPageHandle: FACEBOOK_PAGE_HANDLE,
      publishedCount: ledger.length,
      error: err?.message || String(err),
    };
  }
}

export function formatFacebookMessage(post: SocialPostPayload): string {
  const story = String(post.facebook_copy?.story_copy || '').trim();
  const cta = String(post.facebook_copy?.phone_cta || '').trim();
  if (cta && !story.includes(cta)) {
    return `${story}\n\n${cta}`;
  }
  return story;
}

export async function publishPostToFacebook(
  post: SocialPostPayload,
  options: { dryRun?: boolean; force?: boolean } = {}
): Promise<FacebookPublishResult> {
  const ledger = loadPublishedLedger();
  if (!options.force) {
    const existing = ledger.find((r) => r.local_post_id === post.id);
    if (existing) {
      return {
        ok: true,
        skipped: true,
        pageUrl: FACEBOOK_PAGE_URL,
        localPostId: post.id,
        facebookPostId: existing.facebook_post_id,
        reason: `Already published to ${FACEBOOK_PAGE_URL} at ${existing.published_at_iso}`,
      };
    }
  }

  const token = getFacebookPageAccessToken();
  if (!token) {
    return {
      ok: false,
      pageUrl: FACEBOOK_PAGE_URL,
      localPostId: post.id,
      reason: `Cannot publish to ${FACEBOOK_PAGE_URL}: FACEBOOK_PAGE_ACCESS_TOKEN is not configured.`,
    };
  }

  const message = formatFacebookMessage(post);
  if (options.dryRun) {
    return {
      ok: true,
      skipped: true,
      pageUrl: FACEBOOK_PAGE_URL,
      localPostId: post.id,
      reason: `[DRY RUN] Ready to publish ${message.length} chars to ${FACEBOOK_PAGE_URL}`,
    };
  }

  const { pageId } = await resolveFacebookPageId(token);
  const media = selectFacebookMediaAsset(post);

  let facebookPostId = '';
  let mediaKindUsed: 'video' | 'photo' | 'feed' = media.kind;
  let lastError = '';

  // 1. Primary Rich Media Publish: Short Video (/videos) or Branded Photo (/photos)
  if (media.kind === 'video') {
    const vidBody = new URLSearchParams({
      file_url: media.url,
      title: String(post.scroll_stopping_hook || 'I Will Global Insurance & Financial Services').slice(0, 240),
      description: message,
      access_token: token,
    });
    const vidRes = await fetch(`${GRAPH_API_BASE}/${encodeURIComponent(pageId)}/videos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: vidBody.toString(),
    });
    const vidData: any = await vidRes.json().catch(() => ({}));
    if (vidRes.ok && vidData?.id) {
      facebookPostId = String(vidData.id);
    } else {
      lastError = vidData?.error?.message || vidRes.statusText;
    }
  }

  // 2. Photo publish (primary for photo slots, or fallback if video upload failed)
  if (!facebookPostId) {
    mediaKindUsed = 'photo';
    const photoUrl = media.kind === 'photo' ? media.url : BRANDED_IMAGE_POOL[0];
    const photoBody = new URLSearchParams({
      url: photoUrl,
      caption: message,
      published: 'true',
      access_token: token,
    });
    const photoRes = await fetch(`${GRAPH_API_BASE}/${encodeURIComponent(pageId)}/photos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: photoBody.toString(),
    });
    const photoData: any = await photoRes.json().catch(() => ({}));
    if (photoRes.ok && (photoData?.post_id || photoData?.id)) {
      facebookPostId = String(photoData.post_id || photoData.id);
    } else {
      lastError = photoData?.error?.message || photoRes.statusText;
    }
  }

  // 3. Final fallback to text /feed only if both video and photo endpoints rejected
  if (!facebookPostId) {
    mediaKindUsed = 'feed';
    const feedBody = new URLSearchParams({
      message,
      access_token: token,
    });
    const postRes = await fetch(`${GRAPH_API_BASE}/${encodeURIComponent(pageId)}/feed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: feedBody.toString(),
    });
    const postData: any = await postRes.json().catch(() => ({}));
    if (!postRes.ok || !postData?.id) {
      return {
        ok: false,
        pageUrl: FACEBOOK_PAGE_URL,
        pageId,
        localPostId: post.id,
        reason: `Meta Graph API publish failed (${lastError || postData?.error?.message || postRes.statusText})`,
      };
    }
    facebookPostId = String(postData.id);
  }

  console.log(
    `[FacebookPublisher] Published ${post.id} as ${mediaKindUsed.toUpperCase()} (${media.url}) -> ${facebookPostId}`
  );
  let facebookCommentId: string | null = null;

  const firstComment = String(post.facebook_copy?.first_comment_link || '').trim();
  if (firstComment) {
    try {
      const commentBody = new URLSearchParams({
        message: firstComment,
        access_token: token,
      });
      const cRes = await fetch(`${GRAPH_API_BASE}/${encodeURIComponent(facebookPostId)}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: commentBody.toString(),
      });
      const cData: any = await cRes.json();
      if (cRes.ok && cData?.id) {
        facebookCommentId = String(cData.id);
      }
    } catch {
      // Non-fatal: main Facebook post succeeded
    }
  }

  ledger.push({
    local_post_id: post.id,
    date_mst: post.date_mst,
    slot_time_mst: post.slot_time_mst,
    facebook_post_id: facebookPostId,
    facebook_comment_id: facebookCommentId,
    facebook_page_url: FACEBOOK_PAGE_URL,
    published_at_iso: new Date().toISOString(),
  });
  savePublishedLedger(ledger);

  return {
    ok: true,
    pageUrl: FACEBOOK_PAGE_URL,
    pageId,
    localPostId: post.id,
    facebookPostId,
    facebookCommentId,
  };
}

export async function publishBatchToFacebook(
  batch: DailySocialBatch,
  options: { dryRun?: boolean; limit?: number; force?: boolean } = {}
): Promise<FacebookPublishResult[]> {
  const posts = typeof options.limit === 'number' && options.limit > 0
    ? batch.posts.slice(0, options.limit)
    : batch.posts;
  const results: FacebookPublishResult[] = [];
  for (const post of posts) {
    const res = await publishPostToFacebook(post, options);
    results.push(res);
    if (!res.ok && res.reason?.includes('FACEBOOK_PAGE_ACCESS_TOKEN is not configured')) {
      break;
    }
  }
  return results;
}
