// Import: raw exports → one record per real meeting, with type, access, customer link.
// Rules do the work; AI (Haiku 5.5) only adds suggestions for the organizer and short summaries.
//   node scripts/ingest.mjs            rules + AI (if the API is connected)
//   node scripts/ingest.mjs --no-ai    rules only
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, readJson, empById, accounts, accountById, requisitions, reqById, candidates } from '../lib/world.mjs';
import { loadRecordings } from '../lib/sources.mjs';
import { comparePairs, cluster, mergeGroup, classify, mentions, KIND_LABEL } from '../lib/build.mjs';
import { cachedCallJson, checkConnection } from '../lib/ai.mjs';

const noAi = process.argv.includes('--no-ai');
const t0 = Date.now();
const recs = loadRecordings(path.join(ROOT, 'data/raw'));
const answersFile = path.join(ROOT, 'data/organizer-answers.json');
const organizerAnswers = fs.existsSync(answersFile) ? readJson('data/organizer-answers.json') : [];

const pairs = comparePairs(recs);
const { groups, why, questions: dupQuestions } = cluster(recs, pairs, organizerAnswers);
const meetings = groups.map((g) => mergeGroup(g, why)).sort((a, b) => a.start - b.start);

const iso = (ms) => new Date(ms).toISOString();
meetings.forEach((m, i) => {
  m.id = `m${String(i + 1).padStart(2, '0')}`;
  Object.assign(m, classify(m));
  m.mentions = mentions(m);
  m.lines = m.lines.map((l, k) => ({
    id: `${m.id}.${k + 1}`,
    t: Math.max(0, Math.round((l.abs - m.start) / 1000)),
    speaker: l.ident.type === 'unknown' ? l.label : l.ident.name,
    org: l.ident.org || null,
    person: l.ident.key || null,
    text: l.text,
    from: l.from,
  }));
  m.participants = m.participants.map((p) => ({
    name: p.ident.type === 'unknown' ? p.label : p.ident.name,
    label: p.label, email: p.ident.email || null, type: p.ident.type, key: p.ident.key,
    emp: p.ident.type === 'employee' ? p.ident.id : null,
    org: p.ident.org || null, role: p.ident.role || null, account: p.ident.account || null, how: p.ident.how, tools: p.tools,
  }));
  m.startIso = iso(m.start);
  m.endIso = iso(m.end);
});

// Questions for organizers: meetings rules could not place, and unsure duplicates.
const questions = [];
for (const m of meetings) {
  if (m.kind === 'unresolved' && !m.ownerOnly) {
    questions.push({ id: `q-${m.id}`, type: 'link', meetingId: m.id, askTo: m.owners[0], unknown: m.unknown, suggestion: null });
  }
}
for (const q of dupQuestions) questions.push({ id: `q-dup-${q.recordings.join('-')}`, ...q });

// ---- AI: suggestions and summaries (Haiku 5.5, low effort), cached ----
let ai = { ran: false, note: 'Skipped (--no-ai)', suggestions: 0, summaries: 0, failed: 0 };
if (!noAi) {
  const st = await checkConnection();
  if (!st.connected) ai.note = `Skipped: model not connected (${st.error})`;
  else {
    ai = { ran: true, note: 'Haiku 5.5, low effort', suggestions: 0, summaries: 0, failed: 0 };
    const transcriptText = (m, max = 60) => m.lines.slice(0, max).map((l) => `[${l.id}] ${l.speaker}${l.org ? ` (${l.org})` : ''}: ${l.text}`).join('\n');
    const peopleText = (m) => m.participants.map((p) => `- ${p.name}${p.org ? `, ${p.org}` : ''}${p.email ? ` <${p.email}>` : ''} — ${p.how}`).join('\n');

    for (const q of questions.filter((x) => x.type === 'link')) {
      const m = meetings.find((x) => x.id === q.meetingId);
      const schema = {
        type: 'object', additionalProperties: false,
        required: ['kind', 'account_id', 'requisition_id', 'person_guess', 'confidence', 'line_id', 'quote', 'reason'],
        properties: {
          kind: { type: 'string', enum: ['customer', 'interview', 'internal', 'unknown'] },
          account_id: { type: 'string', enum: [...accounts.map((a) => a.id), ''] },
          requisition_id: { type: 'string', enum: [...requisitions.map((r) => r.id), ''] },
          person_guess: { type: 'string' },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          line_id: { type: 'string' },
          quote: { type: 'string' },
          reason: { type: 'string' },
        },
      };
      try {
        const r = await cachedCallJson({
          tier: 'haiku', effort: 'low', schema,
          system: 'You help file meeting recordings at Quillfield, a software company. Rules could not identify some people in this meeting, so its type is unknown. Suggest the most likely type using only the transcript. A person will confirm your suggestion; you never decide. kind "customer" needs account_id from the CRM list; kind "interview" needs requisition_id from the jobs list; otherwise leave them empty. quote: copy 5-20 words exactly from one line that is your best evidence, and give that line id. reason: under 15 words. person_guess: who the unidentified person probably is, under 8 words, or empty.',
          user: `Meeting title: ${m.title}\nDate: ${m.startIso.slice(0, 10)}\nPeople:\n${peopleText(m)}\n\nCRM accounts:\n${accounts.map((a) => `- ${a.id}: ${a.name} (${a.domains.join(', ')})`).join('\n')}\n\nOpen jobs:\n${requisitions.map((r) => `- ${r.id}: ${r.title}; candidates: ${candidates.filter((c) => c.requisition === r.id).map((c) => c.name).join(', ')}`).join('\n')}\n\nTranscript:\n${transcriptText(m, 40)}`,
        });
        const d = r.data;
        const line = m.lines.find((l) => l.id === d.line_id);
        const n = (s) => s.replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
        const verified = !!line && n(line.text).includes(n(d.quote));
        if (verified && d.kind !== 'unknown') {
          q.suggestion = {
            kind: d.kind, account: d.account_id || null, requisition: d.requisition_id || null, personGuess: d.person_guess,
            confidence: d.confidence, lineId: d.line_id, quote: d.quote, reason: d.reason, by: r.label,
          };
          ai.suggestions++;
        } else ai.failed++;
      } catch (e) { ai.failed++; console.warn(`Suggestion for ${m.id} failed: ${e.message}`); }
    }

    const summarySchema = { type: 'object', additionalProperties: false, required: ['summary'], properties: { summary: { type: 'string' } } };
    const queue = [...meetings];
    async function worker() {
      while (queue.length) {
        const m = queue.shift();
        try {
          const r = await cachedCallJson({
            tier: 'haiku', effort: 'low', schema: summarySchema,
            system: 'Summarize a meeting for a colleague in one or two short sentences, at most 35 words: what it was about and what was decided or asked. Plain words. Only facts from the transcript. No names of people who are not in it.',
            user: `Title: ${m.title}\nDate: ${m.startIso.slice(0, 10)}\nTranscript:\n${transcriptText(m)}`,
          });
          m.summary = r.data.summary; ai.summaries++;
        } catch (e) { ai.failed++; console.warn(`Summary for ${m.id} failed: ${e.message}`); }
      }
    }
    await Promise.all([1, 2, 3, 4, 5].map(worker));
  }
}

