// From recordings to meetings: find duplicates, merge them, decide the type (and so the access).
// All of this is fixed rules. AI only adds suggestions later, never decides.
import { company, empById, candidates, accountById, reqById, ACCOUNT_PATTERNS } from './world.mjs';

const norm = (s) => s.toLowerCase().replace(/\[inaudible\]/g, ' ').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
const pct = (x) => `${Math.round(x * 100)}%`;

function shingles(r) {
  const words = norm(r.lines.map((l) => l.text).join(' '));
  const s = new Set();
  for (let i = 0; i + 2 < words.length; i++) s.add(`${words[i]} ${words[i + 1]} ${words[i + 2]}`);
  return s;
}

function timeOverlap(a, b) {
  const a1 = a.start + a.durationSec * 1000; const b1 = b.start + b.durationSec * 1000;
  const ov = Math.min(a1, b1) - Math.max(a.start, b.start);
  return ov <= 0 ? 0 : ov / Math.min(a.durationSec * 1000, b.durationSec * 1000);
}

function peopleOverlap(a, b) {
  if (!a.attendees || !b.attendees) return null;
  const ka = new Set(a.people.map((p) => p.ident.key).filter(Boolean));
  const kb = new Set(b.people.map((p) => p.ident.key).filter(Boolean));
  if (!ka.size || !kb.size) return null;
  let both = 0; for (const k of ka) if (kb.has(k)) both++;
  return both / Math.min(ka.size, kb.size);
}

function textContainment(a, b) {
  const sa = shingles(a); const sb = shingles(b);
  if (!sa.size || !sb.size) return 0;
  let both = 0; for (const s of sa) if (sb.has(s)) both++;
  return both / Math.min(sa.size, sb.size);
}

// Returns pairs with a decision: merge | ask | (different pairs are dropped)
export function comparePairs(recs) {
  const pairs = [];
  for (let i = 0; i < recs.length; i++) {
    for (let j = i + 1; j < recs.length; j++) {
      const a = recs[i]; const b = recs[j];
      const time = timeOverlap(a, b);
      if (time < 0.3) continue;
      if (a.calendarId && b.calendarId) {
        if (a.calendarId === b.calendarId) pairs.push({ a, b, decision: 'merge', reason: 'Same calendar event', time, people: 1, text: 1 });
        continue; // two different calendar events are two meetings
      }
      const people = peopleOverlap(a, b);
      const text = textContainment(a, b);
      let decision = null; let reason = '';
      if (people !== null && people >= 0.5 && text >= 0.5) { decision = 'merge'; reason = `Same time, same people, ${pct(text)} same words`; }
      else if (text >= 0.5) { decision = 'ask'; reason = `Same time and ${pct(text)} same words, but one recording has no attendee list`; }
      else if (text >= 0.3) { decision = 'ask'; reason = `Same time, only ${pct(text)} same words`; }
      if (decision) pairs.push({ a, b, decision, reason, time, people, text });
    }
  }
  return pairs;
}

