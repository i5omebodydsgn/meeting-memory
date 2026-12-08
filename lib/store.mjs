// Meetings as imported + what people changed since (confirmations, shares, notifications).
// Access is computed here, by rules, every time — nothing about access comes from a model.
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ROOT, readJson, empById, employees, accountById, reqById, CUSTOMER_TEAMS, TEAM_LABEL } from './world.mjs';
import { KIND_LABEL } from './build.mjs';

const STATE_FILE = path.join(ROOT, 'data/state.json');
const IMPORT_TIME = '2026-12-07T08:55:00.000Z';

let memory = null;
// What changed since the import. The local server keeps one state for everyone in data/state.json.
// The hosted demo gives every browser its own state (a signed cookie, lib/session.mjs): each request runs
// inside stateScope with that browser's state, so concurrent requests never see each other's.
export const stateScope = new AsyncLocalStorage();
let local = null;
const S = () => stateScope.getStore()?.state ?? local;
export function load() {
  memory = readJson('data/memory.json');
  local = fs.existsSync(STATE_FILE) ? { ...fresh(), ...JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) } : fresh();
}
export const fresh = () => ({ confirmations: {}, grants: [], notifications: {}, seen: {}, pending: {}, seq: 1 });
function save() {
  const scope = stateScope.getStore();
  if (scope) scope.dirty = true;
  else fs.writeFileSync(STATE_FILE, JSON.stringify(local, null, 1));
}
export function reset() {
  const scope = stateScope.getStore();
  if (scope) { scope.state = fresh(); scope.dirty = true; } else { local = fresh(); save(); }
}

// Share requests waiting for "Share" or "Cancel". They live with the rest of the state, so the confirm
// works whichever server instance gets it. Old ones expire.
const PENDING_MS = 30 * 60 * 1000;
export function putPending(token, share) {
  const p = (S().pending ||= {});
  for (const [t, x] of Object.entries(p)) if (Date.now() - x.at > PENDING_MS) delete p[t];
  p[token] = share;
  save();
}
export function getPending(token) {
  const s = S().pending?.[token];
  return s && Date.now() - s.at <= PENDING_MS ? s : null;
}
export function dropPending(token) {
  if (S().pending?.[token]) { delete S().pending[token]; save(); }
}

export const report = () => memory.report;
export const allMeetings = () => memory.meetings.map(effective);
export const getMeeting = (id) => { const m = memory.meetings.find((x) => x.id === id); return m ? effective(m) : null; };
const question = (meetingId) => memory.questions.find((q) => q.meetingId === meetingId);

// A confirmation from the organizer changes the type, and so the access.
function effective(m) {
  const c = S().confirmations[m.id];
  if (!c || c.option === 'none') return m;
  const by = empById[c.by].name;
  const q = question(m.id);
  const via = q?.suggestion ? ` (suggested by ${q.suggestion.by}, confirmed by ${by})` : ` (confirmed by ${by})`;
  if (accountById[c.option]) {
    const how = q?.suggestion ? `${q.suggestion.by} suggested it from the transcript; ${by} confirmed` : `${by} confirmed it`;
    return { ...m, kind: 'customer', customer: c.option, customerHow: how, rule: `A customer took part: ${accountById[c.option].name}${via}`, confirmedBy: c.by };
  }
  if (reqById[c.option]) {
    return { ...m, kind: 'interview', requisition: c.option, rule: `Interview for ${reqById[c.option].title}${via}`, confirmedBy: c.by };
  }
  return m;
}

const empIn = (m) => m.participants.filter((p) => p.emp).map((p) => p.emp);
const inviteeEmps = (m) => m.invitees.map((e) => employees.find((x) => x.email === e.toLowerCase())?.id).filter(Boolean);

// A share never opens an interview or an executive 1:1, even if the meeting became one after it was shared.
const SHAREABLE = new Set(['customer', 'internal', 'unresolved', 'company']);
const activeGrants = (m) => (SHAREABLE.has(m.kind) ? S().grants.filter((g) => g.meetingId === m.id) : []);

