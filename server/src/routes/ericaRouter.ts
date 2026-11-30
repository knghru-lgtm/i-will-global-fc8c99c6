import { Router } from 'express';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../config.ts';
import {
  handleEricaHttpTurn,
  executeEricaTool,
  preloadCallerContext,
  buildEricaGreeting,
  ERICA_VOICE_NAME,
} from '../services/ericaVoiceService.ts';
import {
  listCalendarEvents,
  createCalendarEvent,
  listGoogleTasks,
  createGoogleTask,
  completeGoogleTask,
  ERICA_LINE_E164,
  ERICA_LINE_DISPLAY,
  PHOENIX_TIMEZONE,
  KING_AMEN_RA_EMAIL,
} from '../services/googleWorkspace.ts';
import {
  runEricaHourlyOptimizationLoop,
  getEricaManagerStatus,
} from '../services/ericaAgentManager.ts';

export const ericaRouter = Router();

const ERICA_DATA_DIR = path.resolve(repoRoot, 'server/data/erica');
const LOG_FILE = path.join(ERICA_DATA_DIR, 'hourly_optimization.log');

/** GET /api/erica/health - System Health & Executive Line Status */
ericaRouter.get('/health', async (_req, res) => {
  const managerStatus = getEricaManagerStatus();
  return res.json({
    status: 'online',
    assistant: 'Erica',
    role: 'Executive Personal Assistant to King Amen Ra',
    voice_line: ERICA_LINE_DISPLAY,
    voice_line_e164: ERICA_LINE_E164,
    timezone: PHOENIX_TIMEZONE,
    voice: ERICA_VOICE_NAME,
    calendar_target: KING_AMEN_RA_EMAIL,
    hourly_agent_manager: 'active',
    config: managerStatus.config,
    timestamp: new Date().toISOString(),
  });
});

/** POST /api/erica/turn - Conversational Turn Execution */
ericaRouter.post('/turn', async (req, res) => {
  try {
    const {
      message,
      userText,
      caller_phone,
      caller_name,
      mode = 'inbound',
      outbound_context,
      history,
      context,
      is_initial,
      sandbox = false,
    } = req.body || {};

    const turnResult = await handleEricaHttpTurn({
      message,
      userText,
      caller_phone,
      caller_name,
      mode,
      outbound_context,
      history,
      context,
      is_initial,
      sandbox: Boolean(sandbox),
    });

    return res.json({
      success: true,
      ...turnResult,
      assistant: 'Erica',
      line: ERICA_LINE_DISPLAY,
    });
  } catch (err: any) {
    console.error('[Erica Router] Turn error:', err);
    return res.status(500).json({ error: err?.message || 'Error processing Erica turn' });
  }
});

/** POST /api/erica/tool - Direct Tool Execution */
ericaRouter.post('/tool', async (req, res) => {
  try {
    const { name, args = {}, context = {}, sandbox = false } = req.body || {};
    if (!name) {
      return res.status(400).json({ error: 'Missing required tool "name"' });
    }

    const sessionCtx = {
      mode: 'inbound',
      ...context,
      sandbox: Boolean(sandbox || context.sandbox),
    };

    const result = await executeEricaTool(name, args, sessionCtx);
    return res.json({ success: true, tool: name, result });
  } catch (err: any) {
    console.error('[Erica Router] Tool execution error:', err);
    return res.status(500).json({ error: err?.message || 'Error executing tool' });
  }
});

/** GET /api/erica/tasks - List Open Google Tasks for King Amen Ra */
ericaRouter.get('/tasks', async (req, res) => {
  try {
    const sandbox = req.query.sandbox === 'true';
    const showCompleted = req.query.show_completed === 'true';
    const tasks = await listGoogleTasks({ showCompleted, sandbox });
    return res.json({ success: true, total: tasks.length, tasks });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Error listing Google Tasks' });
  }
});

/** POST /api/erica/tasks - Create Google Task for King Amen Ra */
ericaRouter.post('/tasks', async (req, res) => {
  try {
    const {
      action_needed,
      caller_name,
      caller_phone,
      reminder_date,
      reminder_time,
      urgency = 'normal',
      notes = '',
      sandbox = false,
    } = req.body || {};

    if (!action_needed) {
      return res.status(400).json({ error: 'Missing required "action_needed" description' });
    }

    const task = await createGoogleTask(
      {
        title: action_needed,
        notes,
        reminderDate: reminder_date || new Date().toISOString().slice(0, 10),
        reminderTime: reminder_time || '09:00 MST',
        urgency,
        callerName: caller_name,
        callerPhone: caller_phone,
      },
      Boolean(sandbox)
    );

    return res.json({ success: true, task });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Error creating Google Task' });
  }
});

