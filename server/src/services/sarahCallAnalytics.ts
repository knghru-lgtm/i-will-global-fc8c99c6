import { GoogleGenAI } from '@google/genai';
import { config, isAIEnabled } from '../config.ts';
import { q, one, insert, update } from '../db/index.ts';
import { publish } from '../realtime.ts';
import { randomUUID } from 'node:crypto';

export interface SarahCallAnalysisResult {
  summary: string;
  sentiment: 'Hot / Ready to Enroll' | 'Warm / Interested' | 'Neutral / Inquiring' | 'Skeptical / Needs Reassurance' | 'Do Not Call';
  sentimentScore: number; // 1 to 5
  keyTopics: string[];
  recommendedNextAction: string;
  priority: 'high' | 'normal' | 'low';
  leadScoreDelta: number;
}

/**
 * Robust heuristic classifier for Sarah calls (offline/circuit-breaker fallback).
 */
export function classifySarahCallHeuristic(text: string, context: { mode?: string; productInterest?: string; hadAppointment?: boolean; hadTransfer?: boolean }): SarahCallAnalysisResult {
  const clean = String(text || '').toLowerCase();

  const isDnc = /stop calling|remove me|take me off|do not call|don't call|sue you|attorney|lawyer/i.test(clean);
  const isHot = context.hadAppointment || context.hadTransfer || /enroll|sign up|ready to buy|switch plan|send the paperwork|quote me|transfer me|book it/i.test(clean);
  const isWarm = /interested|tell me more|what are the rates|living benefits|giveback|turning 65|medicare advantage|plan g|part b|part d|supplement/i.test(clean);
  const isSkeptical = /scam|is this the government|how did you get my number|why are you calling|are you selling|not sure/i.test(clean);

  let sentiment: SarahCallAnalysisResult['sentiment'] = 'Neutral / Inquiring';
  let sentimentScore = 3;
  let priority: SarahCallAnalysisResult['priority'] = 'normal';
  let leadScoreDelta = 5;

  if (isDnc) {
    sentiment = 'Do Not Call';
    sentimentScore = 1;
    priority = 'low';
    leadScoreDelta = -50;
  } else if (isHot) {
    sentiment = 'Hot / Ready to Enroll';
    sentimentScore = 5;
    priority = 'high';
    leadScoreDelta = 25;
  } else if (isWarm) {
    sentiment = 'Warm / Interested';
    sentimentScore = 4;
    priority = 'high';
    leadScoreDelta = 15;
  } else if (isSkeptical) {
    sentiment = 'Skeptical / Needs Reassurance';
    sentimentScore = 2;
    priority = 'normal';
    leadScoreDelta = 0;
  }

  const topics: string[] = [];
  if (/medicare|part a|part b|part d|plan g|advantage|supplement/i.test(clean)) topics.push('2027 Medicare Plans');
  if (/giveback|rebate/i.test(clean)) topics.push('Part B Giveback');
  if (/life insurance|whole life|term life|final expense|iul/i.test(clean)) topics.push('Life Insurance & IUL');
  if (/annuity|401k|ira|rollover/i.test(clean)) topics.push('Fixed Indexed Annuity & Rollover');
  if (/health insurance|aca|obamacare|family health/i.test(clean)) topics.push('ACA Individual & Family');
  if (/group|employee|small business/i.test(clean)) topics.push('Corporate Group Health');
  if (/dental|vision|hearing/i.test(clean)) topics.push('Dental / Vision / Hearing');
  if (context.productInterest && !topics.includes(context.productInterest)) topics.push(context.productInterest);
  if (!topics.length) topics.push('General Insurance Inquiry');

  let recommendedNextAction = 'Conduct standard licensed agent follow-up call within 24 hours.';
  if (isDnc) {
    recommendedNextAction = 'Mark lead as DNC and remove from all active dialer pools immediately.';
  } else if (context.hadAppointment) {
    recommendedNextAction = 'Prepare customized carrier comparison and send appointment confirmation text/email.';
  } else if (context.hadTransfer) {
    recommendedNextAction = 'Licensed Advisor review notes from Sarah whisper briefing and finalize enrollment.';
  } else if (isWarm) {
    recommendedNextAction = 'Send 2027 Medicare plan comparison and schedule 30-minute phone consultation.';
  } else if (isSkeptical) {
    recommendedNextAction = 'Send official IWG Fiduciary credentials and CMS disclaimer letter before next outreach.';
  }

  const summary = `Caller discussed ${topics.join(', ')}. Outcome: ${sentiment}. Recommended action: ${recommendedNextAction}`;

  return {
    summary,
    sentiment,
    sentimentScore,
    keyTopics: topics,
    recommendedNextAction,
    priority,
    leadScoreDelta,
  };
}

/**
 * Analyzes any completed Sarah call using Gemini 3.8 Flash, updates the CRM lead & activities,
 * and broadcasts real-time intelligence over Server-Sent Events.
 */
