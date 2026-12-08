// Read the three export formats into one shape, and identify every person by rules.
import fs from 'node:fs';
import path from 'node:path';
import { identify } from './world.mjs';

const TZ = { CET: '+01:00', CEST: '+02:00', UTC: '+00:00' };
const secs = (hms) => { const [h, m, s] = hms.split(':').map(Number); return h * 3600 + m * 60 + s; };

function fromMeetRec(file, j) {
  return {
    rid: j.recording_id, tool: 'MeetRec', file, title: j.title,
    start: Date.parse(j.started_at), durationSec: j.duration_sec,
    ownerEmail: j.owner?.email, ownerName: j.owner?.name,
    calendarId: j.calendar_event_id || null,
    invitees: j.invitees || [],
    attendees: (j.participants || []).map((p) => ({ label: p.display_name, email: p.email || null })),
    othersCount: j.participant_count ? Math.max(0, j.participant_count - (j.participants || []).length) : 0,
    speakerMap: {},
    lines: (j.transcript || []).map((x) => ({ t: x.start_sec, label: x.speaker, text: x.text })),
  };
}

function fromTalkLog(file, text) {
  const [head, ...rest] = text.split(/\n\s*\n/);
  const h = {};
  for (const line of head.split('\n')) { const i = line.indexOf(': '); if (i > 0) h[line.slice(0, i).trim()] = line.slice(i + 2).trim(); }
  const [date, time, tz] = (h.DATE || '').split(/\s+/);
  let att = h.ATTENDEES || '';
  let othersCount = 0;
  const others = att.match(/\s+and (\d+) others$/);
  if (others) { othersCount = Number(others[1]); att = att.slice(0, others.index); }
  const lines = [];
  for (const line of rest.join('\n').split('\n')) {
    const m = line.match(/^\[(\d\d:\d\d:\d\d)\] ([^:]+): (.*)$/);
    if (m) lines.push({ t: secs(m[1]), label: m[2].trim(), text: m[3].trim() });
  }
  return {
    rid: path.basename(file, '.txt'), tool: 'TalkLog', file, title: h.TITLE || '',
    start: Date.parse(`${date}T${time}:00${TZ[tz] || '+00:00'}`), durationSec: (parseInt(h.DURATION, 10) || 0) * 60,
    ownerEmail: null, ownerName: h['RECORDED BY'] || null,
    calendarId: null, invitees: [],
    attendees: att ? att.split(/,\s*/).map((label) => ({ label, email: null })) : null,
    othersCount, speakerMap: {}, lines,
  };
}

function fromNoteBot(file, j) {
  return {
    rid: j.id, tool: 'NoteBot', file, title: j.meeting_title || '',
    start: Date.parse(`${j.start_local.replace(' ', 'T')}:00${j.tz_offset}`), durationSec: (j.length_min || 0) * 60,
    ownerEmail: j.host_email || null, ownerName: null,
    calendarId: null, invitees: [],
    attendees: j.attendees ? j.attendees.map((a) => ({ label: a.name, email: a.email || null })) : null,
    othersCount: 0, speakerMap: j.speaker_map || {},
    lines: (j.segments || []).map((x) => ({ t: secs(x.t), label: x.speaker, text: x.text })),
  };
}

// Who is behind each attendee entry and each speaker label, by rules only.
function resolvePeople(r) {
  const owner = identify({ name: r.ownerName, email: r.ownerEmail });
  r.owner = owner.type === 'employee' ? owner.id : null;
  r.people = (r.attendees || []).map((a) => ({ label: a.label, ident: identify({ name: a.label, email: a.email }) }));
  const byLabel = new Map(r.people.map((p) => [p.label.toLowerCase(), p.ident]));
  r.lines = r.lines.map((l, i) => {
    const mapped = r.speakerMap[l.label];
    const name = mapped || l.label;
    let ident = byLabel.get(name.toLowerCase()) || identify({ name });
    if (mapped && ident.type !== 'unknown') ident = { ...ident, how: `${r.tool} speaker map: ${l.label} = ${mapped}` };
    return { ...l, abs: r.start + l.t * 1000, n: i + 1, ident };
  });
  return r;
}

export function loadRecordings(rawDir) {
  const out = [];
  for (const tool of ['meetrec', 'talklog', 'notebot']) {
    const dir = path.join(rawDir, tool);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, f);
      const text = fs.readFileSync(file, 'utf8');
      const rel = path.relative(path.resolve(rawDir, '..', '..'), file);
      const r = tool === 'meetrec' ? fromMeetRec(rel, JSON.parse(text))
        : tool === 'talklog' ? fromTalkLog(rel, text)
          : fromNoteBot(rel, JSON.parse(text));
      out.push(resolvePeople(r));
    }
  }
  return out;
}