/** POST /api/erica/tasks/:id/complete - Mark Google Task Resolved */
ericaRouter.post('/tasks/:id/complete', async (req, res) => {
  try {
    const taskId = req.params.id;
    const sandbox = req.body?.sandbox === true || req.query.sandbox === 'true';
    const result = await completeGoogleTask(taskId, sandbox);
    return res.json({ success: true, result });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Error completing Google Task' });
  }
});

/** GET /api/erica/calendar/availability - Free-Busy Slot Lookup */
ericaRouter.get('/calendar/availability', async (req, res) => {
  try {
    const rawStart = req.query.start ? new Date(String(req.query.start)) : new Date();
    const rawEnd = req.query.end ? new Date(String(req.query.end)) : new Date(rawStart.getTime() + 4 * 3600000);
    const sandbox = req.query.sandbox === 'true';

    const result = await listCalendarEvents({ start: rawStart, end: rawEnd, sandbox });
    return res.json({ success: true, ...result });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Error querying calendar availability' });
  }
});

/** POST /api/erica/calendar/book - Book Appointment for King Amen Ra */
ericaRouter.post('/calendar/book', async (req, res) => {
  try {
    const {
      title,
      preferred_datetime,
      duration_minutes = 30,
      caller_name,
      caller_phone,
      caller_email,
      notes = '',
      sandbox = false,
    } = req.body || {};

    const toolRes = await executeEricaTool(
      'calendar_book_appointment',
      {
        title,
        preferred_datetime,
        duration_minutes,
        caller_name,
        caller_phone,
        caller_email,
        notes,
      },
      { mode: 'inbound', sandbox: Boolean(sandbox) }
    );

    return res.json(toolRes);
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Error booking appointment' });
  }
});

/** POST /api/erica/outbound/trigger - Dispatch Proactive Outbound Check-In */
ericaRouter.post('/outbound/trigger', async (req, res) => {
  try {
    const { caller_name, caller_phone, context = 'Check-in', task_id, sandbox = false } = req.body || {};
    if (!caller_phone) {
      return res.status(400).json({ error: 'Missing required "caller_phone"' });
    }

    const preloaded = await preloadCallerContext(caller_phone, Boolean(sandbox));
    const sessionCtx = {
      mode: 'outbound' as const,
      caller_phone,
      caller_name: caller_name || preloaded.contact?.name || 'Valued Client',
      outbound_context: context,
      task_id,
      is_known_contact: Boolean(preloaded.contact),
      sandbox: Boolean(sandbox),
    };

    const greeting = buildEricaGreeting(sessionCtx);
    return res.json({
      success: true,
      line: ERICA_LINE_DISPLAY,
      caller_phone,
      caller_name: sessionCtx.caller_name,
      greeting,
      preloaded_context: {
        appointments_count: preloaded.upcomingAppointments.length,
        open_tasks_count: preloaded.openTasks.length,
      },
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Error triggering outbound check-in' });
  }
});

/** GET /api/erica/hourly-report - Latest Telemetry, Scorecard & Audit Logs */
ericaRouter.get('/hourly-report', async (_req, res) => {
  try {
    const status = getEricaManagerStatus();
    let recentLogLines: string[] = [];

    if (existsSync(LOG_FILE)) {
      const content = readFileSync(LOG_FILE, 'utf8');
      recentLogLines = content
        .trim()
        .split('\n')
        .slice(-25)
        .reverse();
    }

    return res.json({
      success: true,
      active_config: status.config,
      is_running: status.isRunning,
      latest_cycle_report: status.lastReport,
      recent_audit_log: recentLogLines,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Error reading hourly report' });
  }
});

/** POST /api/erica/hourly-loop/trigger - On-Demand Trigger of Hourly Optimization Cycle */
ericaRouter.post('/hourly-loop/trigger', async (_req, res) => {
  try {
    const report = await runEricaHourlyOptimizationLoop();
    return res.json({ success: true, report });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Error running optimization cycle' });
  }
});
