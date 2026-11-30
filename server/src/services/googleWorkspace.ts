import { config, isGoogleEnabled } from '../config.ts';
import { one, q, insert, update } from '../db/index.ts';

export const KING_AMEN_RA_EMAIL = 'king@iwillglobal.com';
export const ERICA_LINE_E164 = '+16024569681';
export const ERICA_LINE_DISPLAY = '(602) 456-9681';
export const PHOENIX_TIMEZONE = 'America/Phoenix';

export interface CalendarEventPayload {
  summary: string;
  description?: string;
  location?: string;
  start: Date | string;
  end: Date | string;
  attendeeEmail?: string | null;
  attendeeName?: string | null;
  attendees?: Array<{ email: string; displayName?: string }>;
  isUrgent?: boolean;
}

export interface GoogleTaskPayload {
  title: string;
  notes?: string;
  due?: Date | string;
  reminderDate?: string; // YYYY-MM-DD
  reminderTime?: string; // HH:mm (MST)
  urgency?: 'normal' | 'high' | 'critical';
  callerName?: string;
  callerPhone?: string;
}

// In-memory isolated sandbox store strictly obeying Hard Safety Boundaries
interface SandboxStore {
  calendarEvents: Map<string, any>;
  tasks: Map<string, any>;
}

const sandboxStore: SandboxStore = {
  calendarEvents: new Map(),
  tasks: new Map(),
};

/** Convert any string to clean Title Case for Calendar Events */
export function toTitleCase(str: string): string {
  return String(str || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** Retrieve King Amen Ra's OAuth Access Token */
async function getKingAccessToken(): Promise<string | null> {
  if (!isGoogleEnabled()) return null;
  const user = await one<{ id: string; google_tokens: any }>(
    `SELECT id, google_tokens FROM users WHERE lower(email) = lower($1) OR id = 'u_principal' LIMIT 1`,
    [KING_AMEN_RA_EMAIL]
  );
  if (!user?.google_tokens) return null;
  const tokens = user.google_tokens;
  if (tokens.expires_at > Date.now()) return tokens.access_token;
  if (!tokens.refresh_token) return null;

  try {
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      signal: AbortSignal.timeout(2500),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.google.clientId,
        client_secret: config.google.clientSecret,
        refresh_token: tokens.refresh_token,
        grant_type: 'refresh_token',
      }),
    });
    if (!r.ok) return null;
    const n: any = await r.json();
    const merged = { ...tokens, access_token: n.access_token, expires_at: Date.now() + (n.expires_in - 60) * 1000 };
    await update('users', user.id, { google_tokens: merged });
    return merged.access_token;
  } catch {
    return null;
  }
}

// ============================================================================
// 1. GOOGLE CALENDAR API (King Amen Ra Primary Calendar)
// ============================================================================

/**
 * List events & check free/busy availability.
 * PRIVACY RULE: Never exposes private event titles or attendee details to external callers.
 * Returns only open availability windows and busy flags.
 */
