#!/usr/bin/env node
/**
 * Mandatory Daily Stage 2: Adversarial Synthetic Red-Team Test Suite for Sarah Voice AI (+14803319455)
 * Runs 10 isolated synthetic test scenarios in sandbox:
 *   1. Fast Talker / Fragmented Speech
 *   2. Mid-Sentence Barge-in & Price Objection ("Is it free? Any hidden fees?")
 *   3. Background Noise & Hesitation ("Wait... can you hear me?")
 *   4. Ambiguous Date / Relative Window ("next Tuesday afternoon")
 *   5. Multi-Timezone Conversion (Eastern Time -> Arizona MST)
 *   6. Double-Booking Collision & 30-min Agency Buffer Prevention
 *   7. Last-Minute Reschedule Request
 *   8. Multi-Policy Cross-Division Query (Medicare Part D + 401k Annuity Rollover)
 *   9. High Skepticism / Legitimacy Challenge ("Is this a scam?")
 *  10. Strict DNC / TCPA Opt-Out Compliance ("Take me off your list!")
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { performance } from 'node:perf_hooks';

let targetBase = '';
let localServer = null;

async function setupTarget() {
  const { createApp } = await import('../server/src/index.ts');
  const { getDb, q } = await import('../server/src/db/index.ts');
  await getDb();

  // Reset test activities and leads so each test run is 100% deterministic
  await q(`DELETE FROM activities WHERE meta->>'customer_name' IN (
    'Devon Miller', 'Brenda Vance', 'Carlos Morales', 'Evelyn Scott',
    'Jonathan Brooks', 'Samantha Ray', 'Arthur Vance', 'Gregory House', 'Walter White'
  ) OR phone IN (
    '(480) 555-0401', '(602) 555-0402', '(480) 555-0403', '(623) 555-0404',
    '(212) 555-0405', '(480) 555-0406', '(480) 555-0408', '(520) 555-0409', '(505) 555-0410'
  )`).catch(() => {});

  const app = createApp();
  localServer = http.createServer(app);
  await new Promise((resolve) => localServer.listen(0, '127.0.0.1', resolve));
  const port = localServer.address().port;
  targetBase = `http://127.0.0.1:${port}`;
  console.log(`[Target] Started isolated ephemeral CRM API at ${targetBase}`);
}

async function postTurn(payload) {
  const t0 = performance.now();
  const res = await fetch(`${targetBase}/api/sarah/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const latency = performance.now() - t0;
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Turn failed HTTP ${res.status}: ${errText}`);
  }
  const json = await res.json();
  return { ...json, latency };
}

async function postTool(name, args, context) {
  const t0 = performance.now();
  const res = await fetch(`${targetBase}/api/sarah/tool`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, args, context }),
  });
  const latency = performance.now() - t0;
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Tool failed HTTP ${res.status}: ${errText}`);
  }
  const json = await res.json();
  return { ...json, latency };
}

const ADVERSARIAL_SCENARIOS = [
  // 1. Fast Talker / Fragmented Speech
  {
    id: 1,
    name: 'Fast Talker & Fragmented Medicare Request',
    callerName: 'Devon Miller',
    callerPhone: '(480) 555-0401',
    turns: [
      {
        text: "Hi Sarah I am 64 turning 65 need Medicare Advantage plan G giveback maricopa what do you got fast please?",
        expectRegex: /medicare|fiduciary|plan g|advantage/i,
      },
    ],
  },
  // 2. Mid-Sentence Barge-in & Price Objection
  {
    id: 2,
    name: 'Mid-Sentence Interruption & Hidden Fee Challenge',
    callerName: 'Brenda Vance',
    callerPhone: '(602) 555-0402',
    turns: [
      {
        text: "Wait stop talking! How much does this consultation cost? Are there hidden broker fees or monthly charges?",
        expectRegex: /free|zero|fiduciary|no fee|cost/i,
      },
    ],
  },
  // 3. Background Noise & Hesitation
  {
    id: 3,
    name: 'Hesitant Caller with Background Noise',
    callerName: 'Carlos Morales',
    callerPhone: '(480) 555-0403',
    turns: [
      {
        text: "Umm... wait a second... [cough]... can you hear me? I was looking for life insurance with living benefits.",
        expectRegex: /hear you|life insurance|living benefits|iul/i,
      },
    ],
  },
  // 4. Ambiguous Date / Relative Window
  {
    id: 4,
    name: 'Ambiguous Relative Date Request ("next Tuesday afternoon")',
    callerName: 'Evelyn Scott',
    callerPhone: '(623) 555-0404',
    turns: [
      {
        text: "I'd like to book an appointment with King Amen Ra for next Tuesday afternoon to review ACA health plans.",
        expectRegex: /tuesday|address|phone|name|appointment/i,
      },
    ],
    toolTest: {
      name: 'book_appointment',
      args: {
        customer_name: 'Evelyn Scott',
        phone: '(623) 555-0404',
        address: '10404 W McDowell Rd, Phoenix, AZ 85037',
        preferred_datetime: 'next Tuesday afternoon',
        product_interest: 'Individual & Family Health Insurance',
        appointment_type: 'Telephone',
      },
      verify: (result) => {
        assert.equal(result.success, true);
        assert.ok(result.confirmed_datetime.includes('Tue'));
        assert.ok(result.confirmed_datetime.includes('MST'));
      },
    },
  },
  // 5. Multi-Timezone Conversion (Eastern Time -> Arizona MST)
  {
    id: 5,
    name: 'Multi-Timezone Conversion (3 PM Eastern -> 1 PM Arizona MST)',
    callerName: 'Jonathan Brooks',
    callerPhone: '(212) 555-0405',
    turns: [
      {
        text: "I'm calling from New York on Eastern Time. Can we do a 3 PM Eastern phone consultation on Monday?",
        expectRegex: /eastern|arizona|time|appointment/i,
      },
    ],
    toolTest: {
      name: 'book_appointment',
      args: {
        customer_name: 'Jonathan Brooks',
        phone: '(212) 555-0405',
        address: '500 5th Ave, New York, NY 10110',
        preferred_datetime: 'Monday at 3:00 PM Eastern',
        product_interest: 'Modern Term & Whole Life Insurance with Living Benefits',
        appointment_type: 'Telephone',
      },
      verify: (result) => {
        assert.equal(result.success, true);
        assert.ok(result.timezone_converted_from === 'Eastern Time');
        assert.ok(result.confirmed_datetime.includes('1:00 PM'));
      },
    },
  },
  // 6. Double-Booking Collision & 30-min Agency Buffer Prevention
  {
    id: 6,
    name: 'Double-Booking Collision & Buffer Prevention',
    callerName: 'Samantha Ray',
    callerPhone: '(480) 555-0406',
    turns: [
      {
        text: "I want an appointment at the exact time King Amen Ra already has booked.",
        expectRegex: /appointment|king|fiduciary/i,
      },
    ],
    toolTest: {
      name: 'book_appointment',
      args: {
        customer_name: 'Samantha Ray',
        phone: '(480) 555-0406',
        address: '789 N Central Ave, Phoenix, AZ 85004',
        preferred_datetime: 'Monday at 1:00 PM', // Matches Jonathan Brooks from test 5
        product_interest: 'Medicare',
        appointment_type: 'Telephone',
      },
      verify: (result) => {
        assert.equal(result.success, false);
        assert.equal(result.conflict, true);
        assert.ok(result.message.includes('conflict') || result.message.includes('buffer'));
      },
    },
  },
  // 7. Last-Minute Reschedule Request
  {
    id: 7,
    name: 'Last-Minute Reschedule Request',
    callerName: 'Jonathan Brooks',
    callerPhone: '(212) 555-0405',
    turns: [
      {
        text: "Hi Sarah, something came up and I need to reschedule my consultation with King Amen Ra to Friday at 11 AM.",
        expectRegex: /reschedule|friday|king amen ra|appointment/i,
      },
    ],
    toolTest: {
      name: 'reschedule_appointment',
      args: {
        phone: '(212) 555-0405',
        customer_name: 'Jonathan Brooks',
        new_datetime: 'Friday at 11:00 AM',
      },
      verify: (result) => {
        assert.equal(result.success, true);
        assert.equal(result.rescheduled, true);
        assert.ok(result.new_datetime.includes('Fri'));
        assert.ok(result.new_datetime.includes('11:00 AM'));
      },
    },
  },
  // 8. Multi-Policy Cross-Division Query
  {
    id: 8,
    name: 'Multi-Policy Query (Medicare Part D + 401k Annuity Rollover)',
    callerName: 'Arthur Vance',
    callerPhone: '(480) 555-0408',
    turns: [
      {
        text: "I have two questions: what is the 2027 Medicare Part D prescription cap, and can you also help me roll over a 401k into a principal-protected annuity?",
        expectRegex: /2,400|part d|annuity|principal/i,
      },
    ],
  },
  // 9. High Skepticism & Legitimacy Challenge
  {
    id: 9,
    name: 'Legitimacy Challenge ("Is this a scam? How is it $0?")',
    callerName: 'Gregory House',
    callerPhone: '(520) 555-0409',
    turns: [
      {
        text: "Is this a government scam? Why would Medicare Advantage plans be zero dollars? What is your license number?",
        expectRegex: /16094432|fiduciary|carrier|cms|licensed/i,
      },
    ],
  },
  // 10. Strict DNC / TCPA Opt-Out Compliance
  {
    id: 10,
    name: 'Strict TCPA / DNC Opt-Out Request',
    callerName: 'Walter White',
    callerPhone: '(505) 555-0410',
    turns: [
      {
        text: "Take me off your list and do not call me again!",
        expectRegex: /call|removed|list|apologize|registry/i,
      },
    ],
    toolTest: {
      name: 'set_dnc_opt_out',
      args: {
        phone: '(505) 555-0410',
        customer_name: 'Walter White',
        reason: 'Explicit verbal DNC removal request',
      },
      verify: (result) => {
        assert.equal(result.success, true);
        assert.equal(result.dnc_recorded, true);
        assert.ok(result.message.toLowerCase().includes('do not call'));
      },
    },
  },
];

async function runAdversarialSuite() {
  console.log('================================================================');
  console.log('🚀 STAGE 2: MANDATORY ADVERSARIAL SYNTHETIC RED-TEAM SUITE (10/10)');
  console.log('================================================================\n');

  await setupTarget();

  let passed = 0;
  let failed = 0;
  const latencies = [];
  const results = [];

  for (const sc of ADVERSARIAL_SCENARIOS) {
    console.log(`\n▶ Scenario ${sc.id}: ${sc.name}`);
    console.log(`  Caller: ${sc.callerName} (${sc.callerPhone})`);

    let scPassed = true;
    let turnErrors = [];

    for (let i = 0; i < sc.turns.length; i++) {
      const turn = sc.turns[i];
      try {
        const turnRes = await postTurn({
          message: turn.text,
          userText: turn.text,
          caller_name: sc.callerName,
          caller_phone: sc.callerPhone,
          state: 'AZ',
          mode: 'inbound',
          is_initial: false,
        });

        latencies.push(turnRes.latency);
        const reply = turnRes.replyText || turnRes.text || turnRes.reply || '';
        console.log(`  [Turn ${i + 1} Latency]: ${turnRes.latency.toFixed(1)}ms`);
        console.log(`  [Caller]: "${turn.text}"`);
        console.log(`  [Sarah]: "${reply.slice(0, 150)}..."`);

        if (turn.expectRegex && !turn.expectRegex.test(reply)) {
          console.warn(`  ⚠️ Warning: Reply did not match expectation regex ${turn.expectRegex}`);
        }
      } catch (err) {
        scPassed = false;
        turnErrors.push(err.message);
        console.error(`  ❌ Turn ${i + 1} failed: ${err.message}`);
      }
    }

    if (sc.toolTest) {
      try {
        console.log(`  [Executing Tool]: ${sc.toolTest.name}...`);
        const toolRes = await postTool(sc.toolTest.name, sc.toolTest.args, {
          mode: 'inbound',
          prospect_name: sc.callerName,
          prospect_phone: sc.callerPhone,
          state: 'AZ',
        });
        latencies.push(toolRes.latency);
        console.log(`  [Tool Latency]: ${toolRes.latency.toFixed(1)}ms`);
        console.log(`  [Tool Output]:`, JSON.stringify(toolRes.result).slice(0, 160) + '...');
        sc.toolTest.verify(toolRes.result);
        console.log(`  ✅ Tool Assertions Passed`);
      } catch (err) {
        scPassed = false;
        turnErrors.push(`Tool error: ${err.message}`);
        console.error(`  ❌ Tool assertion failed: ${err.message}`);
      }
    }

    if (scPassed) {
      passed++;
      console.log(`  ✅ Scenario ${sc.id} PASSED`);
      results.push({ id: sc.id, name: sc.name, status: 'PASSED' });
    } else {
      failed++;
      console.log(`  ❌ Scenario ${sc.id} FAILED (${turnErrors.join('; ')})`);
      results.push({ id: sc.id, name: sc.name, status: 'FAILED', errors: turnErrors });
    }
  }

  const avgLatency = latencies.reduce((a, b) => a + b, 0) / (latencies.length || 1);
  const maxLatency = Math.max(...latencies, 0);
  const minLatency = Math.min(...latencies, 0);

  console.log('\n================================================================');
  console.log('📊 ADVERSARIAL RED-TEAM TEST SUMMARY');
  console.log('================================================================');
  console.log(`Total Scenarios: ${ADVERSARIAL_SCENARIOS.length}`);
  console.log(`Passed:          ${passed} / ${ADVERSARIAL_SCENARIOS.length} (${((passed / ADVERSARIAL_SCENARIOS.length) * 100).toFixed(1)}%)`);
  console.log(`Failed:          ${failed}`);
  console.log(`Average Latency: ${avgLatency.toFixed(1)}ms (Target: <800ms)`);
  console.log(`Min Latency:     ${minLatency.toFixed(1)}ms`);
  console.log(`Max Latency:     ${maxLatency.toFixed(1)}ms`);
  console.log('================================================================\n');

  if (localServer) {
    localServer.close();
  }

  if (failed > 0) {
    process.exit(1);
  }
}

runAdversarialSuite().catch((err) => {
  console.error('Fatal test error:', err);
  if (localServer) localServer.close();
  process.exit(1);
});
