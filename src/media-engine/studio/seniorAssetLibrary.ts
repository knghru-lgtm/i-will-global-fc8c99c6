/**
 * IWG INCLUSIVE 65+ ACTIVE SENIOR ROUND-ROBIN DIVERSITY ROTATOR
 * (src/media-engine/studio/seniorAssetLibrary.ts)
 *
 * Reads `public/media/seniors-65plus/manifest.json` and rotates consecutive
 * Facebook, Instagram, and YouTube posts across different ethnic/cultural communities
 * and activities without repeating the same demographic group or activity back-to-back.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT =
  path.basename(__dirname) === 'api'
    ? path.resolve(__dirname, '..')
    : path.resolve(__dirname, '..', '..', '..');

export const SENIORS_LIBRARY_DIR = path.join(REPO_ROOT, 'public', 'media', 'seniors-65plus');
export const SENIORS_MANIFEST_PATH = path.join(SENIORS_LIBRARY_DIR, 'manifest.json');
const ROTATION_STATE_PATH = path.join(REPO_ROOT, 'server', 'data', 'social_queue', 'senior-diversity-state.json');

export interface SeniorAssetRecord {
  id: string;
  file: string;
  relative_path: string;
  public_url: string;
  demographic_group: string;
  demographic_slug: string;
  activity: string;
  aspect_ratio: '4:5' | '9:16';
  width: number;
  height: number;
  vision_score: number;
  vision_feedback?: string;
}

interface RotationState {
  lastAssetId: string | null;
  lastDemographicSlug: string | null;
  lastActivity: string | null;
  usageCounts: Record<string, number>;
  history: Array<{
    at: string;
    assetId: string;
    demographic_slug: string;
    activity: string;
    aspect_ratio: string;
    platform?: string;
  }>;
}

function loadManifestAssets(): SeniorAssetRecord[] {
  try {
    if (!fs.existsSync(SENIORS_MANIFEST_PATH)) return [];
    const parsed = JSON.parse(fs.readFileSync(SENIORS_MANIFEST_PATH, 'utf8'));
    if (!Array.isArray(parsed?.assets)) return [];
    return parsed.assets.filter((a: any) => a?.file && fs.existsSync(path.join(SENIORS_LIBRARY_DIR, a.file)));
  } catch {
    return [];
  }
}

function loadState(): RotationState {
  try {
    if (fs.existsSync(ROTATION_STATE_PATH)) {
      return JSON.parse(fs.readFileSync(ROTATION_STATE_PATH, 'utf8'));
    }
  } catch {}
  return {
    lastAssetId: null,
    lastDemographicSlug: null,
    lastActivity: null,
    usageCounts: {},
    history: [],
  };
}

function saveState(state: RotationState) {
  try {
    fs.mkdirSync(path.dirname(ROTATION_STATE_PATH), { recursive: true });
    fs.writeFileSync(ROTATION_STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
  } catch {}
}

export function getInclusiveSeniorLibrarySummary(): {
  available: boolean;
  totalAssets: number;
  demographicGroups: string[];
  activities: string[];
  lastSelected: { demographic: string | null; activity: string | null; assetId: string | null };
} {
  const assets = loadManifestAssets();
  const state = loadState();
  return {
    available: assets.length > 0,
    totalAssets: assets.length,
    demographicGroups: [...new Set(assets.map((a) => a.demographic_group))],
    activities: [...new Set(assets.map((a) => a.activity))],
    lastSelected: {
      demographic: state.lastDemographicSlug,
      activity: state.lastActivity,
      assetId: state.lastAssetId,
    },
  };
}

/**
 * Selects the next inclusive 65+ active senior photo using strict round-robin diversity:
 * 1. Matches requested aspect ratio ('4:5' for Feed, '9:16' for Reels/Shorts)
 * 2. Never repeats the same demographic_slug OR the same activity back-to-back
 * 3. Prioritizes least-used assets so all 9 communities stay balanced over time
 */
export function selectNextInclusiveSeniorAsset(options: {
  aspectRatio?: '4:5' | '9:16';
  platform?: string;
} = {}): { asset: SeniorAssetRecord; filePath: string; dataUri: string } | null {
  const all = loadManifestAssets();
  if (all.length === 0) return null;

  const targetRatio = options.aspectRatio || '4:5';
  const ratioPool = all.filter((a) => a.aspect_ratio === targetRatio);
  const pool = ratioPool.length > 0 ? ratioPool : all;
  const state = loadState();

  // Strict non-repeat filter: different demographic AND different activity from immediately prior post
  let candidates = pool.filter(
    (a) =>
      a.demographic_slug !== state.lastDemographicSlug &&
      a.activity !== state.lastActivity &&
      a.id !== state.lastAssetId
  );

  // Relax activity if pool is very small, still enforcing different demographic
  if (candidates.length === 0) {
    candidates = pool.filter((a) => a.demographic_slug !== state.lastDemographicSlug);
  }
  if (candidates.length === 0) {
    candidates = pool;
  }

  // Sort by least-used count first, then highest vision_score
  candidates.sort((a, b) => {
    const countDiff = (state.usageCounts[a.id] || 0) - (state.usageCounts[b.id] || 0);
    if (countDiff !== 0) return countDiff;
    return (b.vision_score || 0) - (a.vision_score || 0);
  });

  const chosen = candidates[0];
  const filePath = path.join(SENIORS_LIBRARY_DIR, chosen.file);
  const b64 = fs.readFileSync(filePath).toString('base64');

  state.lastAssetId = chosen.id;
  state.lastDemographicSlug = chosen.demographic_slug;
  state.lastActivity = chosen.activity;
  state.usageCounts[chosen.id] = (state.usageCounts[chosen.id] || 0) + 1;
  state.history = [
    {
      at: new Date().toISOString(),
      assetId: chosen.id,
      demographic_slug: chosen.demographic_slug,
      activity: chosen.activity,
      aspect_ratio: chosen.aspect_ratio,
      platform: options.platform,
    },
    ...(state.history || []),
  ].slice(0, 50);
  saveState(state);

  return {
    asset: chosen,
    filePath,
    dataUri: `data:image/jpeg;base64,${b64}`,
  };
}