export async function listCalendarEvents(params: {
  start: Date | string;
  end: Date | string;
  sandbox?: boolean;
}): Promise<{
  busyIntervals: Array<{ start: string; end: string }>;
  openWindows: Array<{ start: string; end: string; display: string }>;
  isAvailable: boolean;
}> {
  const startDate = new Date(params.start);
  const endDate = new Date(params.end);

  if (params.sandbox) {
    const busy: Array<{ start: string; end: string }> = [];
    for (const ev of sandboxStore.calendarEvents.values()) {
      const evStart = new Date(ev.start);
      const evEnd = new Date(ev.end);
      if (evStart < endDate && evEnd > startDate) {
        busy.push({ start: evStart.toISOString(), end: evEnd.toISOString() });
      }
    }
    return {
      busyIntervals: busy,
      openWindows: busy.length === 0 ? [{ start: startDate.toISOString(), end: endDate.toISOString(), display: 'Fully Open' }] : [],
      isAvailable: busy.length === 0,
    };
  }

  // Check database activities table for scheduled events (offline resilience)
  const dbEvents = await q<{ due_at: string; end_at: string }>(
    `SELECT due_at, end_at FROM activities
     WHERE type = 'event'
       AND completed = false
       AND status NOT IN ('Cancelled', 'Cancelled by Customer', 'No Show')
       AND due_at < $2 AND COALESCE(end_at, due_at + interval '30 minutes') > $1`,
    [startDate.toISOString(), endDate.toISOString()]
  ).catch(() => []);

  const busyIntervals: Array<{ start: string; end: string }> = dbEvents.map((e) => ({
    start: new Date(e.due_at).toISOString(),
    end: new Date(e.end_at || new Date(e.due_at).getTime() + 30 * 60000).toISOString(),
  }));

  const token = await getKingAccessToken();
  if (token) {
    try {
      const url = `https://www.googleapis.com/calendar/v3/calendars/primary/events?timeMin=${encodeURIComponent(
        startDate.toISOString()
      )}&timeMax=${encodeURIComponent(endDate.toISOString())}&singleEvents=true&timeZone=${encodeURIComponent(
        PHOENIX_TIMEZONE
      )}`;
      const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (r.ok) {
        const data: any = await r.json();
        for (const item of data.items || []) {
          if (item.start?.dateTime && item.end?.dateTime) {
            busyIntervals.push({
              start: new Date(item.start.dateTime).toISOString(),
              end: new Date(item.end.dateTime).toISOString(),
            });
          }
        }
      }
    } catch {
      // Fallback to database busy intervals
    }
  }

  const isAvailable = busyIntervals.length === 0;
  return {
    busyIntervals,
    openWindows: isAvailable ? [{ start: startDate.toISOString(), end: endDate.toISOString(), display: 'Open Slot' }] : [],
    isAvailable,
  };
}

/** Create confirmed Google Calendar event in Title Case with Phoenix MST timezone */
export async function createCalendarEvent(
  payload: CalendarEventPayload,
  sandbox = false
): Promise<{ id: string; success: boolean; eventUrl?: string; summary: string }> {
  const formattedSummary = toTitleCase(payload.summary);
  const startDate = new Date(payload.start);
  const endDate = new Date(payload.end);
  const eventId = `ev_erica_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

  if (sandbox) {
    const mockEvent = {
      id: eventId,
      summary: formattedSummary,
      description: payload.description || '',
      location: payload.location || 'Telephone / Office of King Amen Ra',
      start: startDate.toISOString(),
      end: endDate.toISOString(),
      timeZone: PHOENIX_TIMEZONE,
      sandbox: true,
      created_at: new Date().toISOString(),
    };
    sandboxStore.calendarEvents.set(eventId, mockEvent);
    return { id: eventId, success: true, summary: formattedSummary };
  }

  // Persist to CRM database
  await insert('activities', {
    id: eventId,
    type: 'event',
    subject: formattedSummary,
    body: payload.description || `Scheduled by Erica, Executive Assistant to King Amen Ra`,
    assigned_to: 'u_principal',
    due_at: startDate.toISOString(),
    end_at: endDate.toISOString(),
    status: 'Confirmed Appointment Set',
    completed: false,
    phone: payload.location?.includes('+') ? payload.location : undefined,
    meta: {
      scheduled_by: 'Erica (Executive Assistant)',
      executive_line: ERICA_LINE_DISPLAY,
      attendee_email: payload.attendeeEmail,
      attendee_name: payload.attendeeName,
      timezone: PHOENIX_TIMEZONE,
      raw_summary: payload.summary,
    },
  }).catch(() => {});

  const token = await getKingAccessToken();
  if (token) {
    try {
      const attendees = payload.attendees || [];
      if (payload.attendeeEmail && !attendees.some((a) => a.email.toLowerCase() === payload.attendeeEmail?.toLowerCase())) {
        attendees.push({ email: payload.attendeeEmail, displayName: payload.attendeeName || undefined });
      }

      const r = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          summary: formattedSummary,
          description: payload.description,
          location: payload.location || 'Office of King Amen Ra / Phone',
          start: { dateTime: startDate.toISOString(), timeZone: PHOENIX_TIMEZONE },
          end: { dateTime: endDate.toISOString(), timeZone: PHOENIX_TIMEZONE },
          attendees,
        }),
      });
      if (r.ok) {
        const created: any = await r.json();
        return { id: created.id || eventId, success: true, eventUrl: created.htmlLink, summary: formattedSummary };
      }
    } catch {
      // Return CRM-saved record as fallback
    }
  }

  return { id: eventId, success: true, summary: formattedSummary };
}

/** Reschedule existing Google Calendar event */
export async function updateCalendarEvent(
  eventId: string,
  updates: Partial<CalendarEventPayload>,
  sandbox = false
): Promise<{ success: boolean; eventId: string }> {
  if (sandbox) {
    const existing = sandboxStore.calendarEvents.get(eventId);
    if (existing) {
      if (updates.summary) existing.summary = toTitleCase(updates.summary);
      if (updates.start) existing.start = new Date(updates.start).toISOString();
      if (updates.end) existing.end = new Date(updates.end).toISOString();
      sandboxStore.calendarEvents.set(eventId, existing);
    }
    return { success: true, eventId };
  }

  await q(
    `UPDATE activities SET
      subject = COALESCE($1, subject),
      due_at = COALESCE($2, due_at),
      end_at = COALESCE($3, end_at),
      status = 'Rescheduled',
      updated_at = now()
     WHERE id = $4`,
    [
      updates.summary ? toTitleCase(updates.summary) : null,
      updates.start ? new Date(updates.start).toISOString() : null,
      updates.end ? new Date(updates.end).toISOString() : null,
      eventId,
    ]
  ).catch(() => {});

  const token = await getKingAccessToken();
  if (token) {
    try {
      const patchBody: any = {};
      if (updates.summary) patchBody.summary = toTitleCase(updates.summary);
      if (updates.start) patchBody.start = { dateTime: new Date(updates.start).toISOString(), timeZone: PHOENIX_TIMEZONE };
      if (updates.end) patchBody.end = { dateTime: new Date(updates.end).toISOString(), timeZone: PHOENIX_TIMEZONE };

      await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=all`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(patchBody),
      });
    } catch {}
  }

  return { success: true, eventId };
}

