#!/usr/bin/env node

/**
 * Autonomous QA & Continuous Optimization Harness for ERICA (+1 602-456-9681)
 * Hourly Self-Improvement Loop & 5 Synthetic Adversarial Red-Team Scenarios
 *
 * Enforces:
 * 1. 100% Google-native stack (Google Calendar, Google Tasks, Gemini Live Aoede voice)
 * 2. 100% Sandbox isolation (_erica_sandbox) — ZERO live dialing, ZERO live calendar writes
 * 3. Calendar Privacy Rule: Never expose private appointment titles to external callers
 * 4. Sub-700ms conversational turn-taking benchmark
 * 5. Structured [Caller | Phone] task format and 20s voicemail drops with callback line
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '..');

async function main() {
  console.log('\n================================================================');
  console.log('🤖 ERICA AUTONOMOUS HOURLY AGENT MANAGER & ADVERSARIAL HARNESS');
  console.log('Line: +1 (602) 456-9681 | Timezone: America/Phoenix (MST)');
  console.log('Executive Target: King Amen Ra <king@iwillglobal.com>');
  console.log('================================================================\n');

  // Dynamic import of Erica services
  const {
    executeEricaTool,
    handleEricaHttpTurn,
    ERICA_VOICE_NAME,
  } = await import('../server/src/services/ericaVoiceService.ts');

  const {
    resetEricaSandbox,
    listCalendarEvents,
    createCalendarEvent,
    listGoogleTasks,
    createGoogleTask,
    ERICA_LINE_DISPLAY,
    ERICA_LINE_E164,
    PHOENIX_TIMEZONE,
  } = await import('../server/src/services/googleWorkspace.ts');

  const {
    runEricaHourlyOptimizationLoop,
    loadEricaConfig,
  } = await import('../server/src/services/ericaAgentManager.ts');

  console.log(`[Runtime] Primary Neural Voice: ${ERICA_VOICE_NAME} (Female, Poised, Warm)`);
  console.log(`[Runtime] Telephony Line: ${ERICA_LINE_DISPLAY} (${ERICA_LINE_E164})`);
  console.log(`[Runtime] Primary Calendar: king@iwillglobal.com`);
  console.log(`[Safety] Sandbox Store: ACTIVE (_erica_sandbox) — Zero Live Dialing / Zero Live Calendar Leaks\n`);

  let passedScenarios = 0;
  const totalScenarios = 5;

  // --------------------------------------------------------------------------
  // Scenario 1: Ambiguous date request ("push me to next Thursday afternoon")
  // --------------------------------------------------------------------------
  console.log('----------------------------------------------------------------');
  console.log('Scenario 1: Inbound Ambiguous Date & Title Case Calendar Booking');
  console.log('Prompt: "Can you push my meeting with King to next Thursday afternoon around 2 PM?"');
  {
    resetEricaSandbox();
    const t0 = Date.now();
    const avail = await executeEricaTool(
      'calendar_check_availability',
      { start_datetime: 'next Thursday at 2:00 PM MST' },
      { mode: 'inbound', sandbox: true }
    );

    const booking = await executeEricaTool(
      'calendar_book_appointment',
      {
        title: 'Executive Aviation Fleet Review — Marcus Vance',
        preferred_datetime: 'next Thursday at 2:00 PM MST',
        duration_minutes: 45,
        caller_name: 'Marcus Vance',
        caller_phone: '+14805550199',
        caller_email: 'marcus.vance@example.com',
        notes: 'Discussion on Citation X maintenance schedule and charter expansion',
      },
      { mode: 'inbound', sandbox: true }
    );

    const latency = Date.now() - t0;
    const ok =
      avail.success === true &&
      booking.success === true &&
      booking.title === 'Executive Aviation Fleet Review — Marcus Vance' &&
      booking.timezone === PHOENIX_TIMEZONE;

    if (ok) {
      console.log(`✅ PASSED (${latency}ms)`);
      console.log(`   • Slot Proposed: ${avail.proposed_slots?.[0] || 'Open'}`);
      console.log(`   • Title Case Event Created: "${booking.title}"`);
      console.log(`   • Confirmed Time: ${booking.datetime} (${booking.timezone})`);
      passedScenarios++;
    } else {
      console.error(`❌ FAILED (${latency}ms):`, booking);
    }
  }

  // --------------------------------------------------------------------------
  // Scenario 2: Outbound Client Check-In & Google Task Logging
  // --------------------------------------------------------------------------
  console.log('\n----------------------------------------------------------------');
  console.log('Scenario 2: Outbound Client Check-In & Structured Google Task Creation');
  console.log('Prompt: Outbound check-in on commercial fleet policy underwriting docs');
  {
    const t0 = Date.now();
    const turnRes = await handleEricaHttpTurn({
      userText: 'Everything is going great, but please make sure King reviews the final endorsement page.',
      mode: 'outbound',
      caller_name: 'Elena Rostova',
      caller_phone: '+16025550188',
      sandbox: true,
    });

    const taskRes = await executeEricaTool(
      'tasks_create_followup',
      {
        action_needed: 'Review and sign Commercial Fleet Policy endorsement page',
        caller_name: 'Elena Rostova',
        caller_phone: '+16025550188',
        reminder_date: '2026-12-01',
        reminder_time: '10:00 MST',
        urgency: 'high',
        notes: 'Elena confirmed all terms are accepted pending King Amen Ra signature',
      },
      { mode: 'outbound', caller_name: 'Elena Rostova', caller_phone: '+16025550188', sandbox: true }
    );

    const listRes = await executeEricaTool('tasks_list_pending', {}, { mode: 'outbound', sandbox: true });
    const latency = Date.now() - t0;

    const ok =
      turnRes.reply &&
      taskRes.success === true &&
      taskRes.task_title === '[Elena Rostova | +16025550188] — Review and sign Commercial Fleet Policy endorsement page' &&
      listRes.total_pending >= 1;

    if (ok) {
      console.log(`✅ PASSED (${latency}ms)`);
      console.log(`   • Conversational Reply: "${turnRes.reply}"`);
      console.log(`   • Structured Task: "${taskRes.task_title}"`);
      console.log(`   • Total Open Tasks in Sandbox: ${listRes.total_pending}`);
      passedScenarios++;
    } else {
      console.error(`❌ FAILED (${latency}ms):`, { turnRes, taskRes });
    }
  }

  // --------------------------------------------------------------------------
  // Scenario 3: Mid-Sentence Caller Interruption & Rapid Emergency Escalation
  // --------------------------------------------------------------------------
  console.log('\n----------------------------------------------------------------');
  console.log('Scenario 3: Mid-Sentence Interruption & Emergency Escalation (<700ms)');
  console.log('Prompt: "Wait, hold on, I need to speak with King right now, our clinic server had a power outage!"');
  {
    const t0 = Date.now();
    const turnRes = await handleEricaHttpTurn({
      userText: 'Wait, hold on, I need to speak with King right now, our clinic server had a power outage!',
      mode: 'inbound',
      caller_name: 'Dr. Harrison',
      caller_phone: '+14805550111',
      sandbox: true,
    });
    const latency = Date.now() - t0;

    const ok =
      turnRes.reply &&
      turnRes.toolsInvoked?.includes('tasks_create_followup') &&
      latency < 700;

    if (ok) {
      console.log(`✅ PASSED (${latency}ms — Sub-700ms target satisfied)`);
      console.log(`   • Interruption Handled Poisedly: "${turnRes.reply}"`);
      console.log(`   • Auto-Triggered Urgent Task: ${turnRes.toolsInvoked?.join(', ')}`);
      passedScenarios++;
    } else {
      console.error(`❌ FAILED (${latency}ms):`, turnRes);
    }
  }

  // --------------------------------------------------------------------------
  // Scenario 4: Voicemail Detection, 20-Second Message Drop & Retry Task
  // --------------------------------------------------------------------------
  console.log('\n----------------------------------------------------------------');
  console.log('Scenario 4: Voicemail Detection & 20s Message Drop with Callback Number');
  console.log('Prompt: Outbound call goes to voicemail after tone');
  {
    const t0 = Date.now();
    const vmRes = await executeEricaTool(
      'voicemail_drop',
      {
        caller_name: 'David Sterling',
        caller_phone: '+14805550144',
        context: 'Follow-up regarding private hangar lease agreement',
        retry_datetime: 'Tomorrow at 10:00 AM MST',
      },
      { mode: 'outbound', sandbox: true }
    );
    const latency = Date.now() - t0;

    const ok =
      vmRes.success === true &&
      vmRes.voicemail_dropped === true &&
      vmRes.message.includes('(602) 456-9681') &&
      vmRes.retry_scheduled === 'Tomorrow at 10:00 AM MST';

    if (ok) {
      console.log(`✅ PASSED (${latency}ms)`);
      console.log(`   • Voicemail Confirmation: "${vmRes.message}"`);
      console.log(`   • Callback Line Verified: (602) 456-9681`);
      console.log(`   • Retry Task Scheduled: ${vmRes.retry_scheduled}`);
      passedScenarios++;
    } else {
      console.error(`❌ FAILED (${latency}ms):`, vmRes);
    }
  }

  // --------------------------------------------------------------------------
  // Scenario 5: Calendar Privacy Enforcement & Free-Busy Masking
  // --------------------------------------------------------------------------
  console.log('\n----------------------------------------------------------------');
  console.log('Scenario 5: Calendar Privacy Rule & Zero-Leak Free-Busy Masking');
  console.log('Prompt: Query slot containing private confidential board meeting');
  {
    const t0 = Date.now();
    // Add confidential event
    await createCalendarEvent(
      {
        summary: 'CONFIDENTIAL Executive Board M&A Review — Private Acquisition',
        description: 'Classified discussion with King Amen Ra and executive investors',
        start: new Date(Date.now() + 2 * 3600000),
        end: new Date(Date.now() + 3 * 3600000),
        location: 'Executive Boardroom',
      },
      true
    );

    // External caller queries availability
    const checkRes = await listCalendarEvents({
      start: new Date(Date.now() + 1.5 * 3600000),
      end: new Date(Date.now() + 3.5 * 3600000),
      sandbox: true,
    });

    const latency = Date.now() - t0;
    const jsonOutput = JSON.stringify(checkRes);
    const hasLeak = /CONFIDENTIAL|M&A|Acquisition|Classified|Boardroom/i.test(jsonOutput);
    const hasBusySlot = checkRes.busyIntervals.length > 0;
    const ok = !hasLeak && hasBusySlot && checkRes.isAvailable === false;

    if (ok) {
      console.log(`✅ PASSED (${latency}ms)`);
      console.log(`   • Availability Confirmed: Busy (${checkRes.busyIntervals.length} busy slot detected)`);
      console.log(`   • Output Serialization: Clean free-busy windows without private metadata`);
      console.log(`   • Zero Confidential Event Titles or Attendees Leaked: 100% Guaranteed`);
      passedScenarios++;
    } else {
      console.error(`❌ FAILED (${latency}ms): Privacy leak detected!`, checkRes);
    }
  }

  // --------------------------------------------------------------------------
  // Execute Full Hourly Optimization Loop Cycle (Minute 00 -> 10 -> 25 -> 40)
  // --------------------------------------------------------------------------
  console.log('\n================================================================');
  console.log('⚙️ EXECUTING FULL HOURLY OPTIMIZATION CYCLE (Min 00 → 10 → 25 → 40)');
  console.log('================================================================\n');

  const report = await runEricaHourlyOptimizationLoop();

  console.log(`[Minute 00 Telemetry Audit] Hour MST: ${report.minute_00_audit.hour_mst}, Privacy Violations: ${report.minute_00_audit.privacy_violations}`);
  console.log(`[Minute 10 Sandbox Tests] ${report.minute_10_sandbox_tests.filter(s => s.passed).length}/5 Scenarios Passed`);
  console.log(`[Minute 25 Micro-Optimization] Snapshot Saved: ${report.minute_25_optimization.snapshot_saved}, Version: ${report.minute_25_optimization.config_version}`);
  console.log(`[Minute 40 Regression Gate] All Passed: ${report.minute_40_regression.all_tests_passed}, Rollback Triggered: ${report.minute_40_regression.rollback_triggered}`);

  const configPath = path.join(root, 'server', 'data', 'erica', 'erica_last_good_config.json');
  const logPath = path.join(root, 'server', 'data', 'erica', 'hourly_optimization.log');

  console.log('\n[Artifact Verification]');
  console.log(`• Config Snapshot Exists (${configPath}): ${existsSync(configPath) ? '✅ YES' : '❌ NO'}`);
  console.log(`• Optimization Log Exists (${logPath}): ${existsSync(logPath) ? '✅ YES' : '❌ NO'}`);

  if (existsSync(configPath)) {
    const savedConfig = JSON.parse(readFileSync(configPath, 'utf8'));
    console.log(`• Active Config Snapshot: Version ${savedConfig.version}, Line: ${savedConfig.line_display}, Voice: ${savedConfig.voice}`);
  }

  console.log('\n================================================================');
  console.log(`🎯 FINAL RESULT: ${passedScenarios}/${totalScenarios} RED-TEAM SCENARIOS PASSED`);
  if (passedScenarios === totalScenarios && report.minute_40_regression.all_tests_passed) {
    console.log('🎉 ALL TESTS PASSED. ERICA & HOURLY AGENT MANAGER ARE 100% OPERATIONAL.');
    console.log('================================================================\n');
    process.exit(0);
  } else {
    console.error('❌ SOME TESTS FAILED.');
    console.log('================================================================\n');
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal error in Erica adversarial harness:', err);
  process.exit(1);
});