export function canSee(personId, m) {
  if (!empById[personId] || !m) return false;
  if (activeGrants(m).some((g) => g.to === personId)) return true;
  const team = empById[personId].team;
  switch (m.kind) {
    case 'exec_1on1': return empIn(m).includes(personId);
    case 'interview': return reqById[m.requisition].hiringTeam.includes(personId);
    case 'customer': return empIn(m).includes(personId) || CUSTOMER_TEAMS.includes(team);
    case 'company': return true;
    case 'internal': return empIn(m).includes(personId) || inviteeEmps(m).includes(personId);
    case 'unresolved': return m.ownerOnly ? m.owners.includes(personId) : (empIn(m).includes(personId) || m.owners.includes(personId));
    default: return false;
  }
}
export const visibleTo = (personId) => allMeetings().filter((m) => canSee(personId, m));

export function accessLabel(m) {
  const names = (ids) => ids.map((id) => empById[id].name).join(' and ');
  switch (m.kind) {
    case 'exec_1on1': return { label: `Only ${names(empIn(m))}`, why: 'Private 1:1 with an executive' };
    case 'interview': return { label: `Hiring team for ${reqById[m.requisition].title}`, why: m.rule };
    case 'customer': return { label: `Attendees, ${CUSTOMER_TEAMS.map((t) => TEAM_LABEL[t]).join(' and ')}`, why: m.rule };
    case 'company': return { label: 'Everyone at Quillfield', why: m.rule };
    case 'internal': return { label: 'Attendees only', why: 'Internal meeting' };
    case 'unresolved': return m.ownerOnly
      ? { label: `Only ${names(m.owners)}, who recorded it`, why: 'No attendee list in any recording' }
      : { label: 'Attendees only, for now', why: m.rule };
    default: return { label: 'Nobody', why: '' };
  }
}

