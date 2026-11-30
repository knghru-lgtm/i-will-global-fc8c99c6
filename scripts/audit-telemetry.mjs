import { q } from '../server/src/db/index.ts';

async function audit() {
  console.log('=== STAGE 1: PRODUCTION TELEMETRY & TRANSCRIPT AUDIT ===\n');

  const totalCallsRes = await q("SELECT count(*) as count FROM activities WHERE type = 'call'");
  console.log("Total calls (activities type='call') in DB:", totalCallsRes[0]?.count);

  const calls = await q("SELECT id, direction, phone, status, duration_sec, disposition, ai_summary, meta, created_at FROM activities WHERE type = 'call' ORDER BY created_at DESC LIMIT 15");
  console.log('\n--- Recent Calls (up to 15) ---');
  for (const c of calls) {
    console.log(`[${c.created_at}] ID: ${c.id} | Dir: ${c.direction} | Phone: ${c.phone} | Status: ${c.status} | Disp: ${c.disposition} | Duration: ${c.duration_sec}s`);
    if (c.ai_summary) console.log(`  AI Summary: ${c.ai_summary}`);
    if (c.meta && Object.keys(c.meta).length > 0) console.log(`  Meta:`, JSON.stringify(c.meta));
  }

  const aiActivities = await q("SELECT id, subject, ai_summary, meta, created_at FROM activities WHERE type = 'ai_analysis' ORDER BY created_at DESC LIMIT 10");
  console.log('\n--- Recent AI Call Intelligence Activities (up to 10) ---');
  for (const a of aiActivities) {
    console.log(`[${a.created_at}] ID: ${a.id} | Subject: ${a.subject}`);
    console.log(`  Summary: ${a.ai_summary}`);
    console.log(`  Meta:`, JSON.stringify(a.meta));
  }

  const appts = await q("SELECT id, subject, assigned_to, status, due_at, end_at, meta, created_at FROM activities WHERE type = 'event' ORDER BY created_at DESC LIMIT 10");
  console.log('\n--- Recent Appointments (activities type=\'event\') (up to 10) ---');
  for (const ap of appts) {
    console.log(`[${ap.created_at}] ID: ${ap.id} | Subject: ${ap.subject} | Status: ${ap.status} | Due: ${ap.due_at} | Agent: ${ap.assigned_to}`);
    if (ap.meta && Object.keys(ap.meta).length > 0) console.log(`  Meta:`, JSON.stringify(ap.meta));
  }

  const leads = await q('SELECT id, first_name, last_name, phone, score, score_reason, status, updated_at FROM leads ORDER BY updated_at DESC LIMIT 10');
  console.log('\n--- Recent Updated Leads (up to 10) ---');
  for (const l of leads) {
    console.log(`[${l.updated_at}] ID: ${l.id} | Name: ${l.first_name} ${l.last_name} | Score: ${l.score} (${l.score_reason}) | Status: ${l.status}`);
  }
}

audit().then(() => process.exit(0)).catch(err => {
  console.error(err);
  process.exit(1);
});
