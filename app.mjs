// Meeting memory: the request handler behind both ways to run it.
//   Local:  node server.mjs — static files from public/ + the JSON API in CONTRACT.md, one shared demo state in data/state.json.
//   Hosted: Vercel calls this handler for /api/* (api/index.js). Every browser gets its own demo state in a signed
//           cookie (lib/session.mjs), the usage log goes to the platform log, and questions are rate-limited.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, readJson, empById } from './lib/world.mjs';
import * as store from './lib/store.mjs';
import { readState, stateCookie } from './lib/session.mjs';
import { ask, confirmShare, cancelShare, TODAY } from './lib/ask.mjs';
import { status, checkConnection, usageScope, costOf } from './lib/ai.mjs';

export const HOSTED = !!process.env.VERCEL || process.env.MM_HOSTED === '1';
const TEST = process.env.MM_TEST === '1';
const PORT = process.env.PORT ? Number(process.env.PORT) : null;
const PUBLIC = path.join(ROOT, 'public');
store.load();

const PERSONAS = [
  { id: 'maria', role: 'Sales', greeting: 'Hi Maria. Ask me about any meeting you can see: customer calls, meetings you joined, all-hands.',
    suggestions: ['What did Acme say about pricing since 2024?', 'What does Kestrel Bank need before they buy more?', 'Summarize my last call with Novatek Retail'] },
  { id: 'oliver', role: 'VP Sales', greeting: 'Hi Oliver. Ask about any meeting you can see, or ask me to share one with a colleague.',
    suggestions: ['Share the Acme discount approval meeting with Maria', 'How did Acme’s position on price change over time?', 'What did Kestrel Bank say about data residency?'] },
  { id: 'tom', role: 'Recruiter', greeting: 'Hi Tom. Ask about interviews for the jobs you hire for, or any meeting you can see.',
    suggestions: ['What salary did Chris Doyle ask for?', 'Which candidates know our customers from the inside?', 'Summarize the Felix Wagner debrief'] },
  { id: 'helen', role: 'CEO', greeting: 'Hi Helen. Ask about your meetings and all-hands. Your 1:1s stay between you and the other person.',
    suggestions: ['What did Rachel and I talk about in August 2025?', 'What did Martin from Acme ask for?', 'What did we tell the company about prices this year?'] },
];
// Usage log: what happened, never what was asked (no question text is stored).
const USAGE = path.join(ROOT, 'data/usage.jsonl');
function logUse(e) {
  const row = JSON.stringify({ at: new Date().toISOString(), port: PORT, team: empById[e.as]?.team, ...e });
  if (HOSTED) console.log(`usage ${row}`); // the hosted file system is read-only; the platform keeps the log
  else fs.appendFileSync(USAGE, `${row}\n`);
}

