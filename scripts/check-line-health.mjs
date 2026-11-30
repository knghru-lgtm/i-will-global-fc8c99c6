#!/usr/bin/env node
/**
 * 24/7 Telephony Line & Daemon Health Checker
 * Checks DNS resolution, VM network reachability, and Google Voice daemon status.
 */
import dns from 'node:dns/promises';
import net from 'node:net';

const PUBLIC_HOST = process.env.PUBLIC_HOST_FQDN || 'voice.iwillglobal.com';
const VM_IPS = ['35.202.66.108', '35.253.150.41'];
const PORTS_TO_CHECK = [443, 22, 4000, 4099];

async function checkTcpPort(host, port, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;

    socket.setTimeout(timeoutMs);

    socket.on('connect', () => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve({ host, port, open: true });
      }
    });

    socket.on('timeout', () => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve({ host, port, open: false, error: 'TIMEOUT' });
      }
    });

    socket.on('error', (err) => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve({ host, port, open: false, error: err.message });
      }
    });

    socket.connect(port, host);
  });
}

async function runHealthCheck() {
  console.log('====================================================');
  console.log('📞 IWG 24/7 SARAH LINE & DAEMON HEALTH CHECK');
  console.log('====================================================');
  console.log(`Target FQDN: ${PUBLIC_HOST}`);
  console.log(`Target VM IPs: ${VM_IPS.join(', ')}`);
  console.log(`Google Voice Line: (480) 331-9455\n`);

  // 1. DNS Check
  try {
    const resolved = await dns.lookup(PUBLIC_HOST);
    console.log(`✅ [DNS] ${PUBLIC_HOST} -> ${resolved.address} (family: IPv${resolved.family})`);
  } catch (err) {
    console.log(`❌ [DNS] Failed to resolve ${PUBLIC_HOST}: ${err.message}`);
  }

  // 2. TCP Port Checks
  console.log('\n🔍 [Network Reachability]');
  for (const ip of VM_IPS) {
    console.log(`Host: ${ip}`);
    for (const port of PORTS_TO_CHECK) {
      const result = await checkTcpPort(ip, port);
      if (result.open) {
        console.log(`  ✅ Port ${port}: OPEN & RESPONDING`);
      } else {
        console.log(`  ❌ Port ${port}: OFFLINE / UNREACHABLE (${result.error})`);
      }
    }
  }

  // 3. HTTP /health Check
  console.log('\n🌐 [HTTP Application Probe]');
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const res = await fetch(`https://${PUBLIC_HOST}/health`, { signal: controller.signal });
    clearTimeout(timer);
    const text = await res.text();
    console.log(`  ✅ HTTPS /health Status: ${res.status} (${text.trim()})`);
  } catch (err) {
    console.log(`  ❌ HTTPS /health Probe FAILED: ${err.message}`);
  }

  console.log('\n====================================================');
  console.log('DIAGNOSIS & REMEDIATION SUMMARY:');
  console.log('If ports 22 and 443 are timed out, the Google Cloud VM');
  console.log('instance (35.253.150.41) is STOPPED in Google Cloud Console.');
  console.log('Start the VM in Google Cloud Console -> Compute Engine.');
  console.log('====================================================');
}

runHealthCheck();