const fmtDate = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Berlin' });
const fmtTime = (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
const hms = (s) => { const p = (n) => String(n).padStart(2, '0'); return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`; };
export { fmtDate };

export function meetingBrief(m) {
  return { id: m.id, title: m.title, date: m.startIso.slice(0, 10), kindLabel: KIND_LABEL[m.kind] };
}

export function meetingCard(m) {
  const extra = m.sources.length > 1;
  return {
    id: m.id, title: m.title, date: m.startIso.slice(0, 10), time: fmtTime(m.startIso), durationMin: m.durationMin,
    kind: m.kind, kindLabel: KIND_LABEL[m.kind],
    access: accessLabel(m),
    customer: m.customer ? { name: accountById[m.customer].name, how: m.customerHow } : null,
    requisition: m.requisition ? { id: m.requisition, title: reqById[m.requisition].title } : null,
    grants: activeGrants(m).map((g) => ({ to: empById[g.to].name, by: empById[g.by].name, at: g.at })),
    sources: m.sources.map((s, i) => ({ tool: s.tool, title: s.title, lines: s.lines, file: s.file, note: i === 0 && extra ? 'Main copy' : (extra ? 'Second recording of the same meeting, merged' : null) })),
    dedup: m.dedup,
    participants: [
      ...m.participants.map((p) => ({ name: p.name, org: p.org, role: p.role, how: p.how })),
      ...(m.othersCount ? [{ name: `${m.othersCount} others`, org: null, role: null, how: 'Listed only as a number by the recorder' }] : []),
    ],
    summary: m.summary || null,
    lines: m.lines.map((l) => ({ id: l.id, t: hms(l.t), speaker: l.speaker, org: l.org, text: l.text })),
  };
}

// ---- organizer questions and notifications ----
export function inbox(personId) {
  const items = [];
  for (const q of memory.questions.filter((x) => x.type === 'link' && x.askTo === personId)) {
    const m = memory.meetings.find((x) => x.id === q.meetingId);
    const c = S().confirmations[m.id];
    const s = q.suggestion;
    const others = m.participants.filter((p) => p.emp !== personId).map((p) => `“${p.name}”`).join(', ');
    let options; let ask; let suggestion = null;
    if (s) {
      const target = s.kind === 'customer' ? accountById[s.account] : reqById[s.requisition];
      suggestion = { label: s.kind === 'customer' ? target.name : target.title, kindLabel: KIND_LABEL[s.kind], confidence: s.confidence, quote: s.quote, lineId: s.lineId, by: s.by, reason: s.reason, personGuess: s.personGuess };
      ask = s.kind === 'customer' ? `Is this a call with ${target.name}?` : `Is this an interview for ${target.title}?`;
      options = [{ id: target.id, label: s.kind === 'customer' ? `Yes, link to ${target.name}` : 'Yes, link to that job', primary: true }, { id: 'none', label: 'No, keep it private' }];
    } else {
      ask = 'Was this a customer call or an interview?';
      options = [...Object.values(accountById).map((a) => ({ id: a.id, label: a.name })), ...Object.values(reqById).map((r) => ({ id: r.id, label: `Interview: ${r.title}` })), { id: 'none', label: 'Neither, keep it private' }];
    }
    items.push({
      id: q.id, type: 'question', at: IMPORT_TIME, status: c ? 'answered' : 'pending', unread: !c && !(S().seen?.[personId] || []).includes(q.id),
      text: "I'm importing old recordings. I couldn't place one of your calls.",
      meeting: { id: m.id, title: m.title, date: m.startIso.slice(0, 10), who: `You and ${others}` },
      suggestion, question: ask, options,
      answer: c ? answerText(c.option) : null,
    });
  }
  for (const n of S().notifications[personId] || []) {
    const m = getMeeting(n.meetingId); // with the organizer's answer applied, not the type from the import
    if (!canSee(personId, m)) continue; // the meeting got a stricter type after the share: nothing to open any more
    items.push({ id: n.id, type: 'shared', at: n.at, unread: n.unread, text: `${empById[n.from].name} shared a meeting with you.`, meeting: { id: m.id, title: m.title, date: m.startIso.slice(0, 10) } });
  }
  return items.sort((a, b) => a.at.localeCompare(b.at));
}

function answerText(option) {
  if (accountById[option]) return `Linked to ${accountById[option].name}. Sales and Customer Success can now find this call.`;
  if (reqById[option]) return `Linked to the ${reqById[option].title} hiring. The hiring team can now find this interview.`;
  return 'Kept private. Only the people in the call can see it.';
}

export function answerQuestion(personId, id, option) {
  const q = memory.questions.find((x) => x.id === id && x.askTo === personId);
  if (!q) return null;
  // Only an option this question offers: the same list the inbox card shows.
  const offered = inbox(personId).find((x) => x.type === 'question' && x.id === id)?.options || [];
  if (typeof option !== 'string' || !offered.some((o) => o.id === option)) return null;
  S().confirmations[q.meetingId] = { option, by: personId, at: new Date().toISOString() };
  save();
  const item = inbox(personId).find((x) => x.id === id);
  const toast = accountById[option] ? `Linked to ${accountById[option].name}` : reqById[option] ? 'Linked to the job' : 'Kept private';
  return { item, toast };
}

export function unreadCount(personId) {
  const pending = memory.questions.filter((q) => q.type === 'link' && q.askTo === personId && !S().confirmations[q.meetingId]).length;
  return pending + (S().notifications[personId] || []).filter((n) => n.unread && canSee(personId, getMeeting(n.meetingId))).length;
}
export function markRead(personId) {
  for (const n of S().notifications[personId] || []) n.unread = false;
  // A bot question stays pending until answered, but it is "new" only until the person has seen it once.
  const asked = memory.questions.filter((q) => q.type === 'link' && q.askTo === personId).map((q) => q.id);
  (S().seen ||= {})[personId] = [...new Set([...(S().seen[personId] || []), ...asked])];
  save();
}

export function addGrant({ meetingId, to, by }) {
  const at = new Date().toISOString();
  S().grants.push({ meetingId, to, by, at });
  (S().notifications[to] ||= []).push({ id: `n-${S().seq++}`, type: 'shared', meetingId, from: by, at, unread: true });
  save();
}

export function testList() {
  return allMeetings().map((m) => ({
    id: m.id, title: m.title, start: m.startIso, kind: m.kind, customer: m.customer || null, requisition: m.requisition || null,
    recordings: m.sources.map((s) => s.rid), participants: m.participants.map((p) => p.emp || p.email || p.name),
  }));
}