// Hosted only: every question costs money, so one address gets a fair share and one server instance has a ceiling.
// The hard cap is the spend limit on the API key.
const LIMITS = [
  { per: 'address', windowMs: 10 * 60e3, max: 20, text: 'This demo takes up to 20 questions per 10 minutes from one place. Please try again in a few minutes.' },
  { per: 'address', windowMs: 24 * 3600e3, max: 150, text: 'This demo takes up to 150 questions a day from one place. Please come back tomorrow.' },
  { per: 'server', windowMs: 3600e3, max: 400, text: 'The demo is busy right now. Please try again later.' },
];
const hits = new Map(); // key -> times of recent questions
function overLimit(req) {
  if (!HOSTED || TEST) return null;
  const now = Date.now();
  const address = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
  const keys = { address: `a:${address}`, server: 'server' };
  for (const [k, times] of hits) { const keep = times.filter((t) => now - t < 24 * 3600e3); if (keep.length) hits.set(k, keep); else hits.delete(k); }
  for (const l of LIMITS) if ((hits.get(keys[l.per]) || []).filter((t) => now - t < l.windowMs).length >= l.max) return l;
  for (const k of Object.values(keys)) hits.set(k, [...(hits.get(k) || []), now]);
  return null;
}
function usageSummary() {
  const rows = fs.existsSync(USAGE) ? fs.readFileSync(USAGE, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const asks = rows.filter((r) => r.event === 'ask' && r.kind === 'answer');
  const ms = asks.map((r) => r.ms).filter(Boolean).sort((a, b) => a - b);
  const byModel = {}; for (const r of asks) if (r.model) byModel[r.model] = (byModel[r.model] || 0) + 1;
  return {
    questions: asks.length, people: new Set(asks.map((r) => r.as)).size,
    foundRate: asks.length ? Math.round((100 * asks.filter((r) => r.found).length) / asks.length) : null,
    medianMs: ms.length ? ms[Math.floor(ms.length / 2)] : null, byModel,
    shares: rows.filter((r) => r.event === 'share').length,
  };
}
const initials = (n) => n.split(' ').map((w) => w[0]).join('');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.md': 'text/markdown; charset=utf-8' };

function send(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
// A POST body is empty or a JSON object. Anything else gets a 400, never a crash.
class BadRequest extends Error {}
const isJson = (req) => /^application\/json\b/i.test(String(req.headers['content-type'] || ''));
async function body(req) {
  let data;
  let pre;
  try { pre = req.body; } catch { throw new BadRequest('invalid JSON'); } // Vercel parses lazily and throws on bad JSON
  if (pre !== undefined) {
    // On Vercel the platform has read the body already.
    if (pre === '' || (Buffer.isBuffer(pre) && !pre.length)) return {};
    if (!isJson(req)) throw new BadRequest('JSON only');
    if (typeof pre === 'string' || Buffer.isBuffer(pre)) {
      try { data = JSON.parse(String(pre)); } catch { throw new BadRequest('invalid JSON'); }
    } else data = pre;
  } else {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (!raw.trim()) return {};
    if (!isJson(req)) throw new BadRequest('JSON only');
    try { data = JSON.parse(raw); } catch { throw new BadRequest('invalid JSON'); }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new BadRequest('expected a JSON object');
  return data;
}
const known = (id) => !!empById[id];

const routes = {
  'GET /api/personas': async () => {
    // Hosted: no long-running server to watch the model, so check when the page loads (at most every 5 minutes).
    if (HOSTED && (!status.checkedAt || Date.now() - status.checkedAt > 5 * 60e3)) await checkConnection();
    return {
    today: TODAY,
    model: { connected: status.connected === true, label: status.connected ? 'Claude via API' : 'Model not connected', error: status.connected ? null : HOSTED ? 'The model is not connected.' : status.error },
    personas: PERSONAS.map((p) => { const e = empById[p.id]; return { id: p.id, name: e.name, title: e.title, role: p.role, initials: initials(e.name), greeting: p.greeting, suggestions: p.suggestions, unread: store.unreadCount(p.id) }; }),
    };
  },
  'GET /api/inbox': (q) => (known(q.as) ? { items: store.inbox(q.as) } : [400, { error: 'unknown person' }]),
  'POST /api/inbox/answer': (q, b) => { const r = known(b.as) && store.answerQuestion(b.as, b.id, b.option); return r || [400, { error: 'bad request' }]; },
  'POST /api/inbox/read': (q, b) => { if (known(b.as)) store.markRead(b.as); return { ok: true }; },
  'POST /api/ask': async (q, b, req) => {
    if (!known(b.as) || !b.message?.trim()) return { kind: 'error', text: 'Empty message.' };
    const limit = overLimit(req);
    if (limit) { logUse({ event: 'limited', as: b.as, per: limit.per }); return { kind: 'message', tone: 'warn', text: limit.text }; }
    const calls = [];
    const out = await usageScope.run(calls, () => ask({ as: b.as, message: b.message.trim().slice(0, 1000) }));
    logUse({ event: 'ask', as: b.as, kind: out.kind, found: out.found ?? null, points: out.points?.length ?? null, model: out.meta?.model ?? null, ms: out.meta?.totalMs ?? null, ...costOf(calls) });
    return out;
  },
  'POST /api/share/confirm': (q, b) => { const out = confirmShare({ as: b.as, token: b.token }); if (out.tone === 'success') logUse({ event: 'share', as: b.as }); return out; },
  'GET /api/usage': () => usageSummary(),
  'POST /api/share/cancel': (q, b) => cancelShare({ as: b.as, token: b.token }),
  'POST /api/reset': () => { store.reset(); return { ok: true }; },
  'GET /api/report': () => {
    const r = store.report();
    // The import report is for whoever runs the import: counts only. Unnamed speaker labels can be part of a name or a phone number.
    if (r.people && Array.isArray(r.people.unnamed)) r.people = { ...r.people, unnamed: r.people.unnamed.length };
    const check = fs.existsSync(path.join(ROOT, 'data/check.json')) ? readJson('data/check.json') : null;
    return { ...r, check: check && { meetings: check.meetings, types: check.types, customers: check.customers, jobs: check.jobs },
      waitingForOrganizer: store.allMeetings().filter((m) => m.kind === 'unresolved' && !m.ownerOnly).map((m) => ({ meeting: m.title, date: m.startIso.slice(0, 10), askTo: empById[m.owners[0]].name })) };
  },
  // Test-only: the answer key for scripts/eval.mjs. Off unless the server is started with MM_TEST=1.
  'GET /api/_test/meetings': () => (TEST ? store.testList() : [404, { error: 'not_found' }]),
};

// Hosted: run the request with this browser's own demo state; if the request changed it, send the new cookie back.
export default async function handler(req, res) {
  if (!HOSTED) return route(req, res);
  const scope = { state: readState(req), dirty: false };
  const writeHead = res.writeHead;
  res.writeHead = function (...args) {
    if (scope.dirty) res.setHeader('set-cookie', stateCookie(scope.state, !!process.env.VERCEL));
    return writeHead.apply(this, args);
  };
  return store.stateScope.run(scope, () => route(req, res));
}

async function route(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost'); // only the path and query are used; the Host header is not trusted
    const q = Object.fromEntries(url.searchParams);
    if (url.pathname.startsWith('/api/')) {
      const mm = url.pathname.match(/^\/api\/meeting\/([\w-]+)$/);
      if (req.method === 'GET' && mm) {
        const m = store.getMeeting(mm[1]);
        // same answer for "doesn't exist" and "you can't see it"
        return m && store.canSee(q.as, m) ? send(res, 200, store.meetingCard(m)) : send(res, 404, { error: 'not_found' });
      }
      const h = routes[`${req.method} ${url.pathname}`];
      if (!h) return send(res, 404, { error: 'not_found' });
      const out = await h(q, req.method === 'POST' ? await body(req) : {}, req);
      return Array.isArray(out) && typeof out[0] === 'number' ? send(res, out[0], out[1]) : send(res, 200, out);
    }
    // mock.js holds the made-up transcripts for UI work without a server (?mock on a static server). The real server never serves it.
    if (/^\/mock\.js$/i.test(url.pathname)) { res.writeHead(404); return res.end('Not found'); }
    // The UI as it was at the hallway test (public/before/, a copy of archive/ui-before-hallway-test/). Same API, same chat history.
    if (url.pathname === '/before') { res.writeHead(302, { location: '/before/' }); return res.end(); }
    let file = path.normalize(path.join(PUBLIC, decodeURIComponent(url.pathname)));
    if (!file.startsWith(PUBLIC + path.sep) && file !== PUBLIC) return send(res, 403, { error: 'forbidden' });
    if (/^mock\.js$/i.test(path.basename(file))) { res.writeHead(404); return res.end('Not found'); }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    if (e instanceof BadRequest || e?.code === 'ERR_INVALID_URL') return send(res, 400, { error: 'bad request' });
    console.error(e);
    send(res, 500, { kind: 'error', text: HOSTED ? 'Something went wrong on the server. Please try again.' : `Server error: ${e.message}` });
  }
}

// Local server: keep checking until the model is connected.
export async function watchModel() {
  await checkConnection();
  console.log(status.connected ? 'Model: connected' : `Model: not connected (${status.error})`);
  if (!status.connected) setTimeout(watchModel, 30000);
}