// ---- report ----
const byTool = {};
for (const r of recs) byTool[r.tool] = (byTool[r.tool] || 0) + 1;
const kinds = {};
for (const m of meetings) kinds[m.kind] = (kinds[m.kind] || 0) + 1;
const appearances = meetings.flatMap((m) => m.participants);
const report = {
  recordings: recs.length, byTool, meetings: meetings.length,
  duplicates: {
    merged: meetings.filter((m) => m.sources.length > 1).length,
    byRules: meetings.filter((m) => m.sources.length > 1 && !/organizer confirmed/i.test(m.dedup || '')).length,
    byOrganizer: meetings.filter((m) => /organizer confirmed/i.test(m.dedup || '')).length,
  },
  kinds,
  people: {
    appearances: appearances.length,
    identifiedByRules: appearances.filter((p) => p.type !== 'unknown').length,
    unnamed: [...new Set(appearances.filter((p) => p.type === 'unknown').map((p) => p.name))],
  },
  questions: questions.length,
  ai,
  ms: Date.now() - t0,
};

const out = { generatedAt: new Date().toISOString(), meetings, questions, report };
fs.writeFileSync(path.join(ROOT, 'data/memory.json'), JSON.stringify(out, null, 1));

// human-readable table
const d = (ms) => new Date(ms).toISOString().slice(0, 10);
const rows = meetings.map((m) => `| ${m.id} | ${d(m.start)} | ${m.title} | ${KIND_LABEL[m.kind]}${m.customer ? `: ${accountById[m.customer].name}` : ''}${m.requisition ? `: ${reqById[m.requisition].title}` : ''} | ${m.sources.map((s) => s.tool).join(' + ')} | ${m.rule}${m.dedup ? `. Duplicates: ${m.dedup}` : ''} |`);
fs.writeFileSync(path.join(ROOT, 'data/import-report.md'), `# Import report\n\n${recs.length} recordings (${Object.entries(byTool).map(([k, v]) => `${k} ${v}`).join(', ')}) → ${meetings.length} meetings. Duplicates merged: ${report.duplicates.merged} (${report.duplicates.byOrganizer} confirmed by the organizer). People identified by rules: ${report.people.identifiedByRules} of ${report.people.appearances}. Questions for organizers: ${questions.length}. AI: ${ai.note}${ai.ran ? ` — ${ai.suggestions} suggestions, ${ai.summaries} summaries, ${ai.failed} failed` : ''}.\n\n| Id | Date | Title | Type | Recordings | Why |\n|---|---|---|---|---|---|\n${rows.join('\n')}\n`);

console.log(`Import: ${recs.length} recordings → ${meetings.length} meetings in ${report.ms} ms`);
console.log(`Types: ${Object.entries(kinds).map(([k, v]) => `${k} ${v}`).join(', ')}`);
console.log(`Duplicates merged: ${report.duplicates.merged}; questions for organizers: ${questions.length}`);
console.log(`AI: ${ai.note}${ai.ran ? ` — ${ai.suggestions} suggestions, ${ai.summaries} summaries, ${ai.failed} failed` : ''}`);
