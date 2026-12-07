#!/usr/bin/env node
/**
 * IWG ETERNAL AGENT TOKEN FACTORY CLI (scripts/vault/token-mint.mjs)
 * Usage:
 *   npm run token:mint -- --agent=my-new-agent --all-providers
 *   npm run token:mint -- --agent=swarm-worker --count=10 --all-providers
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function readEnvVal(key) {
  for (const p of [path.join(REPO_ROOT, '.env'), path.join(REPO_ROOT, 'server', '.env')]) {
    if (!fs.existsSync(p)) continue;
    const m = fs.readFileSync(p, 'utf8').match(new RegExp(`^${key}=["']?([^"'\\r\\n]+)["']?$`, 'm'));
    if (m) return m[1].trim();
  }
  return process.env[key] || '';
}

const args = process.argv.slice(2);
const getArg = (name, fallback = '') => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=').trim() : fallback;
};

const agent = getArg('agent', `iwg-agent-${Date.now().toString(36)}`);
const count = Math.max(1, Number(getArg('count', '1')));
const baseUrl = getArg('url', 'http://127.0.0.1:4000');
const hmacSecret = readEnvVal('VAULT_INTERNAL_HMAC_SECRET');

if (!hmacSecret) {
  console.error('ERROR: VAULT_INTERNAL_HMAC_SECRET not found in .env. Start sarah-server once to initialize it.');
  process.exit(1);
}

const minted = [];
for (let i = 0; i < count; i++) {
  const agentName = count === 1 ? agent : `${agent}-${String(i + 1).padStart(2, '0')}`;
  const sig = crypto.createHmac('sha256', hmacSecret).update(agentName).digest('hex');
  const res = await fetch(`${baseUrl}/api/v1/vault/factory/register-agent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-iwg-internal-hmac': sig,
    },
    body: JSON.stringify({ agent_name: agentName, rotateIfExists: true }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`Failed to mint ${agentName}:`, data);
    process.exit(1);
  }
  minted.push(data);
}

console.log(JSON.stringify({ ok: true, count: minted.length, tokens: minted }, null, 2));