export async function analyzeSarahCallAndPersist(params: {
  leadId?: string | null;
  callId?: string;
  callerName?: string;
  callerPhone?: string;
  conversationText: string;
  mode?: 'inbound' | 'outbound';
  productInterest?: string;
  hadAppointment?: boolean;
  hadTransfer?: boolean;
}): Promise<SarahCallAnalysisResult> {
  const { conversationText, leadId, callerName, callerPhone, mode = 'inbound' } = params;

  let result: SarahCallAnalysisResult = classifySarahCallHeuristic(conversationText, {
    mode,
    productInterest: params.productInterest,
    hadAppointment: params.hadAppointment,
    hadTransfer: params.hadTransfer,
  });

  // Attempt live Gemini analysis if enabled and funded
  if (isAIEnabled() && conversationText.length > 20) {
    try {
      const ai = new GoogleGenAI({ apiKey: config.gemini.apiKey });
      const prompt = `You are the Executive QA & Sales Intelligence Director for I Will Global (IWG) Insurance and Financial Services.
Analyze the following Sarah Voice AI call transcript and extract structured CRM intelligence.

Transcript:
"""
${conversationText}
"""

Context:
- Caller Name: ${callerName || 'Unknown Prospect'}
- Caller Phone: ${callerPhone || 'Unknown'}
- Call Mode: ${mode}
- Appointment Booked: ${Boolean(params.hadAppointment)}
- Warm Transfer Executed: ${Boolean(params.hadTransfer)}

Respond strictly in valid JSON with these exact keys:
{
  "summary": "1-2 sentence executive recap of what prospect wanted and what Sarah did",
  "sentiment": "Hot / Ready to Enroll" | "Warm / Interested" | "Neutral / Inquiring" | "Skeptical / Needs Reassurance" | "Do Not Call",
  "sentimentScore": number (1 to 5),
  "keyTopics": ["topic1", "topic2"],
  "recommendedNextAction": "actionable next step for licensed agent King Amen Ra or team",
  "priority": "high" | "normal" | "low",
  "leadScoreDelta": number (-50 to +30)
}`;

      const resp = await ai.models.generateContent({
        model: config.gemini.model || 'gemini-3.8-flash',
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        config: { temperature: 0.2, responseMimeType: 'application/json' },
      });

      const parsed = JSON.parse(resp.text || '{}');
      if (parsed.summary && parsed.sentiment) {
        result = {
          summary: String(parsed.summary),
          sentiment: parsed.sentiment,
          sentimentScore: Number(parsed.sentimentScore) || 3,
          keyTopics: Array.isArray(parsed.keyTopics) ? parsed.keyTopics : result.keyTopics,
          recommendedNextAction: String(parsed.recommendedNextAction || result.recommendedNextAction),
          priority: parsed.priority === 'high' || parsed.priority === 'low' ? parsed.priority : 'normal',
          leadScoreDelta: Number(parsed.leadScoreDelta) || result.leadScoreDelta,
        };
      }
    } catch {
      // Fallback already assigned via classifySarahCallHeuristic
    }
  }

  // Persist to CRM Database
  const activityId = `act_ai_${Date.now()}_${randomUUID().slice(0, 6)}`;
  try {
    let targetLeadId = leadId;
    if (!targetLeadId && callerPhone) {
      const digits = callerPhone.replace(/\D/g, '').slice(-10);
      if (digits.length === 10) {
        const matched = await one<{ id: string }>(
          `SELECT id FROM leads WHERE replace(replace(replace(replace(phone, ' ', ''), '-', ''), '(', ''), ')', '') LIKE '%' || $1 LIMIT 1`,
          [digits]
        );
        if (matched) {
          targetLeadId = matched.id;
        }
      }
    }

    await insert('activities', {
      id: activityId,
      type: 'ai_analysis',
      subject: `✨ Sarah AI Call Intelligence: ${result.sentiment}`,
      body: `${result.summary}\n\n• Key Topics: ${result.keyTopics.join(', ')}\n• Recommended Next Action: ${result.recommendedNextAction}\n• Priority: ${result.priority.toUpperCase()}`,
      related_type: targetLeadId ? 'lead' : undefined,
      related_id: targetLeadId || undefined,
      user_id: 'u_sarah_ai',
      status: 'Completed',
      completed: true,
      ai_summary: result.summary,
      meta: {
        sentiment: result.sentiment,
        sentimentScore: result.sentimentScore,
        keyTopics: result.keyTopics,
        recommendedNextAction: result.recommendedNextAction,
        priority: result.priority,
        leadScoreDelta: result.leadScoreDelta,
        callerPhone,
        callerName,
        mode,
      },
    });

    if (targetLeadId) {
      const existingLead = await one<{ score: number; notes: string }>(
        'SELECT score, notes FROM leads WHERE id=$1',
        [targetLeadId]
      );
      if (existingLead) {
        const newScore = Math.max(0, Math.min(100, (existingLead.score || 0) + result.leadScoreDelta));
        const appendNote = `\n[${new Date().toLocaleDateString('en-US', { timeZone: 'America/Phoenix' })} Sarah AI Analysis]: ${result.sentiment} — ${result.summary} Next Step: ${result.recommendedNextAction}`;
        const newNotes = ((existingLead.notes || '') + appendNote).slice(-3000);

        await q(
          `UPDATE leads SET score = $1, score_reason = $2, notes = $3, updated_at = now() WHERE id = $4`,
          [newScore, `Sarah AI: ${result.sentiment}`, newNotes, targetLeadId]
        );
      }
    }
  } catch (err: any) {
    console.error('[Sarah Analytics DB Error]', err?.message || err);
  }

  // Broadcast real-time event to connected agent dashboards
  try {
    publish('inbox', 'sarah_call_analyzed', {
      activity_id: activityId,
      lead_id: leadId || null,
      caller_name: callerName || 'Medicare Prospect',
      caller_phone: callerPhone || '',
      summary: result.summary,
      sentiment: result.sentiment,
      sentiment_score: result.sentimentScore,
      priority: result.priority,
      recommended_action: result.recommendedNextAction,
      timestamp: new Date().toISOString(),
    });
  } catch {}

  return result;
}
