/**
 * SARAH REALTIME SUPERVISOR (src/audio/sarahRealtimeSupervisor.ts)
 *
 * Monitors live Gemini / Sarah utterances in real time and enforces strict
 * Post-Enrollment ("Complimentary Plan & Benefit Reviews") guardrails.
 * Immediately whispers a corrective instruction or sanitizes any forbidden phrase.
 */

export const FORBIDDEN_POST_ENROLLMENT_REGEX =
  /\bAEP\b|Annual Enrollment Period|December 7\s+deadline|Open Enrollment\s+rush/i;

export interface SupervisorAuditResult {
  compliant: boolean;
  violation?: string;
  whisperCorrection?: string;
  sanitizedText: string;
}

export class SarahRealtimeSupervisor {
  public static inspectUtterance(text: string): SupervisorAuditResult {
    const raw = String(text || '');
    const match = raw.match(FORBIDDEN_POST_ENROLLMENT_REGEX);
    if (!match) {
      return { compliant: true, sanitizedText: raw };
    }

    const sanitizedText = raw
      .replace(/\bAEP\b/gi, 'complimentary plan review')
      .replace(/Annual Enrollment Period/gi, 'complimentary plan and benefit review')
      .replace(/December 7\s+deadline/gi, 'year-round benefit review')
      .replace(/Open Enrollment\s+rush/gi, 'busy enrollment season');

    return {
      compliant: false,
      violation: `Forbidden expired-window phrase detected: "${match[0]}"`,
      whisperCorrection:
        'SUPERVISOR WHISPER CORRECTION: Do NOT mention expired enrollment deadlines. Immediately pivot smoothly to our Complimentary Plan & Benefit Review—verifying doctors, activating extra benefits, and comparing 104+ carriers with zero pressure.',
      sanitizedText,
    };
  }
}
