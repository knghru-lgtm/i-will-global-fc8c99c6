/**
 * I WILL GLOBAL INSURANCE & FINANCIAL SERVICES (IWG)
 * MASTER ECOSYSTEM END-TO-END VERIFICATION SUITE
 */
process.env.NODE_ENV = 'test';

import test from 'node:test';
import assert from 'node:assert/strict';
import { PulseAudioBridge } from '../../src/audio/PulseAudioBridge.ts';
import { CallController } from '../../src/telephony/CallController.ts';
import { attachCallCrmSync, handleCallAnsweredSync, handleAppointmentBookedSync, handleCallEndedSync } from '../../src/telephony/CallCrmSync.ts';
import { EricaOutboundDialer } from '../../src/telephony/EricaOutboundDialer.ts';
import { processCommentEvent } from '../src/routes/webhooksMetaSocial.ts';
import { ContentGenerator } from '../src/social/ContentGenerator.ts';
import { auditPostCompliance } from '../src/social/compliance.ts';
import { q, one } from '../src/db/index.ts';

test('PILLAR 1: PulseAudio 48kHz Upsampler, Pre-Buffer & VAD Gate', () => {
  // 1. Test 2x linear interpolation
  const in24k = Buffer.alloc(4800); // 100ms of 24kHz 16-bit mono
  for (let i = 0; i < 2400; i++) {
    in24k.writeInt16LE(Math.round(Math.sin((i / 2400) * 2 * Math.PI) * 16000), i * 2);
  }

  const out48k = PulseAudioBridge.upsample24kTo48k(in24k);
  assert.equal(out48k.length, 9600, '4800 bytes @ 24kHz must upsample to exactly 9600 bytes @ 48kHz');

  // Verify intermediate midpoint smoothing
  const s0 = out48k.readInt16LE(0);
  const s1 = out48k.readInt16LE(2);
  const s2 = out48k.readInt16LE(4);
  assert.ok(Math.abs(s1 - Math.round((s0 + s2) / 2)) <= 1, 'Interpolated sample must be linear midpoint');

  // 2. Test RMS dBFS gate
  const silence = Buffer.alloc(1920, 0);
  assert.equal(PulseAudioBridge.computeRmsDb(silence), -100, 'Pure zero buffer must yield -100 dBFS');

  const speechChunk = Buffer.alloc(1920);
  for (let i = 0; i < 960; i++) speechChunk.writeInt16LE(12000, i * 2);
  const speechDb = PulseAudioBridge.computeRmsDb(speechChunk);
  assert.ok(speechDb > -15, 'High amplitude speech chunk must register above -15 dBFS');
});

test('PILLAR 2: Anti-Hangup Lock & Strict Mon-Fri 8am-5pm MST Booking Rule', async () => {
  const fakeBridge = new PulseAudioBridge({ agentId: 'sarah' });
  const fakePage = {
    browserContext: () => ({ overridePermissions: async () => {} }),
    target: () => ({ createCDPSession: async () => ({ send: async () => {} }) }),
    exposeFunction: async () => {},
    evaluateOnNewDocument: async () => {},
    evaluate: async () => false,
    bringToFront: async () => {},
  };

  const controller = new CallController(fakePage as any, fakeBridge, () => null as any, {
    agentId: 'sarah',
    phoneNumber: '+14803319455',
    requireBusinessHoursBooking: true,
  });

  controller.state = 'ACTIVE';

  // 1. Premature hangup without confirmed booking MUST be rejected!
  const prematureAttempt = await controller.requestSafeHangup('BOOKING_COMPLETE_CLOSING');
  assert.equal(prematureAttempt, false, 'CallController MUST block autonomous hangup without confirmed appointment!');

  // 2. Reject booking outside Monday-Friday 8am-5pm MST
  assert.equal(
    CallController.isArizonaBusinessHours('2026-11-29T20:00:00.000Z'), // Sunday 1:00 PM MST
    false,
    'Sunday slot must be rejected'
  );
  assert.equal(
    CallController.isArizonaBusinessHours('2026-11-30T14:00:00.000Z'), // Monday 7:00 AM MST
    false,
    'Pre-8:00 AM MST slot must be rejected'
  );
  assert.equal(
    CallController.isArizonaBusinessHours('2026-11-30T17:00:00.000Z'), // Monday 10:00 AM MST
    true,
    'Monday 10:00 AM MST slot must be approved'
  );

  // 3. Register valid business hours booking and safely close
  controller.registerConfirmedBusinessHoursBooking({
    callerName: 'Jane Smith',
    callerPhone: '+14805559876',
    slotStartIso: '2026-11-30T17:00:00.000Z',
    calendarEventId: 'cal-event-12345',
  });

  const validClose = await controller.requestSafeHangup('BOOKING_COMPLETE_CLOSING');
  assert.equal(validClose, true, 'Hangup must be granted once valid booking is confirmed');
  assert.equal(controller.state, 'IDLE');
});

