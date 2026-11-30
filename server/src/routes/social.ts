/**
 * I WILL GLOBAL INSURANCE & FINANCIAL SERVICES (IWG)
 * MASTER AUTONOMOUS SOCIAL MEDIA CRM ROUTER
 * Exposes social media schedule, ready-to-publish assets, and compliance audits to IWG CRM.
 */

import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContentGenerator } from '../social/ContentGenerator.ts';
import { SocialOptimizationLoop } from '../social/OptimizationLoop.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const QUEUE_DIR = path.join(REPO_ROOT, 'server', 'data', 'social_queue');
const AUDITS_DIR = path.join(REPO_ROOT, 'server', 'data', 'social_audits');

export const socialRouter = Router();
export const publicSocialRouter = Router();

// Ensure storage directories exist
fs.mkdirSync(QUEUE_DIR, { recursive: true });
fs.mkdirSync(AUDITS_DIR, { recursive: true });

// ------------------------------------------------------------------ Public Endpoints
publicSocialRouter.get('/social/today', (_req, res) => {
  try {
    const todayMst = SocialOptimizationLoop.getTodayDateMst();
    const queueFile = path.join(QUEUE_DIR, `queue-${todayMst}.json`);

    if (fs.existsSync(queueFile)) {
      const batch = JSON.parse(fs.readFileSync(queueFile, 'utf-8'));
      return res.json({ ok: true, batch });
    }

    const newBatch = ContentGenerator.generateDailyBatch(todayMst, 5);
    fs.writeFileSync(queueFile, JSON.stringify(newBatch, null, 2), 'utf-8');
    return res.json({ ok: true, batch: newBatch });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ------------------------------------------------------------------ Authenticated Endpoints
socialRouter.get('/today', (_req, res) => {
  try {
    const todayMst = SocialOptimizationLoop.getTodayDateMst();
    const queueFile = path.join(QUEUE_DIR, `queue-${todayMst}.json`);

    if (fs.existsSync(queueFile)) {
      const batch = JSON.parse(fs.readFileSync(queueFile, 'utf-8'));
      return res.json({ ok: true, batch });
    }

    const newBatch = ContentGenerator.generateDailyBatch(todayMst, 5);
    fs.writeFileSync(queueFile, JSON.stringify(newBatch, null, 2), 'utf-8');
    return res.json({ ok: true, batch: newBatch });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

socialRouter.get('/queue', (_req, res) => {
  try {
    const files = fs.readdirSync(QUEUE_DIR).filter((f) => f.startsWith('queue-') && f.endsWith('.json'));
    const batches = files.map((f) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(QUEUE_DIR, f), 'utf-8'));
      } catch {
        return null;
      }
    }).filter(Boolean);

    return res.json({ ok: true, batches });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

socialRouter.get('/audits', (_req, res) => {
  try {
    const files = fs.readdirSync(AUDITS_DIR).filter((f) => f.startsWith('audit-') && f.endsWith('.json'));
    const audits = files.map((f) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(AUDITS_DIR, f), 'utf-8'));
      } catch {
        return null;
      }
    }).filter(Boolean);

    return res.json({ ok: true, audits });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

socialRouter.post('/generate', (req, res) => {
  try {
    const { date, count } = req.body || {};
    const targetDate = date || SocialOptimizationLoop.getTodayDateMst();
    const postCount = typeof count === 'number' ? Math.max(3, Math.min(5, count)) : 5;

    const batch = ContentGenerator.generateDailyBatch(targetDate, postCount);
    const queueFile = path.join(QUEUE_DIR, `queue-${targetDate}.json`);
    fs.writeFileSync(queueFile, JSON.stringify(batch, null, 2), 'utf-8');

    return res.json({ ok: true, batch });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

socialRouter.post('/optimize', (_req, res) => {
  try {
    const audit = SocialOptimizationLoop.executeNightlyOptimization();
    return res.json({ ok: true, audit });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});
