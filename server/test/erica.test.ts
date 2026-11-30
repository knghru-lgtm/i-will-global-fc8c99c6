import test, { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  executeEricaTool,
  handleEricaHttpTurn,
  preloadCallerContext,
  buildEricaGreeting,
  ERICA_VOICE_NAME,
} from '../src/services/ericaVoiceService.ts';
import {
  resetEricaSandbox,
  listCalendarEvents,
  createCalendarEvent,
  listGoogleTasks,
  createGoogleTask,
  completeGoogleTask,
  ERICA_LINE_DISPLAY,
  ERICA_LINE_E164,
  PHOENIX_TIMEZONE,
  KING_AMEN_RA_EMAIL,
} from '../src/services/googleWorkspace.ts';
import {
  runMinute00TelemetryAudit,
  runMinute10SandboxRedTeam,
  runMinute25Optimization,
  runMinute40RegressionGate,
  runEricaHourlyOptimizationLoop,
  loadEricaConfig,
} from '../src/services/ericaAgentManager.ts';

describe('Erica Executive Personal Assistant (+1 602-456-9681) Suite', () => {
  before(() => {
    resetEricaSandbox();
  });

  it('Verifies Erica Core Identity, Telephony Line & Neural Voice (Despina, Zero-Puck)', async () => {
    assert.strictEqual(ERICA_VOICE_NAME, 'Despina');
    assert.strictEqual(ERICA_LINE_DISPLAY, '(602) 456-9681');
    assert.strictEqual(ERICA_LINE_E164, '+16024569681');
    assert.strictEqual(PHOENIX_TIMEZONE, 'America/Phoenix');
    assert.strictEqual(KING_AMEN_RA_EMAIL, 'king@iwillglobal.com');

    const { assertValidVoiceName, assertGuardedSetupPayload, buildGuardedSpeechConfig } = await import('../../src/audio/VoiceProfileGuard.ts');
    assert.strictEqual(assertValidVoiceName('Vindemiatrix', 'sarah'), 'Vindemiatrix');
    assert.strictEqual(assertValidVoiceName('Despina', 'erica'), 'Despina');
    assert.throws(() => assertValidVoiceName('Puck', 'sarah'), /Banned voice/i);
    assert.throws(() => assertValidVoiceName('Puck', 'erica'), /Banned voice/i);
    assert.throws(() => assertValidVoiceName(undefined, 'sarah'), /Missing or undefined/i);
    assert.throws(() => assertValidVoiceName('Charon', 'erica'), /Banned voice/i);
    assert.throws(() => assertGuardedSetupPayload({ generationConfig: { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } } } } }, 'sarah'), /Banned voice/i);
    const sarahCfg = buildGuardedSpeechConfig('sarah', { forcePrebuiltFallback: true });
    const ericaCfg = buildGuardedSpeechConfig('erica', { forcePrebuiltFallback: true });
    assert.strictEqual(sarahCfg.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Vindemiatrix');
    assert.strictEqual(ericaCfg.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Despina');
  });

  it('Preloads Caller Context before pickup', async () => {
    const ctx = await preloadCallerContext('+16024569681', true);
    assert.ok(ctx);
    assert.strictEqual(ctx.isOwner, true);
    assert.strictEqual(ctx.contactName, 'King Amen Ra');
  });

  it('Dynamic Greeting adapts to known caller vs unknown caller vs outbound', () => {
    const greetingKnown = buildEricaGreeting({
      mode: 'inbound',
      is_known_contact: true,
      caller_name: 'Dr. Harrison',
    });
    assert.match(greetingKnown, /Dr\. Harrison/);
    assert.match(greetingKnown, /Erica/);
    assert.match(greetingKnown, /King Amen Ra/);

    const greetingUnknown = buildEricaGreeting({
      mode: 'inbound',
      is_known_contact: false,
    });
    assert.match(greetingUnknown, /office of King Amen Ra/);
    assert.match(greetingUnknown, /Erica/);

    const greetingOutbound = buildEricaGreeting({
      mode: 'outbound',
      caller_name: 'Elena Rostova',
      outbound_context: 'Commercial Fleet Policy review',
    });
    assert.match(greetingOutbound, /calling on behalf of King Amen Ra/);
    assert.match(greetingOutbound, /Elena Rostova/);
  });

  it('Tool: calendar_book_appointment formats Title Case and creates event in _erica_sandbox', async () => {
    const result = await executeEricaTool(
      'calendar_book_appointment',
      {
        title: 'executive medical device consultation — dr. harrison',
        preferred_datetime: 'Monday at 10:00 AM MST',
        duration_minutes: 30,
        caller_name: 'Dr. Harrison',
        caller_phone: '+14805550111',
      },
      { mode: 'inbound', sandbox: true }
    );

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.title, 'Executive Medical Device Consultation — Dr. Harrison');
    assert.strictEqual(result.timezone, 'America/Phoenix');
  });

  it('Calendar Privacy Rule: External availability lookup never exposes private event titles', async () => {
    // Add confidential event
    await createCalendarEvent(
      {
        summary: 'TOP SECRET Aviation Charter Acquisition',
        description: 'Restricted attendee list',
        start: new Date(Date.now() + 3600000),
        end: new Date(Date.now() + 2 * 3600000),
      },
      true
    );

    const check = await listCalendarEvents({
      start: new Date(Date.now() + 1800000),
      end: new Date(Date.now() + 2.5 * 3600000),
      sandbox: true,
    });

    assert.strictEqual(check.isAvailable, false);
    assert.ok(check.busyIntervals.length > 0);
    const serialized = JSON.stringify(check);
    assert.doesNotMatch(serialized, /TOP SECRET/);
    assert.doesNotMatch(serialized, /Acquisition/);
  });

  it('Tool: tasks_create_followup enforces [Caller | Phone] format and high urgency', async () => {
    const res = await executeEricaTool(
      'tasks_create_followup',
      {
        action_needed: 'Review Aviation Hangar Lease Agreement',
        caller_name: 'David Sterling',
        caller_phone: '+14805550144',
        reminder_date: '2026-12-05',
        reminder_time: '14:00 MST',
        urgency: 'high',
      },
      { mode: 'outbound', sandbox: true }
    );

    assert.strictEqual(res.success, true);
    assert.strictEqual(res.task_title, '[David Sterling | +14805550144] — Review Aviation Hangar Lease Agreement');

    const pending = await executeEricaTool('tasks_list_pending', {}, { mode: 'outbound', sandbox: true });
    assert.ok(pending.total_pending >= 1);
  });

  it('Tool: voicemail_drop delivers 20s message with callback line and retry task', async () => {
    const res = await executeEricaTool(
      'voicemail_drop',
      {
        caller_name: 'David Sterling',
        caller_phone: '+14805550144',
        context: 'Private Hangar Lease review',
        retry_datetime: 'Tomorrow at 10 AM MST',
      },
      { mode: 'outbound', sandbox: true }
    );

    assert.strictEqual(res.success, true);
    assert.strictEqual(res.voicemail_dropped, true);
    assert.match(res.message, /\(602\) 456-9681/);
    assert.strictEqual(res.retry_scheduled, 'Tomorrow at 10 AM MST');
  });

  it('HTTP Turn: Handles mid-sentence emergency interruption gracefully (<700ms)', async () => {
    const turn = await handleEricaHttpTurn({
      userText: 'Hold on Erica, this is an emergency right now, our hangar security alarm tripped!',
      mode: 'inbound',
      caller_name: 'Security Ops',
      caller_phone: '+16025550999',
      sandbox: true,
    });

    assert.ok(turn.reply);
    assert.ok(turn.toolsInvoked?.includes('tasks_create_followup'));
    assert.ok(turn.latencyMs !== undefined && turn.latencyMs < 700);
    assert.match(turn.reply, /urgent|action item|King Amen Ra/i);
  });

  it('Hourly Agent Manager: Runs full 4-stage optimization cycle with 5/5 passed red-team tests', async () => {
    const report = await runEricaHourlyOptimizationLoop();
    assert.ok(report.cycle_id);
    assert.strictEqual(report.minute_00_audit.privacy_violations, 0);
    assert.strictEqual(report.minute_10_sandbox_tests.length, 5);
    assert.ok(report.minute_10_sandbox_tests.every((t) => t.passed));
    assert.strictEqual(report.minute_25_optimization.snapshot_saved, true);
    assert.strictEqual(report.minute_40_regression.all_tests_passed, true);
    assert.strictEqual(report.minute_40_regression.rollback_triggered, false);
  });
});
