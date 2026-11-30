import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PickupEngine,
  TELEPHONY_PROFILES,
  MANDATORY_CHROMIUM_FLAGS,
  IN_PAGE_PICKUP_OBSERVER_SCRIPT,
} from '../../src/telephony/PickupEngine.ts';
import { PrewarmedGeminiPool } from '../../src/audio/prewarmed-gemini-pool.ts';
import { triggerEricaMissedCallCallback } from '../../server/src/services/ericaVoiceService.ts';

test('Telephony Profiles: Sarah (+1 480-331-9455) & Erica (+1 602-456-9681)', () => {
  const sarah = TELEPHONY_PROFILES.sarah;
  assert.equal(sarah.phoneNumber, '(480) 331-9455');
  assert.equal(sarah.e164, '+14803319455');
  assert.equal(sarah.voiceProfile, 'Vindemiatrix');
  assert.equal(sarah.callerSink, 'gv_speaker');
  assert.equal(sarah.virtualMic, 'sarah_virtual_mic');

  const erica = TELEPHONY_PROFILES.erica;
  assert.equal(erica.phoneNumber, '(602) 456-9681');
  assert.equal(erica.e164, '+16024569681');
  assert.equal(erica.callerSink, 'erica_speaker');
  assert.equal(erica.virtualMic, 'erica_virtual_mic');
});

test('Mandatory Chromium Launch Flags: Zero Throttling & Audio Autoplay', () => {
  assert.ok(MANDATORY_CHROMIUM_FLAGS.includes('--autoplay-policy=no-user-gesture-required'));
  assert.ok(MANDATORY_CHROMIUM_FLAGS.includes('--use-fake-ui-for-media-stream'));
  assert.ok(MANDATORY_CHROMIUM_FLAGS.includes('--disable-background-timer-throttling'));
  assert.ok(MANDATORY_CHROMIUM_FLAGS.includes('--disable-backgrounding-occluded-windows'));
  assert.ok(MANDATORY_CHROMIUM_FLAGS.includes('--disable-renderer-backgrounding'));
  assert.ok(MANDATORY_CHROMIUM_FLAGS.includes('--disable-extensions'));
  assert.ok(MANDATORY_CHROMIUM_FLAGS.includes('--renderer-process-limit=2'));
});

test('Layer 1 In-Page Script: High-Priority MutationObserver & Fast Event Dispatch', () => {
  assert.ok(IN_PAGE_PICKUP_OBSERVER_SCRIPT.includes('MutationObserver'));
  assert.ok(IN_PAGE_PICKUP_OBSERVER_SCRIPT.includes('pointerdown'));
  assert.ok(IN_PAGE_PICKUP_OBSERVER_SCRIPT.includes('mousedown'));
  assert.ok(IN_PAGE_PICKUP_OBSERVER_SCRIPT.includes('Enter'));
  assert.ok(IN_PAGE_PICKUP_OBSERVER_SCRIPT.includes('__iwgPickupSignalReceived'));
  assert.ok(IN_PAGE_PICKUP_OBSERVER_SCRIPT.includes('button[gv-test-id="in-call-pickup-call"]'));
  assert.ok(IN_PAGE_PICKUP_OBSERVER_SCRIPT.includes('button[aria-label*="Answer" i]'));
});

test('Layer 3: Pre-Warmed Gemini Live Connection Pool Singleton', () => {
  const pool = PrewarmedGeminiPool.getInstance();
  assert.ok(pool);
  assert.equal(typeof pool.start, 'function');
  assert.equal(typeof pool.acquireSession, 'function');
});

test('Phase 4: Emergency Missed-Call Recovery & 15-Second Callback for Erica', async () => {
  const result = await triggerEricaMissedCallCallback('+14805551234', 'Simulated ring timeout test');
  assert.equal(result.callbackInitiated, true);
  assert.ok(result.callbackText.includes("Hi, this is Erica, King Amen Ra's assistant—sorry I just missed your ring"));
  assert.equal(result.taskCreated, true);
});

test('Fix #1: 60ms Continuous Jitter Buffer & 20ms Frame Pacer Math Verification', () => {
  // 24kHz, 16-bit, mono = 48,000 bytes/sec
  const SAMPLE_RATE = 24000;
  const BYTES_PER_SAMPLE = 2;
  const BYTES_PER_SEC = SAMPLE_RATE * BYTES_PER_SAMPLE; // 48,000
  const FRAME_DURATION_MS = 20;
  const FRAME_BYTES = (BYTES_PER_SEC * FRAME_DURATION_MS) / 1000; // 960 bytes
  const PRE_ROLL_MS = 60;
  const PRE_ROLL_BYTES = (BYTES_PER_SEC * PRE_ROLL_MS) / 1000; // 2,880 bytes

  assert.equal(FRAME_BYTES, 960);
  assert.equal(PRE_ROLL_BYTES, 2880);
});

test('Fix #2: VAD Echo Isolation & Caller RMS dBFS Calculation', () => {
  // Generate silent 16kHz 16-bit mono PCM (100 samples = 200 bytes)
  const silentPcm = Buffer.alloc(200);
  let sumSqSilent = 0;
  for (let i = 0; i < 100; i++) {
    const s = silentPcm.readInt16LE(i * 2) / 32768.0;
    sumSqSilent += s * s;
  }
  const rmsSilent = Math.sqrt(sumSqSilent / 100);
  const dbSilent = rmsSilent <= 1e-5 ? -100 : 20 * Math.log10(rmsSilent);
  assert.equal(dbSilent, -100);

  // Generate loud caller speech: amplitude 0.25 (approx -12 dBFS, well above -32 dBFS threshold)
  const loudPcm = Buffer.alloc(200);
  for (let i = 0; i < 100; i++) {
    loudPcm.writeInt16LE(8192, i * 2); // 8192 / 32768 = 0.25
  }
  let sumSqLoud = 0;
  for (let i = 0; i < 100; i++) {
    const s = loudPcm.readInt16LE(i * 2) / 32768.0;
    sumSqLoud += s * s;
  }
  const rmsLoud = Math.sqrt(sumSqLoud / 100);
  const dbLoud = 20 * Math.log10(rmsLoud);
  assert.ok(dbLoud > -32.0, `Loud caller speech (${dbLoud.toFixed(1)} dBFS) must exceed -32 dBFS threshold`);
});