/** Cancel / delete Google Calendar event */
export async function deleteCalendarEvent(eventId: string, sandbox = false): Promise<{ success: boolean }> {
  if (sandbox) {
    sandboxStore.calendarEvents.delete(eventId);
    return { success: true };
  }

  await q(`UPDATE activities SET status = 'Cancelled', completed = true, updated_at = now() WHERE id = $1`, [eventId]).catch(() => {});

  const token = await getKingAccessToken();
  if (token) {
    try {
      await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=all`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {}
  }

  return { success: true };
}

// ============================================================================
// 2. GOOGLE TASKS API (King Amen Ra Executive Task List)
// ============================================================================

/**
 * List uncompleted tasks due for follow-up or outbound outreach.
 */
export async function listGoogleTasks(params: {
  showCompleted?: boolean;
  sandbox?: boolean;
}): Promise<Array<{ id: string; title: string; notes: string; due?: string; reminderTime?: string }>> {
  if (params.sandbox) {
    const list: any[] = [];
    for (const t of sandboxStore.tasks.values()) {
      if (params.showCompleted || t.status !== 'completed') {
        list.push(t);
      }
    }
    return list;
  }

  // Query CRM activities of type 'task'
  const dbTasks = await q<{ id: string; subject: string; body: string; due_at: string; meta: any }>(
    `SELECT id, subject, body, due_at, meta FROM activities
     WHERE type = 'task' AND completed = $1 ORDER BY due_at ASC LIMIT 30`,
    [Boolean(params.showCompleted)]
  ).catch(() => []);

  const results = dbTasks.map((t) => ({
    id: t.id,
    title: t.subject,
    notes: t.body,
    due: t.due_at,
    reminderTime: t.meta?.reminder_time,
  }));

  const token = await getKingAccessToken();
  if (token) {
    try {
      const r = await fetch(
        `https://tasks.googleapis.com/tasks/v1/lists/@default/tasks?showCompleted=${Boolean(params.showCompleted)}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (r.ok) {
        const data: any = await r.json();
        for (const item of data.items || []) {
          results.push({
            id: item.id,
            title: item.title,
            notes: item.notes || '',
            due: item.due,
          });
        }
      }
    } catch {}
  }

  return results;
}