export function cluster(recs, pairs, organizerAnswers) {
  const parent = new Map(recs.map((r) => [r.rid, r.rid]));
  const find = (x) => (parent.get(x) === x ? x : find(parent.get(x)));
  const why = new Map();
  const questions = [];
  for (const p of pairs) {
    let merge = p.decision === 'merge';
    let reason = p.reason;
    if (p.decision === 'ask') {
      const ans = organizerAnswers.find((x) => x.recordings.includes(p.a.rid) && x.recordings.includes(p.b.rid));
      if (ans?.answer === 'same') { merge = true; reason = `${p.reason}. Organizer confirmed it's one meeting`; }
      else if (!ans) questions.push({ type: 'same_meeting', recordings: [p.a.rid, p.b.rid], askTo: p.a.owner || p.b.owner, reason: p.reason });
    }
    if (merge) {
      parent.set(find(p.b.rid), find(p.a.rid));
      why.set(p.a.rid, [...(why.get(p.a.rid) || []), reason]);
      why.set(p.b.rid, [...(why.get(p.b.rid) || []), reason]);
    }
  }
  const groups = new Map();
  for (const r of recs) { const k = find(r.rid); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  return { groups: [...groups.values()], why, questions };
}

// ---- merge one group of recordings into one full transcript ----
const known = (ident) => ident && ident.type !== 'unknown';
const inaudible = (t) => (t.match(/\[inaudible\]/g) || []).length;
function quality(r) {
  const n = r.lines.length || 1;
  return r.lines.filter((l) => known(l.ident)).length / n - r.lines.reduce((s, l) => s + inaudible(l.text), 0) / n
    + (r.attendees ? 0.1 : 0) + (r.tool === 'MeetRec' ? 0.05 : 0);
}
function sim(x, y) {
  const a = new Set(norm(x)); const b = new Set(norm(y));
  if (!a.size || !b.size) return 0;
  let both = 0; for (const w of a) if (b.has(w)) both++;
  return both / (a.size + b.size - both);
}

function alignMerge(A, B, learned) {
  const n = A.length; const m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const s = sim(A[i].text, B[j].text);
      dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1], s >= 0.5 ? s + dp[i + 1][j + 1] : 0);
    }
  }
  const out = [];
  let i = 0; let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m) {
      const s = sim(A[i].text, B[j].text);
      if (s >= 0.5 && dp[i][j] === s + dp[i + 1][j + 1]) {
        const a = A[i]; const b = B[j];
        let ident = a.ident; let label = a.label;
        if (!known(a.ident) && known(b.ident)) { ident = b.ident; label = b.label; learned.set(`${a.from[0]}:${a.label}`, b.ident); }
        if (known(a.ident) && !known(b.ident)) learned.set(`${b.from[0]}:${b.label}`, a.ident);
        const text = inaudible(b.text) < inaudible(a.text) ? b.text : a.text;
        out.push({ ...a, ident, label, text, from: [...new Set([...a.from, ...b.from])] });
        i++; j++; continue;
      }
      if (dp[i + 1][j] >= dp[i][j + 1]) { out.push(A[i]); i++; } else { out.push(B[j]); j++; }
    } else if (i < n) { out.push(A[i]); i++; } else { out.push(B[j]); j++; }
  }
  return out;
}

const GENERIC_TITLE = /^(call|recording|meeting|intro call|sync|untitled)$/i;

export function mergeGroup(recs, mergeWhy) {
  const sorted = [...recs].sort((a, b) => quality(b) - quality(a));
  const primary = sorted[0];
  const learned = new Map();
  let lines = primary.lines.map((l) => ({ ...l, from: [primary.tool] }));
  for (const other of sorted.slice(1)) lines = alignMerge(lines, other.lines.map((l) => ({ ...l, from: [other.tool] })), learned);
  // a speaker one recorder couldn't name, the other one could: use that everywhere
  lines = lines.map((l) => {
    const k = `${l.from[0]}:${l.label}`;
    if (known(l.ident) || !learned.has(k)) return l;
    return { ...l, ident: { ...learned.get(k), how: `${l.from[0]} called this speaker “${l.label}”; matched through the other recording` } };
  });

  // people: union of attendee lists; known people once, unknown ones by their label
  const people = new Map();
  for (const r of sorted) {
    for (const p of r.people) {
      const k = p.ident.key || `unknown:${p.label.toLowerCase()}`;
      if (!people.has(k)) people.set(k, { label: p.label, ident: p.ident, tools: [r.tool] });
      else people.get(k).tools.push(r.tool);
    }
  }
  const titles = [...new Set(sorted.map((r) => r.title).filter(Boolean))];
  const title = titles.find((t) => !GENERIC_TITLE.test(t.trim())) || titles[0] || 'Untitled';
  const start = Math.min(...recs.map((r) => r.start));
  const end = Math.max(...recs.map((r) => r.start + r.durationSec * 1000));
  return {
    title, titles, start, end,
    durationMin: Math.round((end - start) / 60000),
    owners: [...new Set(recs.map((r) => r.owner).filter(Boolean))],
    invitees: [...new Set(recs.flatMap((r) => r.invitees))],
    hasAttendeeList: recs.some((r) => r.attendees),
    othersCount: Math.max(0, ...recs.map((r) => r.othersCount || 0)),
    participants: [...people.values()],
    lines,
    sources: sorted.map((r) => ({ rid: r.rid, tool: r.tool, file: r.file, title: r.title, lines: r.lines.length, hasAttendees: !!r.attendees })),
    dedup: recs.length > 1 ? [...new Set(recs.flatMap((r) => mergeWhy.get(r.rid) || []))].join('; ') : null,
  };
}