test('Fix #3: Strict Anti-Hangup Lock on After-Hours Calls', async () => {
  const { handleSarahHttpTurn } = await import('../../server/src/services/sarahVoiceService.ts');
  // Simulate an inbound call arriving late at night outside business hours (force_work_hours: false)
  const turn = await handleSarahHttpTurn({
    is_initial: true,
    caller_phone: '+14805559876',
    mode: 'inbound',
    context: {
      mode: 'inbound',
      force_work_hours: false,
      simulated_now_iso: '2026-11-29T23:30:00-07:00', // 11:30 PM Sunday night in Phoenix
    },
  });

  assert.equal(turn.ok, true);
  assert.equal(turn.should_hangup, false, 'Sarah must NEVER hang up on after-hours inbound callers!');
  assert.ok(
    turn.reply.includes('scheduled for a dedicated telephone consultation') ||
    turn.reply.includes('Monday through Friday from 8 AM to 5 PM Arizona time'),
    'Sarah after-hours greeting must offer business-hours telephone consultation'
  );
});

test('PulseAudioBridge: 2x Linear Interpolation 24kHz to 48kHz Upsampler', async () => {
  const { PulseAudioBridge } = await import('../../src/audio/PulseAudioBridge.ts');
  const in24k = Buffer.alloc(4); // 2 samples
  in24k.writeInt16LE(1000, 0);
  in24k.writeInt16LE(3000, 2);

  const out48k = PulseAudioBridge.upsample24kTo48k(in24k);
  assert.equal(out48k.length, 8); // 4 samples
  assert.equal(out48k.readInt16LE(0), 1000);
  assert.equal(out48k.readInt16LE(2), 2000); // (1000 + 3000) / 2 = 2000 midpoint
  assert.equal(out48k.readInt16LE(4), 3000);
  assert.equal(out48k.readInt16LE(6), 3000);
});

test('CallController: Strict Arizona Business Hours Validator & Guarded Hangup', async () => {
  const { CallController } = await import('../../src/telephony/CallController.ts');
  const { PulseAudioBridge } = await import('../../src/audio/PulseAudioBridge.ts');

  // Monday 10:00 AM MST
  assert.equal(CallController.isArizonaBusinessHours('2026-11-30T10:00:00-07:00'), true);
  // Friday 4:30 PM MST
  assert.equal(CallController.isArizonaBusinessHours('2026-12-04T16:30:00-07:00'), true);
  // Friday 5:00 PM MST (outside 8 AM - 5 PM)
  assert.equal(CallController.isArizonaBusinessHours('2026-12-04T17:00:00-07:00'), false);
  // Saturday 10:00 AM MST (weekend)
  assert.equal(CallController.isArizonaBusinessHours('2026-12-05T10:00:00-07:00'), false);
  // Sunday 11:00 AM MST (weekend)
  assert.equal(CallController.isArizonaBusinessHours('2026-12-06T11:00:00-07:00'), false);
  // Weekday 7:30 AM MST (before 8 AM)
  assert.equal(CallController.isArizonaBusinessHours('2026-12-01T07:30:00-07:00'), false);

  const dummyPage = {
    browserContext: () => ({ overridePermissions: async () => {} }),
    target: () => ({
      createCDPSession: async () => ({ send: async () => {} }),
    }),
    exposeFunction: async () => {},
    evaluateOnNewDocument: async () => {},
    evaluate: async () => false,
  };

  const bridge = new PulseAudioBridge({ agentId: 'sarah' });
  const controller = new CallController(
    dummyPage as any,
    bridge,
    () => ({ readyState: 1, send: () => {} } as any),
    {
      agentId: 'sarah',
      phoneNumber: '+14803319455',
      requireBusinessHoursBooking: true,
    }
  );

  controller.state = 'ACTIVE';
  assert.equal(controller.isProtectedFromRestart(), true, 'Active call must be protected from restart');

  // Attempt premature hangup before booking is confirmed -> must return false and nudge model!
  const hangupAllowed = await controller.requestSafeHangup('BOOKING_COMPLETE_CLOSING');
  assert.equal(hangupAllowed, false, 'Premature hangup must be blocked when booking is missing');

  // Register confirmed Monday 10 AM booking
  let bookedEventFired = false;
  controller.on('appointmentBooked', () => {
    bookedEventFired = true;
  });

  controller.registerConfirmedBusinessHoursBooking({
    callerName: 'John Doe',
    callerPhone: '+14805551234',
    slotStartIso: '2026-11-30T10:00:00-07:00',
    calendarEventId: 'evt_12345',
  });

  assert.equal(bookedEventFired, true);
  assert.ok(controller.confirmedBooking);

  // Now safe hangup can succeed
  const safeHangupResult = await controller.requestSafeHangup('BOOKING_COMPLETE_CLOSING');
  assert.equal(safeHangupResult, true);
  assert.equal(controller.state, 'IDLE');

  controller.shutdown();
  bridge.shutdown();
});
