// Score the import against the ground truth (data/source). Only this script reads the truth.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, readJson } from '../lib/world.mjs';

const mem = readJson('data/memory.json');
const truthByRid = readJson('data/source/recordings-truth.json');
const spec = readJson('data/source/meetings.json').meetings;

const memByTruth = new Map();
const problems = [];
for (const m of mem.meetings) {
  const ids = [...new Set(m.sources.map((s) => truthByRid[s.rid]))];
  if (ids.length > 1) problems.push(`${m.id} "${m.title}" merges different meetings: ${ids.join(', ')}`);
  for (const id of ids) {
    if (memByTruth.has(id)) problems.push(`${id} is split into ${memByTruth.get(id).id} and ${m.id}`);
    memByTruth.set(id, m);
  }
}

let found = 0; let typesRight = 0; let waiting = 0; let custTotal = 0; let custRight = 0; let reqTotal = 0; let reqRight = 0;
for (const t of spec) {
  const m = memByTruth.get(t.id);
  if (!m) { problems.push(`${t.id} "${t.title}" not found`); continue; }
  const ids = new Set(m.sources.map((s) => truthByRid[s.rid]));
  if (ids.size === 1) found++;
  const tr = t.truth;
  if (tr.needsOrganizer) {
    const q = mem.questions.find((x) => x.meetingId === m.id);
    const s = q?.suggestion;
    const ok = m.kind === 'unresolved' && (!s || (tr.kind === 'customer' ? s.account === tr.customer : s.requisition === tr.requisition));
    if (ok) { waiting++; typesRight++; } else problems.push(`${t.id} should wait for the organizer with the right suggestion; got ${m.kind} / ${JSON.stringify(s)}`);
    continue;
  }
  if (m.kind === tr.kind && (tr.kind !== 'unresolved' || m.ownerOnly === !!tr.ownerOnly)) typesRight++;
  else problems.push(`${t.id} "${t.title}": type ${m.kind}, expected ${tr.kind}`);
  if (tr.kind === 'customer') { custTotal++; if (m.customer === tr.customer) custRight++; else problems.push(`${t.id}: customer ${m.customer}, expected ${tr.customer}`); }
  if (tr.kind === 'interview') { reqTotal++; if (m.requisition === tr.requisition) reqRight++; else problems.push(`${t.id}: job ${m.requisition}, expected ${tr.requisition}`); }
}

const out = {
  meetings: `${found} of ${spec.length} found`,
  types: `${typesRight} of ${spec.length} right${waiting ? ` (${waiting} wait for the organizer)` : ''}`,
  customers: `${custRight} of ${custTotal} right`,
  jobs: `${reqRight} of ${reqTotal} right`,
  problems,
};
fs.writeFileSync(path.join(ROOT, 'data/check.json'), JSON.stringify(out, null, 2));
console.log(`Check vs truth — meetings: ${out.meetings}; types: ${out.types}; customers: ${out.customers}; jobs: ${out.jobs}`);
if (problems.length) { console.log('Problems:'); for (const p of problems) console.log(`- ${p}`); process.exitCode = 1; }
