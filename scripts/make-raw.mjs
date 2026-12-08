// Turns the ground truth (data/source) into messy exports from three made-up
// recording tools (data/raw). Ingest only ever reads data/raw.
//   MeetRec  — JSON, emails and calendar ids, good speaker names
//   TalkLog  — text file, names only, local time with CET/CEST
//   NoteBot  — JSON, "Speaker N" labels, partial speaker map, attendee list sometimes missing
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const world = read('data/world/employees.json');
const spec = read('data/source/meetings.json');
const EMP = Object.fromEntries(world.employees.map((e) => [e.id, e]));

const RAW = path.join(ROOT, 'data/raw');
for (const tool of ['meetrec', 'talklog', 'notebot']) {
  fs.rmSync(path.join(RAW, tool), { recursive: true, force: true });
  fs.mkdirSync(path.join(RAW, tool), { recursive: true });
}

const hash = (s) => crypto.createHash('sha1').update(s).digest('hex');
function rng(seed) {
  let a = parseInt(hash(seed).slice(0, 8), 16);
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Time helpers: keep the meeting's own UTC offset when writing local times.
function parseIso(iso) {
  const m = iso.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})([+-]\d{2}:\d{2})$/);
  return { ms: Date.parse(iso), offset: m[5] };
}
function offsetMinutes(offset) {
  const sign = offset[0] === '-' ? -1 : 1;
  const [h, m] = offset.slice(1).split(':').map(Number);
  return sign * (h * 60 + m);
}
function local(ms, offset) {
  const d = new Date(ms + offsetMinutes(offset) * 60000);
  const p = (n) => String(n).padStart(2, '0');
  return {
    date: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`,
    time: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`,
    sec: p(d.getUTCSeconds()),
  };
}
const iso = (ms, offset) => { const l = local(ms, offset); return `${l.date}T${l.time}:${l.sec}${offset}`; };
const hms = (s) => { s = Math.round(s); const p = (n) => String(n).padStart(2, '0'); return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`; };

function people(m) {
  const list = m.people.map((p) => (p.emp
    ? { key: p.emp, name: EMP[p.emp].name, email: EMP[p.emp].email, emp: p.emp }
    : { key: p.key, name: p.name, email: p.email }));
  return Object.fromEntries(list.map((p) => [p.key, p]));
}

function transcript(m, ppl) {
  const file = path.join(ROOT, 'data/source/transcripts', `${m.id}.txt`);
  if (!fs.existsSync(file)) throw new Error(`Missing transcript ${m.id}`);
  const byName = Object.fromEntries(Object.values(ppl).map((p) => [p.name, p]));
  let t = 4;
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((line, i) => {
    const at = line.indexOf(': ');
    const name = line.slice(0, at).trim();
    const text = line.slice(at + 2).trim();
    if (!byName[name]) throw new Error(`${m.id} line ${i + 1}: unknown speaker "${name}"`);
    const words = text.split(/\s+/).length;
    const start = t;
    t += Math.max(3, words / 2.6) + 1.2;
    return { key: byName[name].key, text, start };
  });
  // transcripts are excerpts: spread them over most of the meeting so timestamps look real
  const scale = Math.max(1, (m.minutes * 60 * 0.85) / t);
  return lines.map((l) => ({ ...l, start: 4 + (l.start - 4) * scale }));
}

function addNoise(lines, seed) {
  const r = rng(seed);
  return lines.map((l) => {
    let text = l.text;
    const words = text.split(' ');
    if (words.length > 5 && r() < 0.22) {
      const i = 1 + Math.floor(r() * (words.length - 2));
      words[i] = '[inaudible]';
      text = words.join(' ');
    }
    if (r() < 0.25) text = text.replace(/,/g, '');
    if (r() < 0.15) text = text.replace(/[.!]$/, '');
    return { ...l, text, start: l.start + (r() - 0.5) * 2 };
  });
}

function shown(rec, ppl) {
  // attendee list as the tool shows it: either explicit (with overrides) or everyone
  if (rec.noAttendees) return null;
  const entries = rec.attendees || Object.keys(ppl);
  return entries.map((e) => (typeof e === 'string'
    ? { key: e, name: ppl[e].name, email: ppl[e].email }
    : { key: e.key, name: e.name, email: e.email }));
}

const truth = {};
let count = 0;

for (const m of spec.meetings) {
  const ppl = people(m);
  const base = transcript(m, ppl);
  const { ms: startMs, offset } = parseIso(m.start);

  for (const rec of m.recordings) {
    const rid = `${rec.tool.slice(0, 2)}_${hash(`${m.id}/${rec.tool}/${rec.owner}`).slice(0, 8)}`;
    truth[rid] = m.id;
    count++;
    let lines = base;
    let recStart = startMs + (rec.shift || 0) * 60000;
    if (rec.cutStart) {
      const cut = lines[rec.cutStart].start - 3;
      lines = lines.slice(rec.cutStart).map((l) => ({ ...l, start: l.start - cut }));
      recStart = startMs + cut * 1000;
    }
    if (rec.shift) lines = lines.map((l) => ({ ...l, start: l.start - rec.shift * 60 })).filter((l) => l.start > 0);
    if (rec.noise) lines = addNoise(lines, rid);
    const durationSec = Math.round(m.minutes * 60 - (recStart - startMs) / 1000);
    const attendees = shown(rec, ppl);
    const labelOf = Object.fromEntries((attendees || []).map((a) => [a.key, a.name]));
    const title = rec.title || m.title;
    const owner = EMP[rec.owner];

    if (rec.tool === 'meetrec') {
      const participants = (attendees || []).map((a) => ({ display_name: a.name, email: a.email ?? null }));
      const out = {
        export_version: '2.3',
        recording_id: rid,
        calendar_event_id: rec.cal || null,
        title,
        started_at: iso(recStart, offset),
        duration_sec: durationSec,
        owner: { name: owner.name, email: owner.email },
        invitees: (rec.invitees || []).map((k) => (k.includes('@') ? k : ppl[k].email)).filter(Boolean),
        participants,
        ...(rec.invitees?.some((k) => k.startsWith('all@')) ? { participant_count: 40 + Math.floor(rng(rid)() * 20) } : {}),
        transcript: lines.map((l) => ({ speaker: labelOf[l.key] || ppl[l.key].name, start_sec: Number(l.start.toFixed(1)), text: l.text })),
      };
      fs.writeFileSync(path.join(RAW, 'meetrec', `${rid}.json`), JSON.stringify(out, null, 2));
    }

    if (rec.tool === 'talklog') {
      const l = local(recStart, offset);
      const tz = offset === '+02:00' ? 'CEST' : 'CET';
      const names = (attendees || []).map((a) => a.name);
      const att = rec.others ? `${names.join(', ')} and ${rec.others} others` : names.join(', ');
      const body = lines.map((x) => `[${hms(x.start)}] ${labelOf[x.key] || ppl[x.key].name}: ${x.text}`).join('\n');
      const out = `TALKLOG EXPORT\nTITLE: ${title}\nDATE: ${l.date} ${l.time} ${tz}\nDURATION: ${Math.round(durationSec / 60)} min\nRECORDED BY: ${owner.name}\nATTENDEES: ${att}\n\n${body}\n`;
      fs.writeFileSync(path.join(RAW, 'talklog', `${rid}.txt`), out);
    }

    if (rec.tool === 'notebot') {
      const l = local(recStart, offset);
      const order = [];
      for (const x of lines) if (!order.includes(x.key)) order.push(x.key);
      const label = Object.fromEntries(order.map((k, i) => [k, `Speaker ${i + 1}`]));
      const speakerMap = {};
      for (const k of rec.mapped || []) if (label[k]) speakerMap[label[k]] = ppl[k].name;
      const out = {
        id: rid,
        meeting_title: title,
        start_local: `${l.date} ${l.time}`,
        tz_offset: offset,
        length_min: Math.round(durationSec / 60),
        host_email: owner.email,
        attendees: attendees ? attendees.map((a) => ({ name: a.name, email: a.email ?? null })) : null,
        speaker_map: speakerMap,
        segments: lines.map((x) => ({ speaker: label[x.key], t: hms(x.start), text: x.text })),
      };
      fs.writeFileSync(path.join(RAW, 'notebot', `${rid}.json`), JSON.stringify(out, null, 2));
    }
  }
}

fs.writeFileSync(path.join(ROOT, 'data/source/recordings-truth.json'), JSON.stringify(truth, null, 2));
console.log(`Wrote ${count} recordings for ${spec.meetings.length} meetings.`);
