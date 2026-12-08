// Tiny fake of the API (access rules + inbox only) to smoke-test scripts/eval.mjs.
// Usage: node tests/fake-server.mjs [port=4399] [--bug]   then: BASE=http://localhost:4399 TRUTH=tests/.fake-truth.json node scripts/eval.mjs --no-model
import http from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rj = (p) => JSON.parse(readFileSync(resolve(ROOT, p), 'utf8'));
const port = Number(process.argv[2] && /^\d+$/.test(process.argv[2]) ? process.argv[2] : 4399);
if (port === 4350) throw new Error('refusing port 4350');
const BUG = process.argv.includes('--bug');
const M = rj('data/source/meetings.json').meetings, E = rj('data/world/employees.json').employees, A = rj('data/world/ats.json');
const team = Object.fromEntries(E.map((e) => [e.id, e.team]));
writeFileSync(resolve(ROOT, 'tests/.fake-truth.json'), JSON.stringify(Object.fromEntries(M.map((m) => ['rec_' + m.id, m.id]))));
let confirmed = new Set();
const vis = (m, emp) => {
  const t = m.truth, owner = m.recordings[0].owner, ep = m.people.filter((p) => p.emp).map((p) => p.emp);
  if (t.needsOrganizer && !confirmed.has(m.id)) return emp === owner;
  if (t.ownerOnly) return emp === owner;
  if (BUG && m.id === 'M12' && emp === 'tom') return true;
  switch (t.kind) { case 'company': return true; case 'internal': case 'exec_1on1': return ep.includes(emp);
    case 'customer': return ep.includes(emp) || ['sales', 'cs'].includes(team[emp]);
    case 'interview': return A.requisitions.find((r) => r.id === t.requisition).hiringTeam.includes(emp); }
};
const send = (res, s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); let body = '';
  for await (const c of req) body += c; body = body ? JSON.parse(body) : {};
  const p = u.pathname, as = u.searchParams.get('as') || body.as;
  if (p === '/api/personas') return send(res, 200, { today: '2026-12-07', model: { connected: false }, personas: [] });
  if (p === '/api/reset') { confirmed = new Set(); return send(res, 200, { ok: true }); }
  if (p === '/api/_test/meetings') return send(res, 200, M.map((m) => ({ id: 'm' + m.id.slice(1), title: m.title, recordings: ['rec_' + m.id] })));
  if (p.startsWith('/api/meeting/')) { const m = M.find((x) => 'm' + x.id.slice(1) === p.split('/').pop()); return m && vis(m, as) ? send(res, 200, { id: 'm' + m.id.slice(1), lines: [] }) : send(res, 404, { error: 'not_found' }); }
  if (p === '/api/inbox') return send(res, 200, { items: M.filter((m) => m.truth.needsOrganizer && m.recordings[0].owner === as).map((m) => ({ id: 'q-' + m.id, type: 'question', status: confirmed.has(m.id) ? 'answered' : 'pending', meeting: { id: 'm' + m.id.slice(1) } })) });
  if (p === '/api/inbox/answer') { const id = body.id.slice(2); confirmed.add(id); return send(res, 200, { item: { id: body.id, status: 'answered' }, toast: 'ok' }); }
  send(res, 404, { error: 'not_found' });
}).listen(port, () => console.log('fake server on', port));
