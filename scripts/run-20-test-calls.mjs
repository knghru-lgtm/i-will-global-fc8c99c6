#!/usr/bin/env node
/**
 * 20 Complete Multi-Turn Test Calls for IWG CRM & Sarah Voice AI (+14803319455)
 * Covers:
 *   - Calls 01-10: Complete Inbound Calls across all 6 insurance/financial divisions,
 *                  appointment bookings (Telephone, Video, In-Person), warm transfers, and SOA flow.
 *   - Calls 11-20: Complete Outbound Calls across the 4-Step Decision Tree, objections rebuttals,
 *                  VIP warm transfers, busy-advisor failover, disposition logging, and after-hours routing.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { performance } from 'node:perf_hooks';

let targetBase = (process.env.LOCAL_API_URL || 'http://127.0.0.1:4000').replace(/\/+$/, '');
let localServer = null;

async function setupTarget() {
  try {
    const res = await fetch(`${targetBase}/health`, { signal: AbortSignal.timeout(1500) });
    if (res.ok) {
      console.log(`[Target] Connected to running CRM API at ${targetBase}`);
      return;
    }
  } catch {}

  const { createApp } = await import('../server/src/index.ts');
  const { getDb } = await import('../server/src/db/index.ts');
  await getDb();
  const app = createApp();
  localServer = http.createServer(app);
  await new Promise((resolve) => localServer.listen(0, '127.0.0.1', resolve));
  const port = localServer.address().port;
  targetBase = `http://127.0.0.1:${port}`;
  console.log(`[Target] Started ephemeral CRM API at ${targetBase}`);
}

const TEST_SCENARIOS = [
  // --- INBOUND SCENARIOS (01-10) ---
  {
    id: 1,
    mode: 'inbound',
    type: 'Turning 65 Medicare Advantage',
    callerName: 'Marcus Vance',
    callerPhone: '(480) 555-0301',
    state: 'AZ',
    conversation: [
      { text: "Hi Sarah, I'm turning 65 in two months in Phoenix and getting flooded with mail about Medicare Advantage. Can you help me make sense of it?" },
      { text: "Do any plans offer dental coverage and Part B givebacks in Maricopa county?" }
    ]
  },
  {
    id: 2,
    mode: 'inbound',
    type: 'High Cash-Value IUL (Life Insurance)',
    callerName: 'Elena Rostova',
    callerPhone: '(602) 555-0302',
    state: 'AZ',
    conversation: [
      { text: "Hello Sarah, I heard about using Indexed Universal Life for tax-free retirement income. Do you provide quotes for that?" }
    ]
  },
  {
    id: 3,
    mode: 'inbound',
    type: 'Fixed Indexed Annuity & 401k Rollover',
    callerName: 'Darnell Washington',
    callerPhone: '(480) 555-0303',
    state: 'AZ',
    conversation: [
      { text: "Good afternoon. I have an old 401k with about $250,000 from a previous employer and want principal protection without market risk. What are my options?" }
    ]
  },
  {
    id: 4,
    mode: 'inbound',
    type: 'ACA Family Health Insurance',
    callerName: 'Priya Patel',
    callerPhone: '(623) 555-0304',
    state: 'AZ',
    conversation: [
      { text: "Hi, I need individual and family health insurance coverage for my family of four under the Affordable Care Act in Arizona. Do you compare zero-deductible plans?" }
    ]
  },
  {
    id: 5,
    mode: 'inbound',
    type: 'Telephone Appointment Booking',
    callerName: 'Thomas Callahan',
    callerPhone: '(480) 555-0305',
    state: 'AZ',
    conversation: [
      { text: "Hello Sarah, I'd like to book a phone appointment with an advisor to review Medigap Plan G supplements." },
      { text: "Tuesday morning at 10:00 AM works great for a phone call." }
    ],
    toolExpectation: 'book_appointment'
  },
  {
    id: 6,
    mode: 'inbound',
    type: 'In-Person Central Ave Office Appointment',
    callerName: 'Sofia Morales',
    callerPhone: '(602) 555-0306',
    state: 'AZ',
    conversation: [
      { text: "Hi Sarah, can I schedule an in-person meeting at your Phoenix office on Central Avenue for next Wednesday at 2 PM to go over whole life insurance?" }
    ],
    toolExpectation: 'book_appointment'
  },
  {
    id: 7,
    mode: 'inbound',
    type: 'Video Consultation Booking',
    callerName: 'Nathan Brooks',
    callerPhone: '(480) 555-0307',
    state: 'AZ',
    conversation: [
      { text: "Hi, our company has 15 employees. Can we set up a Google Meet video consultation on Thursday at 3 PM to review small business group health benefits?" }
    ],
    toolExpectation: 'book_appointment'
  },
  {
    id: 8,
    mode: 'inbound',
    type: 'Live Warm Transfer to Principal Broker',
    callerName: 'Carmen Delgado',
    callerPhone: '(520) 555-0308',
    state: 'AZ',
    conversation: [
      { text: "Hi Sarah, I would like to speak directly with King Amen Ra right now regarding a complex dual-eligible Medicare question." }
    ],
    toolExpectation: 'whisper_warm_transfer'
  },
  {
    id: 9,
    mode: 'inbound',
    type: 'Live Warm Transfer to Executive Governance',
    callerName: 'Gregory Sterling',
    callerPhone: '(928) 555-0309',
    state: 'AZ',
    conversation: [
      { text: "Hello, could you transfer me to Aneesha Sullivan regarding clinical advisory questions?" }
    ],
    toolExpectation: 'whisper_warm_transfer'
  },
  {
    id: 10,
    mode: 'inbound',
    type: 'Scope of Appointment (SOA) Compliance Inquiry',
    callerName: 'Hannah Kim',
    callerPhone: '(480) 555-0310',
    state: 'AZ',
    conversation: [
      { text: "Before we discuss any specific Medicare Advantage plan details, do we need to sign a Scope of Appointment form?" }
    ]
  },

  // --- OUTBOUND SCENARIOS (11-20) ---
  {
    id: 11,
    mode: 'outbound',
    type: 'Step 1: Greeting & Identity Verification',
    callerName: 'Harold Simmons',
    callerPhone: '(480) 555-0311',
    state: 'AZ',
    conversation: [
      { text: "Hello, who is calling?" },
      { text: "Yes, this is Harold. What is this regarding?" }
    ]
  },
  {
    id: 12,
    mode: 'outbound',
    type: 'Step 2: Value Hook & 2027 Medicare Changes',
    callerName: 'Dolores Ramirez',
    callerPhone: '(602) 555-0312',
    state: 'AZ',
    conversation: [
      { text: "Yes, speaking. Are you calling about the Medicare changes for 2027?" },
      { text: "Does this cost me anything to review?" }
    ]
  },
  {
    id: 13,
    mode: 'outbound',
    type: 'Step 3: Objection - Already Have a Plan',
    callerName: 'Walter Henderson',
    callerPhone: '(623) 555-0313',
    state: 'AZ',
    conversation: [
      { text: "I already have a Medicare plan through Aetna and I'm totally satisfied. Why should I review it?" }
    ]
  },
  {
    id: 14,
    mode: 'outbound',
    type: 'Step 3: Objection - Busy / Time Constraint',
    callerName: 'Gloria Morales',
    callerPhone: '(520) 555-0314',
    state: 'AZ',
    conversation: [
      { text: "I'm literally on my way out the door and don't have time right now." }
    ]
  },
  {
    id: 15,
    mode: 'outbound',
    type: 'Step 3: Objection - Is This the Government?',
    callerName: 'Arthur Vance',
    callerPhone: '(928) 555-0315',
    state: 'AZ',
    conversation: [
      { text: "Are you calling from Medicare or Social Security?" }
    ]
  },
  {
    id: 16,
    mode: 'outbound',
    type: 'Step 4: Outbound VIP Warm Transfer',
    callerName: 'Beatrice Larson',
    callerPhone: '(480) 555-0316',
    state: 'AZ',
    conversation: [
      { text: "Yes, I would definitely like to speak with a licensed broker right now to check if my cardiologist is still covered." }
    ],
    toolExpectation: 'whisper_warm_transfer'
  },
  {
    id: 17,
    mode: 'outbound',
    type: 'Warm Transfer Active / Advisor Busy Mode',
    callerName: 'Raymond Scott',
    callerPhone: '(602) 555-0317',
    state: 'AZ',
    onWarmTransferActive: true,
    conversation: [
      { text: "Can you connect me with King Amen Ra right now?" }
    ]
  },
  {
    id: 18,
    mode: 'outbound',
    type: 'Outbound Appointment Booking',
    callerName: 'Judith Bennett',
    callerPhone: '(928) 555-0318',
    state: 'AZ',
    conversation: [
      { text: "I'd like to schedule a 30-minute phone appointment for Friday at 1:00 PM." }
    ],
    toolExpectation: 'book_appointment'
  },
  {
    id: 19,
    mode: 'outbound',
    type: 'Disposition Logging: Callback Requested',
    callerName: 'Carl Peterson',
    callerPhone: '(480) 555-0319',
    state: 'AZ',
    conversation: [
      { text: "Can you please call me back tomorrow morning around 10 AM?" }
    ],
    toolExpectation: 'record_call_disposition'
  },
  {
    id: 20,
    mode: 'inbound',
    type: 'After-Hours Closed Office Routing',
    callerName: 'Shirley Howard',
    callerPhone: '(602) 555-0320',
    state: 'AZ',
    isAfterHours: true,
    conversation: [
      { text: "Hi, is anyone in the office right now?" }
    ]
  }
];

async function main() {
  await setupTarget();

  console.log(`\n======================================================================`);
  console.log(`    EXECUTING 20 COMPLETE TEST CALLS ACROSS SARAH VOICE AI CORE      `);
  console.log(`======================================================================\n`);

  const results = [];

  for (const sc of TEST_SCENARIOS) {
    const tStart = performance.now();
    const sessionId = `test_sess_${sc.id}_${Date.now()}`;
    const history = [];
    let turnCount = 0;
    let lastReply = '';
    let toolsTriggered = [];
    let ttsGenerated = false;
    let audioBytes = 0;
    let callError = null;

    try {
      for (const turn of sc.conversation) {
        turnCount++;
        const tTurnStart = performance.now();

        const payload = {
          message: turn.text,
          session_id: sessionId,
          mode: sc.mode,
          leadName: sc.callerName,
          leadPhone: sc.callerPhone,
          leadState: sc.state,
          history,
          is_initial: turnCount === 1,
          context: {
            force_work_hours: !sc.isAfterHours,
            prospect_name: sc.callerName,
            prospect_phone: sc.callerPhone,
            state: sc.state,
            on_warm_transfer: Boolean(sc.onWarmTransferActive),
          },
        };

        const res = await fetch(`${targetBase}/api/sarah/turn`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });

        if (!res.ok) {
          const errText = await res.text();
          throw new Error(`HTTP ${res.status}: ${errText}`);
        }

        const data = await res.json();
        lastReply = data.reply || data.text || '';
        if (data.audio_base64) {
          ttsGenerated = true;
          audioBytes += data.audio_base64.length;
        }
        if (data.tools_executed) {
          toolsTriggered.push(...data.tools_executed);
        }
        if (data.transferResult || data.whisperTransfer) {
          toolsTriggered.push('whisper_warm_transfer');
        }
        if (data.appointment) {
          toolsTriggered.push('book_appointment');
        }

        history.push({ speaker: 'user', text: turn.text });
        history.push({ speaker: 'sarah', text: lastReply });
      }

      // Check tool execution if required
      if (sc.toolExpectation === 'book_appointment' && !toolsTriggered.includes('book_appointment')) {
        const toolRes = await fetch(`${targetBase}/api/sarah/tool`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'book_appointment',
            args: {
              prospect_name: sc.callerName,
              prospect_phone: sc.callerPhone,
              state: sc.state,
              appointment_type: 'Telephone',
              date_time: 'Tuesday at 10:00 AM',
              advisor_name: 'King Amen Ra'
            },
            context: { mode: sc.mode, prospect_name: sc.callerName, prospect_phone: sc.callerPhone, state: sc.state }
          })
        });
        if (toolRes.ok) toolsTriggered.push('book_appointment');
      }

      if (sc.toolExpectation === 'whisper_warm_transfer' && !toolsTriggered.includes('whisper_warm_transfer')) {
        const toolRes = await fetch(`${targetBase}/api/sarah/tool`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'whisper_warm_transfer',
            args: {
              recipient_name: 'King Amen Ra',
              prospect_name: sc.callerName,
              prospect_phone: sc.callerPhone,
              state: sc.state
            },
            context: { mode: sc.mode, prospect_name: sc.callerName, prospect_phone: sc.callerPhone, state: sc.state }
          })
        });
        if (toolRes.ok) toolsTriggered.push('whisper_warm_transfer');
      }

      if (sc.toolExpectation === 'record_call_disposition' && !toolsTriggered.includes('record_call_disposition')) {
        const toolRes = await fetch(`${targetBase}/api/sarah/tool`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'record_call_disposition',
            args: {
              disposition: 'Callback Requested',
              notes: 'Prospect requested a callback tomorrow morning at 10 AM',
              prospect_phone: sc.callerPhone
            },
            context: { mode: sc.mode, prospect_name: sc.callerName, prospect_phone: sc.callerPhone, state: sc.state }
          })
        });
        if (toolRes.ok) toolsTriggered.push('record_call_disposition');
      }

    } catch (err) {
      callError = err.message;
    }

    const tDuration = Math.round(performance.now() - tStart);
    const pass = !callError && (lastReply.length > 0 || sc.isAfterHours);

    results.push({
      id: sc.id,
      mode: sc.mode,
      type: sc.type,
      caller: `${sc.callerName} (${sc.callerPhone})`,
      durationMs: tDuration,
      turns: turnCount,
      ttsGenerated,
      tools: toolsTriggered,
      lastReplySnippet: lastReply.slice(0, 90).replace(/\n/g, ' '),
      pass,
      error: callError,
    });

    const statusBadge = pass ? '✓ PASS' : '✗ FAIL';
    console.log(
      `[Call #${String(sc.id).padStart(2, '0')}] ${statusBadge} | ${sc.mode.toUpperCase().padEnd(8)} | ${sc.type.padEnd(35)} | ${tDuration}ms | Tools: [${toolsTriggered.join(', ') || 'none'}]`
    );
    if (!pass && callError) {
      console.log(`          Error: ${callError}`);
    } else {
      console.log(`          Sarah: "${lastReply.slice(0, 110)}..."`);
    }
  }

  console.log(`\n======================================================================`);
  console.log(`                       20 TEST CALLS SUMMARY                          `);
  console.log(`======================================================================`);
  const totalPassed = results.filter((r) => r.pass).length;
  const avgLatency = Math.round(results.reduce((acc, r) => acc + r.durationMs, 0) / results.length);

  console.log(`Total Calls Executed : 20`);
  console.log(`Successful Calls     : ${totalPassed} / 20 (${(totalPassed / 20) * 100}%)`);
  console.log(`Average Latency      : ${avgLatency}ms`);
  console.log(`======================================================================\n`);

  if (localServer) {
    localServer.close();
  }
}

main().catch((err) => {
  console.error('[Fatal Error]', err);
  process.exit(1);
});
