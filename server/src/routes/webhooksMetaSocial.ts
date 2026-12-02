/**
 * I WILL GLOBAL INSURANCE & FINANCIAL SERVICES (IWG)
 * META SOCIAL COMMENT & DM WEBHOOK (FACEBOOK & INSTAGRAM)
 * Handles incoming webhooks from Meta Graph API v21.0.
 * Listens for comment keywords: PLAN, MEDICARE, QUOTE, INFO, WEALTH, COMPARE, ASSETS, LIVING, SWITCH.
 * Automatically:
 *   1. Generates instant public response & automated DM prompt
 *   2. Captures lead into IWG CRM PostgreSQL with utm_campaign tracking
 *   3. Queues immediate high-priority advisor / Sarah callback task
 */

import { Router } from 'express';
import type { Request, Response } from 'express';
import { insert, q } from '../db/index.ts';
import { createGoogleTask } from '../services/googleWorkspace.ts';
import { OFFICIAL_IWG_PHONE } from '../social/compliance.ts';
import { ContentGenerator } from '../social/ContentGenerator.ts';
import { SocialOptimizationLoop } from '../social/OptimizationLoop.ts';
import {
  FACEBOOK_PAGE_URL,
  loadPublishedLedger,
  publishBatchToFacebook,
  verifyFacebookPageConnection,
} from '../social/FacebookPublisher.ts';
import {
  INSTAGRAM_URL,
  loadPublishedInstagramLedger,
  publishBatchToInstagram,
  verifyInstagramConnection,
} from '../social/InstagramPublisher.ts';

export const metaSocialWebhook = Router();

const META_VERIFY_TOKEN = process.env.META_WEBHOOK_VERIFY_TOKEN || 'iwg_meta_social_verify_secret_2026';

const TRIGGER_KEYWORDS = [
  'PLAN',
  'MEDICARE',
  'QUOTE',
  'INFO',
  'WEALTH',
  'COMPARE',
  'ASSETS',
  'LIVING',
  'SWITCH',
];

/**
 * GET /webhooks/meta-social: Meta Webhook Handshake Verification
 */
metaSocialWebhook.get('/meta-social', (req: Request, res: Response) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === META_VERIFY_TOKEN) {
    console.log('[Meta Webhook] ✅ Webhook verified successfully.');
    return res.status(200).send(challenge);
  }

  return res.status(403).json({ error: 'Verification failed: invalid token' });
});

/**
 * POST /webhooks/meta-social: Ingest Comments & Direct Messages
 */
metaSocialWebhook.post('/meta-social', async (req: Request, res: Response) => {
  const body = req.body || {};

  // Meta sends event batches
  if (body.object === 'page' || body.object === 'instagram') {
    const entries = Array.isArray(body.entry) ? body.entry : [];

    for (const entry of entries) {
      const changes = Array.isArray(entry.changes) ? entry.changes : [];
      const messaging = Array.isArray(entry.messaging) ? entry.messaging : [];

      // 1. Process feed/post comments
      for (const change of changes) {
        if (change.field === 'feed' || change.field === 'comments') {
          await processCommentEvent(change.value, body.object);
        }
      }

      // 2. Process Instagram / Messenger DMs
      for (const msg of messaging) {
        if (msg.message && !msg.message.is_echo) {
          await processDirectMessageEvent(msg, body.object);
        }
      }
    }

    return res.status(200).send('EVENT_RECEIVED');
  }

  // Also support direct CRM test payloads
  if (body.trigger_keyword || body.comment_text) {
    const result = await processCommentEvent(body, body.platform || 'facebook');
    return res.json({ ok: true, lead: result });
  }

  return res.sendStatus(404);
});

/**
 * Ingests a comment event, checks trigger keywords, creates IWG CRM lead, and queues callback.
 */