/**
 * Create structured Google Task:
 * Format: `[Caller Name | Phone] — Action Needed / Outcome Summary` with `reminder_date` and `reminder_time`.
 */
export async function createGoogleTask(
  payload: GoogleTaskPayload,
  sandbox = false
): Promise<{ id: string; title: string; success: boolean }> {
  const callerPrefix = payload.callerName || payload.callerPhone ? `[${payload.callerName || 'Caller'} | ${payload.callerPhone || 'No Phone'}] — ` : '';
  const formattedTitle = payload.title.startsWith('[') ? payload.title : `${callerPrefix}${payload.title}`;
  const taskId = `task_erica_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const dueIso = payload.due ? new Date(payload.due).toISOString() : new Date(Date.now() + 86400000).toISOString();

  if (sandbox) {
    const mockTask = {
      id: taskId,
      title: formattedTitle,
      notes: payload.notes || '',
      due: dueIso,
      reminder_date: payload.reminderDate || dueIso.slice(0, 10),
      reminder_time: payload.reminderTime || '09:00 MST',
      status: 'needsAction',
      urgency: payload.urgency || 'normal',
      sandbox: true,
      created_at: new Date().toISOString(),
    };
    sandboxStore.tasks.set(taskId, mockTask);
    return { id: taskId, title: formattedTitle, success: true };
  }

  // Persist to CRM database
  await insert('activities', {
    id: taskId,
    type: 'task',
    subject: formattedTitle,
    body: payload.notes || '',
    assigned_to: 'u_principal',
    due_at: dueIso,
    status: 'In Progress',
    completed: false,
    priority: payload.urgency === 'critical' ? 'Urgent' : payload.urgency === 'high' ? 'High' : 'Normal',
    meta: {
      created_by: 'Erica (Executive Assistant)',
      executive_line: ERICA_LINE_DISPLAY,
      reminder_date: payload.reminderDate,
      reminder_time: payload.reminderTime,
      caller_name: payload.callerName,
      caller_phone: payload.callerPhone,
    },
  }).catch(() => {});

  const token = await getKingAccessToken();
  if (token) {
    try {
      const r = await fetch('https://tasks.googleapis.com/tasks/v1/lists/@default/tasks', {
        method: 'POST',
        signal: AbortSignal.timeout(2500),
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: formattedTitle,
          notes: `${payload.notes || ''}\n[Reminder: ${payload.reminderDate || ''} ${payload.reminderTime || ''} MST]`,
          due: dueIso,
        }),
      });
      if (r.ok) {
        const created: any = await r.json();
        return { id: created.id || taskId, title: formattedTitle, success: true };
      }
    } catch {}
  }

  return { id: taskId, title: formattedTitle, success: true };
}

/** Complete Google Task when outcome is 100% verified and closed */
export async function completeGoogleTask(taskId: string, sandbox = false): Promise<{ success: boolean; taskId: string }> {
  if (sandbox) {
    const existing = sandboxStore.tasks.get(taskId);
    if (existing) {
      existing.status = 'completed';
      existing.completed_at = new Date().toISOString();
      sandboxStore.tasks.set(taskId, existing);
    }
    return { success: true, taskId };
  }

  await q(`UPDATE activities SET completed = true, status = 'Completed', updated_at = now() WHERE id = $1`, [taskId]).catch(() => {});

  const token = await getKingAccessToken();
  if (token) {
    try {
      await fetch(`https://tasks.googleapis.com/tasks/v1/lists/@default/tasks/${encodeURIComponent(taskId)}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'completed' }),
      });
    } catch {}
  }

  return { success: true, taskId };
}

/** Clear all sandbox state for clean test isolation */
export function resetEricaSandbox(): void {
  sandboxStore.calendarEvents.clear();
  sandboxStore.tasks.clear();
}
