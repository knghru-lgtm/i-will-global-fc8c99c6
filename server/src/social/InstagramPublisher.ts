/**
 * I WILL GLOBAL INSURANCE & FINANCIAL SERVICES (IWG)
 * OFFICIAL INSTAGRAM BUSINESS PUBLISHER (Meta Graph API v21.0)
 *
 * Permanently targets: https://www.instagram.com/iwillglobal/ (@iwillglobal)
 * Required env vars for live publishing:
 *   - INSTAGRAM_ACCESS_TOKEN (or FACEBOOK_PAGE_ACCESS_TOKEN / META_PAGE_ACCESS_TOKEN)
 *     with instagram_basic, instagram_content_publish, pages_read_engagement
 *   - INSTAGRAM_ACCOUNT_ID (optional — auto-resolved from Facebook Page IWGIAHealthCareAgent if linked)
 *   - INSTAGRAM_DEFAULT_IMAGE_URL (optional — defaults to https://iwillglobal.com/logo.png)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DailySocialBatch, SocialPostPayload } from './types.ts';
import { getFacebookPageAccessToken, resolveFacebookPageId } from './FacebookPublisher.ts';

export const INSTAGRAM_HANDLE = 'iwillglobal';
export const INSTAGRAM_URL = 'https://www.instagram.com/iwillglobal/';
const GRAPH_API_BASE = 'https://graph.facebook.com/v21.0';
const PUBLIC_MEDIA_BASE = String(
  process.env.SOCIAL_MEDIA_CDN_BASE ||
    'https://raw.githubusercontent.com/knghru-lgtm/i-will-global-fc8c99c6/main/client/public'
).replace(/\/+$/, '');
const INSTAGRAM_JPEG_POOL = [
  `${PUBLIC_MEDIA_BASE}/iwg-social-1.jpg`,
  `${PUBLIC_MEDIA_BASE}/iwg-social-2.jpg`,
];
const DEFAULT_IMAGE_URL = INSTAGRAM_JPEG_POOL[0];

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const LEDGER_PATH = path.join(REPO_ROOT, 'server', 'data', 'social_queue', 'published-instagram.json');

export interface PublishedInstagramRecord {
  local_post_id: string;
  date_mst: string;
  slot_time_mst: string;
  instagram_media_id: string;
  instagram_url: string;
  published_at_iso: string;
}

export interface InstagramPublishResult {
  ok: boolean;
  instagramUrl: string;
  igAccountId?: string;
  localPostId: string;
  instagramMediaId?: string;
  permalink?: string;
  skipped?: boolean;
  reason?: string;
}

export function getInstagramAccessToken(): string {
  return String(
    process.env.INSTAGRAM_ACCESS_TOKEN ||
      getFacebookPageAccessToken() ||
      ''
  ).trim();
}

export function loadPublishedInstagramLedger(): PublishedInstagramRecord[] {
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

function savePublishedInstagramLedger(records: PublishedInstagramRecord[]): void {
  fs.mkdirSync(path.dirname(LEDGER_PATH), { recursive: true });
  fs.writeFileSync(LEDGER_PATH, JSON.stringify(records, null, 2), 'utf-8');
}

export async function resolveInstagramAccountId(accessToken: string): Promise<{
  igAccountId: string;
  username: string;
}> {
  let igId = String(
    process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID ||
      process.env.INSTAGRAM_ACCOUNT_ID ||
      process.env.IG_USER_ID ||
      ''
  ).trim();

  if (!igId) {
    const { pageId } = await resolveFacebookPageId(accessToken);
    const linkRes = await fetch(
      `${GRAPH_API_BASE}/${encodeURIComponent(pageId)}?fields=instagram_business_account{id,username}&access_token=${encodeURIComponent(accessToken)}`
    );
    const linkData: any = await linkRes.json();
    igId = String(linkData?.instagram_business_account?.id || '').trim();
    if (!igId) {
      throw new Error(
        `No linked Instagram Business Account found on Facebook Page (${pageId}). Link @${INSTAGRAM_HANDLE} to your Facebook Page in Meta Business Suite or set INSTAGRAM_ACCOUNT_ID.`
      );
    }
  }

  const igRes = await fetch(
    `${GRAPH_API_BASE}/${encodeURIComponent(igId)}?fields=id,username&access_token=${encodeURIComponent(accessToken)}`
  );
  const igData: any = await igRes.json();
  if (!igRes.ok || !igData?.id) {
    throw new Error(
      `Meta Graph API failed to verify Instagram account (${INSTAGRAM_URL}): ${igData?.error?.message || igRes.statusText}`
    );
  }
  const username = String(igData.username || '');
  if (username && username.toLowerCase() !== INSTAGRAM_HANDLE.toLowerCase()) {
    throw new Error(
      `Refusing to post: resolved Instagram account "@${username}" does not match required account ${INSTAGRAM_URL}.`
    );
  }

  return {
    igAccountId: String(igData.id),
    username: username || INSTAGRAM_HANDLE,
  };
}

export async function verifyInstagramConnection(): Promise<{
  configured: boolean;
  connected: boolean;
  targetInstagramUrl: string;
  targetInstagramHandle: string;
  igAccountId?: string;
  username?: string;
  publishedCount: number;
  error?: string;
}> {
  const ledger = loadPublishedInstagramLedger();
  const token = getInstagramAccessToken();
  if (!token) {
    return {
      configured: false,
      connected: false,
      targetInstagramUrl: INSTAGRAM_URL,
      targetInstagramHandle: INSTAGRAM_HANDLE,
      publishedCount: ledger.length,
      error: 'Missing INSTAGRAM_ACCESS_TOKEN / FACEBOOK_PAGE_ACCESS_TOKEN in environment.',
    };
  }
  try {
    const resolved = await resolveInstagramAccountId(token);
    return {
      configured: true,
      connected: true,
      targetInstagramUrl: INSTAGRAM_URL,
      targetInstagramHandle: INSTAGRAM_HANDLE,
      igAccountId: resolved.igAccountId,
      username: resolved.username,
      publishedCount: ledger.length,
    };
  } catch (err: any) {
    return {
      configured: true,
      connected: false,
      targetInstagramUrl: INSTAGRAM_URL,
      targetInstagramHandle: INSTAGRAM_HANDLE,
      publishedCount: ledger.length,
      error: err?.message || String(err),
    };
  }
}

export function formatInstagramCaption(post: SocialPostPayload): string {
  const caption = String(post.instagram_caption?.caption || '').trim();
  const tags = Array.isArray(post.instagram_caption?.hashtags)
    ? post.instagram_caption.hashtags.filter(Boolean).join(' ')
    : '';
  const combined = tags && !caption.includes(tags) ? `${caption}\n\n${tags}` : caption;
  // Instagram caption hard limit is 2,200 characters
  return combined.slice(0, 2190);
}

export async function publishPostToInstagram(
  post: SocialPostPayload,
  options: { dryRun?: boolean; force?: boolean; imageUrl?: string } = {}
): Promise<InstagramPublishResult> {
  const ledger = loadPublishedInstagramLedger();
  if (!options.force) {
    const existing = ledger.find((r) => r.local_post_id === post.id);
    if (existing) {
      return {
        ok: true,
        skipped: true,
        instagramUrl: INSTAGRAM_URL,
        localPostId: post.id,
        instagramMediaId: existing.instagram_media_id,
        reason: `Already published to ${INSTAGRAM_URL} at ${existing.published_at_iso}`,
      };
    }
  }

  const token = getInstagramAccessToken();
  if (!token) {
    return {
      ok: false,
      instagramUrl: INSTAGRAM_URL,
      localPostId: post.id,
      reason: `Cannot publish to ${INSTAGRAM_URL}: INSTAGRAM_ACCESS_TOKEN / FACEBOOK_PAGE_ACCESS_TOKEN is not configured.`,
    };
  }

  const caption = formatInstagramCaption(post);
  const hashSeed = Array.from(String(post.id || '0')).reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const pooledImage = INSTAGRAM_JPEG_POOL[hashSeed % INSTAGRAM_JPEG_POOL.length];
  const imageUrl = String(
    options.imageUrl || process.env.INSTAGRAM_DEFAULT_IMAGE_URL || pooledImage || DEFAULT_IMAGE_URL
  ).trim();

  if (options.dryRun) {
    return {
      ok: true,
      skipped: true,
      instagramUrl: INSTAGRAM_URL,
      localPostId: post.id,
      reason: `[DRY RUN] Ready to publish ${caption.length} chars + image (${imageUrl}) to ${INSTAGRAM_URL}`,
    };
  }

  const { igAccountId } = await resolveInstagramAccountId(token);

  // Step 1: Create IG Media Container
  const containerBody = new URLSearchParams({
    image_url: imageUrl,
    caption,
    access_token: token,
  });
  const createRes = await fetch(`${GRAPH_API_BASE}/${encodeURIComponent(igAccountId)}/media`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: containerBody.toString(),
  });
  const createData: any = await createRes.json();
  if (!createRes.ok || !createData?.id) {
    return {
      ok: false,
      instagramUrl: INSTAGRAM_URL,
      igAccountId,
      localPostId: post.id,
      reason: `Meta Graph API IG media container failed: ${createData?.error?.message || createRes.statusText}`,
    };
  }

  const containerId = String(createData.id);

  // Step 1b: Poll container status until FINISHED (up to 30s)
  for (let attempt = 0; attempt < 15; attempt++) {
    const stRes = await fetch(
      `${GRAPH_API_BASE}/${encodeURIComponent(containerId)}?fields=status_code,status&access_token=${encodeURIComponent(token)}`
    );
    const stData: any = await stRes.json().catch(() => ({}));
    const code = String(stData?.status_code || '').toUpperCase();
    if (code === 'FINISHED' || !code) break;
    if (code === 'ERROR' || code === 'EXPIRED') {
      return {
        ok: false,
        instagramUrl: INSTAGRAM_URL,
        igAccountId,
        localPostId: post.id,
        reason: `Instagram media container failed with status_code=${code}: ${stData?.status || 'unknown error'}`,
      };
    }
    await new Promise((r) => setTimeout(r, 2000));
  }

  // Step 2: Publish IG Media Container
  const publishBody = new URLSearchParams({
    creation_id: containerId,
    access_token: token,
  });
  const pubRes = await fetch(`${GRAPH_API_BASE}/${encodeURIComponent(igAccountId)}/media_publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: publishBody.toString(),
  });
  const pubData: any = await pubRes.json();
  if (!pubRes.ok || !pubData?.id) {
    return {
      ok: false,
      instagramUrl: INSTAGRAM_URL,
      igAccountId,
      localPostId: post.id,
      reason: `Meta Graph API IG media publish failed: ${pubData?.error?.message || pubRes.statusText}`,
    };
  }

  const instagramMediaId = String(pubData.id);
  let permalink = INSTAGRAM_URL;
  try {
    const pmRes = await fetch(
      `${GRAPH_API_BASE}/${encodeURIComponent(instagramMediaId)}?fields=permalink&access_token=${encodeURIComponent(token)}`
    );
    const pmData: any = await pmRes.json();
    if (pmRes.ok && pmData?.permalink) permalink = String(pmData.permalink);
  } catch {
    // fallback to profile URL
  }

  ledger.push({
    local_post_id: post.id,
    date_mst: post.date_mst,
    slot_time_mst: post.slot_time_mst,
    instagram_media_id: instagramMediaId,
    instagram_url: permalink,
    published_at_iso: new Date().toISOString(),
  });
  savePublishedInstagramLedger(ledger);

  return {
    ok: true,
    instagramUrl: INSTAGRAM_URL,
    igAccountId,
    localPostId: post.id,
    instagramMediaId,
    permalink,
  };
}

export async function publishBatchToInstagram(
  batch: DailySocialBatch,
  options: { dryRun?: boolean; limit?: number; force?: boolean } = {}
): Promise<InstagramPublishResult[]> {
  const posts =
    typeof options.limit === 'number' && options.limit > 0
      ? batch.posts.slice(0, options.limit)
      : batch.posts;
  const results: InstagramPublishResult[] = [];
  for (const post of posts) {
    const res = await publishPostToInstagram(post, options);
    results.push(res);
    if (!res.ok && res.reason?.includes('is not configured')) {
      break;
    }
  }
  return results;
}