export async function processCommentEvent(value: any, platform: string) {
  const commentText = String(value.message || value.comment_text || '').trim();
  const upper = commentText.toUpperCase();
  const matchedKeyword = TRIGGER_KEYWORDS.find((k) => upper.includes(k)) || 'GENERAL_INQUIRY';

  const senderName = value.from?.name || value.sender_name || 'Social Prospect';
  const senderId = value.from?.id || value.sender_id || `social-user-${Date.now()}`;
  const crmTrackingTag = value.crm_tracking_tag || value.post_id || `${platform.toUpperCase()}_AUTO_LEAD`;
  const phone = value.phone || '';

  console.log(`[Meta Webhook] 🔔 Incoming ${platform} comment from ${senderName}: "${commentText}" (Matched: ${matchedKeyword})`);

  // 1. Formulate instant reply
  const replyMessage = `Hi ${senderName}! We just sent you a direct message with our ${matchedKeyword} guide and multi-carrier comparison across 104+ carriers. You can also reach our 24/7 office line directly at ${OFFICIAL_IWG_PHONE}.`;

  // 2. Insert into IWG CRM leads
  const leadId = `lead-social-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  try {
    await insert('leads', {
      id: leadId,
      first_name: senderName.split(' ')[0] || 'Social',
      last_name: senderName.split(' ').slice(1).join(' ') || 'Prospect',
      phone: phone || '(Pending Social DM)',
      email: value.email || '',
      source: `meta_${platform}`,
      status: 'new',
      notes: `Captured from ${platform} comment: "${commentText}". Matched trigger: ${matchedKeyword}. UTM Campaign: ${crmTrackingTag}.`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    // 3. Queue high-priority follow-up activity
    await insert('activities', {
      id: `act-${Date.now()}`,
      type: 'task',
      subject: `[SOCIAL LEAD] ${senderName} — Comment Keyword: ${matchedKeyword}`,
      body: `Comment: "${commentText}" on ${platform}. Follow up with ${matchedKeyword} materials or telephone appointment.`,
      related_type: 'lead',
      related_id: leadId,
      status: 'pending',
      priority: 'high',
      due_at: new Date().toISOString(),
    });

    // 4. Create Google Task for King Amen Ra / Sarah Queue
    await createGoogleTask({
      title: `[CALL SOCIAL LEAD] ${senderName} — ${matchedKeyword}`,
      notes: `Captured from ${platform} post (${crmTrackingTag}).\nComment: "${commentText}"\nImmediate phone call or DM response required.`,
      urgency: 'high',
      callerName: senderName,
      callerPhone: phone || 'DM Response Needed',
    }, true).catch(() => {});

    return {
      leadId,
      senderName,
      matchedKeyword,
      replyMessage,
      crmTrackingTag,
    };
  } catch (err: any) {
    console.error('[Meta Webhook] Error saving social lead to CRM:', err.message);
    return null;
  }
}

/**
 * Ingests a direct message event.
 */
export async function processDirectMessageEvent(msg: any, platform: string) {
  const senderId = msg.sender?.id || 'unknown';
  const text = String(msg.message?.text || '').trim();

  console.log(`[Meta Webhook] 📩 Incoming ${platform} DM from ${senderId}: "${text}"`);
  return processCommentEvent({
    message: text,
    sender_name: `DM User ${senderId.slice(-4)}`,
    sender_id: senderId,
    crm_tracking_tag: `${platform.toUpperCase()}_DM`,
  }, platform);
}

/**
 * GET /webhooks/meta-social/status
 * Full daily posting verification for Facebook (IWGIAHealthCareAgent) & Instagram (@iwillglobal).
 */
metaSocialWebhook.get('/meta-social/status', async (_req: Request, res: Response) => {
  const todayMst = SocialOptimizationLoop.getTodayDateMst();
  const [facebook, instagram] = await Promise.all([
    verifyFacebookPageConnection(),
    verifyInstagramConnection(),
  ]);
  const fbToday = loadPublishedLedger().filter((r) => r.date_mst === todayMst).length;
  const igToday = loadPublishedInstagramLedger().filter((r) => r.date_mst === todayMst).length;
  return res.json({
    dateMst: todayMst,
    dailyTargetPerPlatform: 5,
    facebook: { ...facebook, publishedToday: fbToday },
    instagram: { ...instagram, publishedToday: igToday },
  });
});

/**
 * POST /webhooks/meta-social/publish-all
 * Publishes today's 5-post batch to BOTH Facebook (IWGIAHealthCareAgent) & Instagram (@iwillglobal).
 */
metaSocialWebhook.post('/meta-social/publish-all', async (req: Request, res: Response) => {
  const expectedToken = process.env.GV_BRIDGE_TOKEN || 'iwg-sarah-cloud-bridge-v10-9455';
  const provided = String(req.headers['x-iwg-bridge-token'] || '');
  if (!provided || provided !== expectedToken) {
    return res.status(401).json({ error: 'Unauthorized: missing or invalid x-iwg-bridge-token' });
  }
  const todayMst = SocialOptimizationLoop.getTodayDateMst();
  const count = Number(req.body?.count || 5);
  const limit = req.body?.limit ? Number(req.body.limit) : undefined;
  const dryRun = Boolean(req.body?.dryRun);
  const batch = ContentGenerator.generateDailyBatch(todayMst, count);
  const [facebook, instagram] = await Promise.all([
    publishBatchToFacebook(batch, { dryRun, limit }),
    publishBatchToInstagram(batch, { dryRun, limit }),
  ]);
  return res.json({
    ok: facebook.every((r) => r.ok) && instagram.every((r) => r.ok),
    dateMst: todayMst,
    targets: { facebook: FACEBOOK_PAGE_URL, instagram: INSTAGRAM_URL },
    facebook,
    instagram,
  });
});

/**
 * GET /webhooks/meta-social/facebook-status
 * Verifies Facebook Page publishing target (https://www.facebook.com/IWGIAHealthCareAgent) & token status.
 */
metaSocialWebhook.get('/meta-social/facebook-status', async (_req: Request, res: Response) => {
  const status = await verifyFacebookPageConnection();
  return res.json(status);
});

/**
 * POST /webhooks/meta-social/publish-facebook
 * Publishes today's generated social batch to https://www.facebook.com/IWGIAHealthCareAgent.
 * Requires x-iwg-bridge-token header matching GV_BRIDGE_TOKEN.
 */
metaSocialWebhook.post('/meta-social/publish-facebook', async (req: Request, res: Response) => {
  const expectedToken = process.env.GV_BRIDGE_TOKEN || 'iwg-sarah-cloud-bridge-v10-9455';
  const provided = String(req.headers['x-iwg-bridge-token'] || '');
  if (!provided || provided !== expectedToken) {
    return res.status(401).json({ error: 'Unauthorized: missing or invalid x-iwg-bridge-token' });
  }
  const todayMst = SocialOptimizationLoop.getTodayDateMst();
  const count = Number(req.body?.count || 5);
  const limit = req.body?.limit ? Number(req.body.limit) : undefined;
  const dryRun = Boolean(req.body?.dryRun);
  const batch = ContentGenerator.generateDailyBatch(todayMst, count);
  const results = await publishBatchToFacebook(batch, { dryRun, limit });
  return res.json({
    ok: results.every((r) => r.ok),
    targetPageUrl: FACEBOOK_PAGE_URL,
    dateMst: todayMst,
    results,
  });
});