test('PILLAR 2B: Erica Outbound Task Execution & Calling Window Validator', async () => {
  const dialer = new EricaOutboundDialer();

  // 1. Parse [CALL <phone>] task
  const task = {
    id: 'task-test-99',
    title: '[CALL +14805557788] Arthur Dent - Review LTC Asset Shield',
    notes: 'Requested hybrid policy quote',
    due: '2026-11-30T10:00:00.000Z',
  };

  const parsed = dialer.parseTaskPayload(task);
  assert.ok(parsed, 'Task payload must parse cleanly');
  assert.equal(parsed?.phone, '+14805557788');
  assert.equal(parsed?.contactName, 'Arthur Dent');

  // 2. Calling window validation (8:00 AM - 8:00 PM Arizona time)
  const morningDate = new Date('2026-11-30T16:00:00.000Z'); // 9:00 AM MST
  assert.equal(dialer.isWithinCallingWindow(morningDate), true, '9:00 AM MST must be within calling window');

  const nightDate = new Date('2026-11-30T04:00:00.000Z'); // 9:00 PM MST
  assert.equal(dialer.isWithinCallingWindow(nightDate), false, '9:00 PM MST must be outside calling window');

  // 3. Sandbox execution completes task cleanly
  await dialer.executeOutboundCall(parsed!, true);
});

test('PILLAR 3: CRM Database Event Sync from CallController', async () => {
  const fakeBridge = new PulseAudioBridge({ agentId: 'sarah' });
  const fakePage = {
    browserContext: () => ({ overridePermissions: async () => {} }),
    target: () => ({ createCDPSession: async () => ({ send: async () => {} }) }),
    exposeFunction: async () => {},
    evaluateOnNewDocument: async () => {},
    evaluate: async () => false,
  };

  const controller = new CallController(fakePage as any, fakeBridge, () => null as any, {
    agentId: 'sarah',
    phoneNumber: '+14803319455',
    requireBusinessHoursBooking: true,
  });

  // Synchronous sync handler test
  const answered = await handleCallAnsweredSync('sarah', '+14805553322');
  assert.ok(answered.activityId, 'Must generate activityId');

  // Verify activity was inserted into PostgreSQL
  const activity = await one<{ id: string; type: string; phone: string }>(
    `SELECT id, type, phone FROM activities WHERE id = $1`,
    [answered.activityId]
  );
  assert.ok(activity, 'Inbound call must be saved into activities table');
  assert.equal(activity?.type, 'call');

  // Book appointment
  const apptId = await handleAppointmentBookedSync({
    callerName: 'Ecosystem Test User',
    callerPhone: '+14805553322',
    slotStartIso: '2026-11-30T17:00:00.000Z',
    calendarEventId: 'event-sync-999',
  }, answered.leadId, 'sarah');
  assert.ok(apptId, 'Appointment must be saved');

  // End call
  await handleCallEndedSync(answered.activityId, 88, true, 'BOOKING_COMPLETE_CLOSING', 0);
  const endedAct = await one<{ status: string; meta: any }>(
    `SELECT status, meta FROM activities WHERE id = $1`,
    [answered.activityId]
  );
  assert.equal(endedAct?.status, 'completed');
});

test('PILLAR 4: Meta Social Comment Webhook -> CRM Lead & Callback Task', async () => {
  const commentPayload = {
    message: 'Please send me the MEDICARE comparison guide for turning 65!',
    sender_name: 'Marcus Brody',
    sender_id: 'fb-user-9988',
    crm_tracking_tag: 'FB_REEL_MED_T65_0730',
    phone: '+14805554321',
  };

  const result = await processCommentEvent(commentPayload, 'facebook');
  assert.ok(result, 'Comment processor must return result');
  assert.equal(result?.matchedKeyword, 'MEDICARE');
  assert.ok(result?.replyMessage.includes('(480) 331-9455'));

  // Verify lead was inserted in CRM database
  const lead = await one<{ id: string; first_name: string; last_name: string; source: string }>(
    `SELECT id, first_name, last_name, source FROM leads WHERE id = $1`,
    [result?.leadId]
  );
  assert.ok(lead, 'Lead must exist in PostgreSQL leads table');
  assert.equal(lead?.first_name, 'Marcus');
  assert.equal(lead?.source, 'meta_facebook');
});

test('PILLAR 5: Daily Social 5-Slot Batch Rotates Pillars and Meets 100% CMS Standards', () => {
  const batch = ContentGenerator.generateDailyBatch('2026-11-29', 5);
  assert.equal(batch.posts.length, 5);

  batch.posts.forEach((p) => {
    const audit = auditPostCompliance(p);
    assert.equal(audit.passed, true, `Post ${p.id} must pass compliance`);
    assert.ok(
      p.facebook_copy.phone_cta.includes('(480) 331-9455'),
      'Facebook copy must contain phone CTA (480) 331-9455'
    );
  });
});
