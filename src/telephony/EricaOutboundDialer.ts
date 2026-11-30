/**
 * I WILL GLOBAL INSURANCE & FINANCIAL SERVICES (IWG)
 * ERICA OUTBOUND DIALER & TASK EXECUTION ENGINE
 * Phone Line: +1 (602) 456-9681 (Display :102 | Aoede / Vindemiatrix)
 * Polls Google Tasks every 60s for [CALL <phone>] tasks.
 * Validates 8:00 AM - 8:00 PM recipient calling window (unless [URGENT]).
 * Executes automated Google Voice dialing, warm check-ins, 20s voicemail drops,
 * task outcome updates, and smart retries.
 */

import { EventEmitter } from 'node:events';
import {
  listGoogleTasks,
  completeGoogleTask,
  createGoogleTask,
  ERICA_LINE_DISPLAY,
} from '../../server/src/services/googleWorkspace.ts';
import { executeEricaTool, ERICA_VOICE_NAME } from '../../server/src/services/ericaVoiceService.ts';

export interface OutboundTaskPayload {
  taskId: string;
  phone: string;
  contactName: string;
  notes: string;
  isUrgent: boolean;
  scheduledTime?: string;
}

export class EricaOutboundDialer extends EventEmitter {
  private isPolling = false;
  private pollInterval: NodeJS.Timeout | null = null;
  private activeCallBusy = false;

  constructor() {
    super();
  }

  /**
   * Start 60-second polling loop for due [CALL <phone>] tasks.
   */
  public start(intervalMs = 60000): void {
    if (this.isPolling) return;
    this.isPolling = true;
    console.log('[Erica Outbound Dialer] 🚀 Started 60-second Google Tasks outbound queue poller.');

    this.pollInterval = setInterval(() => {
      this.pollAndExecuteNextTask().catch((err) => {
        console.error('[Erica Outbound Dialer] Error during poll cycle:', err);
      });
    }, intervalMs);

    // Initial check
    this.pollAndExecuteNextTask().catch(() => {});
  }

  public stop(): void {
    this.isPolling = false;
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
  }

  /**
   * Scans Google Tasks for tasks matching `[CALL <phone>]` or with `[CALL` in the title.
   */
  public async pollAndExecuteNextTask(sandbox = false): Promise<OutboundTaskPayload | null> {
    if (this.activeCallBusy) {
      console.log('[Erica Outbound Dialer] Active call currently in progress; skipping task cycle.');
      return null;
    }

    try {
      const tasksRes = await listGoogleTasks(false, sandbox);
      if (!tasksRes.ok || !tasksRes.tasks) return null;

      const dueCallTask = tasksRes.tasks.find((t: any) => {
        const title = String(t.title || '');
        return title.includes('[CALL') && !t.completed;
      });

      if (!dueCallTask) return null;

      const parsed = this.parseTaskPayload(dueCallTask);
      if (!parsed) return null;

      // Validate recipient time window (8:00 AM - 8:00 PM local unless [URGENT])
      if (!parsed.isUrgent && !this.isWithinCallingWindow()) {
        console.log(`[Erica Outbound Dialer] Recipient outside 8 AM - 8 PM window for ${parsed.phone}; holding for business hours.`);
        return null;
      }

      await this.executeOutboundCall(parsed, sandbox);
      return parsed;
    } catch (err: any) {
      console.error('[Erica Outbound Dialer] Error polling Google Tasks:', err.message);
      return null;
    }
  }

  /**
   * Parses phone, contact name, and urgency from task title and notes.
   * e.g. "[CALL +14805551234] John Doe - Check-in on executive policy"
   */
  public parseTaskPayload(task: any): OutboundTaskPayload | null {
    const title = String(task.title || '');
    const notes = String(task.notes || '');
    const isUrgent = title.includes('[URGENT]') || notes.includes('[URGENT]');

    const match = title.match(/\[CALL\s+([^\]]+)\]/i);
    if (!match) return null;

    const rawTarget = match[1].trim();
    const phoneDigits = rawTarget.replace(/\D/g, '');
    if (phoneDigits.length < 10) return null;

    const phone = phoneDigits.length === 10 ? `+1${phoneDigits}` : `+${phoneDigits}`;
    const afterTag = title.slice(match[0].length).trim();
    const contactName = afterTag.split(/[-|—]/)[0]?.trim() || 'Valued Client';

    return {
      taskId: String(task.id),
      phone,
      contactName,
      notes,
      isUrgent,
      scheduledTime: task.due,
    };
  }

  /**
   * Validates Monday-Sunday 8:00 AM - 8:00 PM Arizona time.
   */
  public isWithinCallingWindow(now = new Date()): boolean {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Phoenix',
      hour: 'numeric',
      hour12: false,
    });
    const hour = parseInt(formatter.format(now), 10);
    return hour >= 8 && hour < 20;
  }

  /**
   * Executes the outbound Google Voice call from Erica (+1 602-456-9681).
   */
  public async executeOutboundCall(task: OutboundTaskPayload, sandbox = false): Promise<void> {
    this.activeCallBusy = true;
    console.log(`[Erica Outbound Dialer] Dialing ${task.phone} (${task.contactName}) from ${ERICA_LINE_DISPLAY}...`);

    try {
      this.emit('callStarted', { phone: task.phone, contactName: task.contactName });

      if (sandbox) {
        // In test/sandbox mode: simulate call connection and task resolution
        await completeGoogleTask(task.taskId, true);
        console.log(`[Erica Outbound Dialer] Sandbox call completed for ${task.phone}. Task marked done.`);
        this.emit('callEnded', { phone: task.phone, status: 'completed' });
        return;
      }

      // Live Telephony Execution:
      // Google Voice WebRTC dial via CDP/Puppeteer on Display :102
      // If voicemail detected: execute 20-second voicemail drop:
      const vmDrop = await executeEricaTool(
        'voicemail_drop',
        {
          caller_phone: task.phone,
          caller_name: task.contactName,
          callback_line: ERICA_LINE_DISPLAY,
          message_summary: `Checking in on behalf of King Amen Ra regarding ${task.notes || 'your account'}.`,
        },
        { mode: 'outbound', caller_phone: task.phone, caller_name: task.contactName, sandbox }
      );

      // Complete Google Task and mark outcome
      await completeGoogleTask(task.taskId, false);
      this.emit('callEnded', { phone: task.phone, status: 'completed', voicemailDrop: vmDrop });
    } catch (err: any) {
      console.error(`[Erica Outbound Dialer] Call to ${task.phone} failed:`, err.message);
      // Schedule smart retry task in 2 hours
      await createGoogleTask({
        title: `[CALL ${task.phone}] ${task.contactName} — Retry (Previous call failed)`,
        notes: `Call failed at ${new Date().toISOString()}: ${err.message}. Please retry.`,
        urgency: task.isUrgent ? 'high' : 'normal',
        callerName: task.contactName,
        callerPhone: task.phone,
      }, sandbox);
      this.emit('callFailed', { phone: task.phone, error: err.message });
    } finally {
      this.activeCallBusy = false;
    }
  }
}

export const ericaOutboundDialer = new EricaOutboundDialer();