// ---- type and access ----
export function classify(m) {
  const parts = m.participants;
  const emps = parts.filter((p) => p.ident.type === 'employee');
  const titleText = m.titles.join(' | ').toLowerCase();
  if (!m.hasAttendeeList) return { kind: 'unresolved', ownerOnly: true, rule: 'No recording has an attendee list, so only the person who recorded it can see it' };
  // A candidate makes it an interview, even one-on-one with an executive: the hiring team needs every interview.
  const cand = parts.find((p) => p.ident.type === 'candidate');
  if (cand) return { kind: 'interview', requisition: cand.ident.requisition, candidate: cand.ident.name, rule: `${cand.ident.name} is a candidate in the ATS` };
  if (parts.length === 2 && emps.some((p) => empById[p.ident.id].exec)) {
    return { kind: 'exec_1on1', rule: 'Two people, one of them an executive' };
  }
  if (parts.length && parts.every((p) => p.ident.type === 'employee')) {
    const c = candidates.find((x) => titleText.includes(x.name.toLowerCase()));
    if (c) return { kind: 'interview', requisition: c.requisition, candidate: c.name, rule: `Only Quillfield people, and the title names candidate ${c.name} (debrief)` };
  }
  // Customer: a CRM contact's email is enough. A name or a domain alone opens nothing on its own.
  const isCust = (p) => p.ident.type === 'contact' || p.ident.type === 'account';
  // Weak signals: a name-only match, or an email on the customer's domain that is not a CRM contact.
  // A name-only match counts if the title names the customer or a CRM contact of that customer is there.
  // A domain email counts only next to such a CRM contact: a candidate who works at a customer joins from that domain,
  // and the recruiter may well put the customer's name in the title.
  const weak = (p) => /^Name matches/.test(p.ident.how) || p.ident.type === 'account';
  const titleNames = (acc) => !!ACCOUNT_PATTERNS[acc]?.test(titleText);
  const crmBacked = (p) => parts.some((q) => isCust(q) && !weak(q) && q.ident.account === p.ident.account);
  const backed = (p) => !weak(p) || crmBacked(p) || (p.ident.type !== 'account' && titleNames(p.ident.account));
  const cust = parts.filter((p) => isCust(p) && backed(p));
  if (cust.length) {
    const count = {}; for (const p of cust) count[p.ident.account] = (count[p.ident.account] || 0) + 1;
    const account = Object.entries(count).sort((a, b) => b[1] - a[1])[0][0];
    const first = cust.find((p) => p.ident.account === account && !weak(p)) || cust.find((p) => p.ident.account === account);
    const how = `${first.ident.name}: ${first.ident.how.charAt(0).toLowerCase()}${first.ident.how.slice(1)}${weak(first) ? `, and the title names ${accountById[account].name}` : ''}`;
    return { kind: 'customer', customer: account, customerHow: how, rule: `A customer took part: ${accountById[account].name}` };
  }
  // All-hands: an invite to the whole company, or the title says so and the room was big. A word in the title alone opens nothing.
  const audience = parts.length + (m.othersCount || 0);
  if (m.invitees.some((x) => x.toLowerCase() === company.allHands)) return { kind: 'company', rule: 'Invite went to the whole company' };
  if (/all[\s-]?hands/i.test(titleText) && audience >= 30) return { kind: 'company', rule: `Title says all-hands and ${audience} people attended` };
  const unknown = parts.filter((p) => (p.ident.type === 'unknown' && !p.ident.internal) || (isCust(p) && !backed(p)));
  if (unknown.length) return { kind: 'unresolved', ownerOnly: false, unknown: unknown.map((p) => p.label), rule: `Not sure who ${unknown.map((p) => `“${p.label}”`).join(', ')} ${unknown.length > 1 ? 'are' : 'is'}, so only attendees can see it until the organizer confirms` };
  return { kind: 'internal', rule: 'Everyone is from Quillfield' };
}

export function mentions(m) {
  const text = `${m.titles.join(' ')} ${m.lines.map((l) => l.text).join(' ')}`;
  return Object.entries(ACCOUNT_PATTERNS).filter(([, re]) => re.test(text)).map(([id]) => id);
}

export const KIND_LABEL = {
  customer: 'Customer meeting', internal: 'Internal meeting', interview: 'Interview',
  exec_1on1: 'Private 1:1', company: 'All-hands', unresolved: 'Not identified yet',
};
export { reqById };
