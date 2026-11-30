/**
 * I WILL GLOBAL INSURANCE & FINANCIAL SERVICES (IWG)
 * CALL CONTROLLER TO CRM EVENT SYNC ENGINE
 * Automatically synchronizes CallController lifecycle events into IWG CRM PostgreSQL:
 * - callAnswered: logs active inbound call & associates/creates CRM lead
 * - appointmentBooked: logs confirmed appointment & updates lead status to 'appointment_set'
 * - callEnded: writes duration, disposition, sentiment, underrunCount, and summary
 */

import { insert, q, update } from '../../server/src/db/index.ts';
import type { CallController, AppointmentBookingRecord } from './CallController.ts';

export async function handleCallAnsweredSync(agentId: string, caller: string): Promise<{ leadId: string | null; activityId: string }> {
  let activeLeadId: string | null = null;
  const cleanPhone = String(caller || '').replace(/\D/g, '').slice(-10);

  if (cleanPhone) {
    const existingLead = await q<{ id: string }>(
      `SELECT id FROM leads WHERE replace(replace(replace(replace(phone, ' ', ''), '-', ''), '(', ''), ')', '') LIKE '%' || $1 LIMIT 1`,
      [cleanPhone]
    );

    if (existingLead && existingLead.length > 0) {
      activeLeadId = existingLead[0].id;
    } else {
      activeLeadId = `lead-${Date.now()}`;
      await insert('leads', {
        id: activeLeadId,
        first_name: 'Inbound',
        last_name: 'Caller',
        phone: caller,
        source: 'inbound_phone',
        status: 'new',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
    }
  }

  const activityId = `call-${Date.now()}`;
  await insert('activities', {
    id: activityId,
    type: 'call',
    subject: `Inbound Call on ${agentId === 'sarah' ? '(480) 331-9455' : '(602) 456-9681'}`,
    direction: 'inbound',
    phone: caller,
    related_type: 'lead',
    related_id: activeLeadId,
    status: 'in_progress',
    meta: {
      agentId,
      caller,
      startedAt: new Date().toISOString(),
    },
  });

  return { leadId: activeLeadId, activityId };
}

export async function handleAppointmentBookedSync(booking: AppointmentBookingRecord, leadId?: string | null, bookedBy = 'sarah') {
  if (leadId) {
    await update('leads', leadId, {
      status: 'appointment_set',
      first_name: booking.callerName.split(' ')[0] || 'Valued',
      last_name: booking.callerName.split(' ').slice(1).join(' ') || 'Prospect',
      updated_at: new Date().toISOString(),
    });
  }

  const apptId = `appt-${Date.now()}`;
  await insert('activities', {
    id: apptId,
    type: 'appointment',
    subject: `Advisor Consultation: ${booking.callerName}`,
    related_type: 'lead',
    related_id: leadId,
    due_at: booking.slotStartIso,
    status: 'confirmed',
    meta: {
      calendarEventId: booking.calendarEventId,
      callerPhone: booking.callerPhone,
      slotStartIso: booking.slotStartIso,
      bookedBy,
      bookedAt: new Date().toISOString(),
    },
  });

  return apptId;
}

export async function handleCallEndedSync(activityId: string | null, durationSec: number, hadBooking: boolean, reason: string, underruns: number) {
  if (!activityId) return;
  const disposition = hadBooking
    ? 'appointment_booked'
    : durationSec > 45
      ? 'inquiry_completed'
      : 'short_call';

  await update('activities', activityId, {
    status: 'completed',
    meta: {
      durationSec,
      hadBooking,
      reason,
      underruns,
      disposition,
      sentiment: hadBooking ? 'positive' : 'neutral',
      endedAt: new Date().toISOString(),
    },
  });
}

export function attachCallCrmSync(controller: CallController): void {
  let currentActivityId: string | null = null;
  let currentLeadId: string | null = null;

  controller.on('callAnswered', async ({ agentId, caller }) => {
    try {
      const res = await handleCallAnsweredSync(agentId, caller);
      currentLeadId = res.leadId;
      currentActivityId = res.activityId;
    } catch (err: any) {
      console.error('[CallCrmSync] Error on callAnswered:', err.message);
    }
  });

  controller.on('appointmentBooked', async (booking: AppointmentBookingRecord) => {
    try {
      await handleAppointmentBookedSync(booking, currentLeadId, controller.opts?.agentId || 'sarah');
    } catch (err: any) {
      console.error('[CallCrmSync] Error on appointmentBooked:', err.message);
    }
  });

  controller.on('callEnded', async ({ durationSec, hadBooking, reason, underruns }) => {
    try {
      await handleCallEndedSync(currentActivityId, durationSec, hadBooking, reason, underruns);
    } catch (err: any) {
      console.error('[CallCrmSync] Error on callEnded:', err.message);
    } finally {
      currentActivityId = null;
      currentLeadId = null;
    }
  });
}
