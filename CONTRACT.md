# Meeting memory prototype — shared contract

Everything here is hypothetical: Quillfield is a made-up 300-person software company (route planning for logistics teams). Customers: Acme, Kestrel Bank, Novatek Retail, Harbor & Pine. Competitor: Cargolytics. "Today" in the prototype is 2026-12-07.

## Who owns which files (do not edit files you don't own)

| Owner | Files |
|---|---|
| Core (lead) | `server.mjs`, `lib/*`, `scripts/make-raw.mjs`, `scripts/ingest.mjs`, `scripts/check.mjs`, `data/**`, `CONTRACT.md` |
| UI agent | `public/index.html`, `public/app.js`, `public/styles.css`, `public/mock.js` |
| Design-page agent | `public/design.html` |
| Test agent | `tests/*`, `scripts/eval.mjs` |

Server: `node server.mjs` on port 4350, serves `public/` and the API below. All API responses are JSON. `as` is always an employee id (`maria`, `oliver`, `tom`, `helen`, … see `data/world/employees.json`).

## Product rules the UI and tests rely on

- Access is decided by the meeting type, set by rules at import time:

| Type (`kind`) | Who can see it |
|---|---|
| `exec_1on1` — 1:1 with an executive (also with an external person) | only the two people in it |
| `interview` — interview or debrief | hiring team of that job opening (from the hiring system, ATS) |
| `customer` — a customer took part | attendees + Sales and Customer Success teams |
| `internal` | attendees and invitees |
| `company` — all-hands | everyone |
| `unresolved` — not identified yet | attendees; with no attendee list, only the person who recorded it |

- A person can also see a meeting someone shared with them (a "grant"). 1:1s can't be shared. Interviews are shared only through the hiring team in the ATS. Customer meetings: anyone who can see may share. Internal / unresolved: only attendees or the owner may share. Recipient must be an employee.
- AI only suggests (customer link, interview link). A rule or a person widens access, never the model.
- The model only ever receives lines from meetings the asking person can see. Every quote in an answer is checked word for word by code; failing quotes are dropped.
- A meeting someone can't see must look exactly like a meeting that doesn't exist (same 404, never "you don't have access").

## API

### `GET /api/personas`
```json
{
  "today": "2026-12-07",
  "model": { "connected": true, "label": "Claude via API" },
  "personas": [
    { "id": "maria", "name": "Maria Santos", "title": "Account Executive", "role": "Sales", "initials": "MS",
      "greeting": "Hi Maria. Ask me about any meeting you can see: customer calls, meetings you joined, all-hands.",
      "suggestions": ["What did Acme say about pricing since 2024?", "What did Kestrel Bank say about data residency?", "Summarize my last call with Novatek Retail"],
      "unread": 1 }
  ]
}
```
Personas in this order: `maria` (Sales), `oliver` (VP Sales), `tom` (Recruiter), `helen` (CEO).

### `GET /api/inbox?as=maria`
Bot messages that are not answers to a question: questions the bot asks this person, and notifications. Oldest first.
```json
{ "items": [
  { "id": "q-m14", "type": "question", "at": "2026-12-07T08:55:00Z", "status": "pending",
    "text": "I'm importing old recordings. I couldn't place one of your calls.",
    "meeting": { "id": "m14", "title": "Call", "date": "2025-03-11", "who": "You and “Guest”" },
    "suggestion": { "label": "Acme", "kindLabel": "Customer meeting", "confidence": "high", "quote": "Hi Maria, this is Lena from Acme procurement.", "lineId": "m14.2", "by": "Haiku 5.5" },
    "question": "Is this a call with Acme?",
    "options": [ { "id": "acme", "label": "Yes, link to Acme", "primary": true }, { "id": "none", "label": "No, keep it private" } ],
    "answer": null },
  { "id": "n-3", "type": "shared", "at": "2026-12-07T10:12:00Z", "unread": true,
    "text": "Oliver Grant shared a meeting with you.",
    "meeting": { "id": "m15", "title": "Acme discount approval", "date": "2025-03-12" } }
] }
```
When answered, a question has `"status": "answered"` and `"answer": "Linked to Acme. Sales and Customer Success can now find this call."`.

### `POST /api/inbox/answer` body `{ "as": "maria", "id": "q-m14", "option": "acme" }`
Returns `{ "item": { …the updated item… }, "toast": "Linked to Acme" }`.

### `POST /api/inbox/read` body `{ "as": "maria" }` → `{ "ok": true }` (marks notifications read).

### `POST /api/ask` body `{ "as": "maria", "message": "What did Acme say about pricing since 2024?" }`
Returns one of four kinds.

**answer**
```json
{ "kind": "answer", "found": true,
  "answer": "Acme pushed on price from the first call, then traded a longer term for a flat price.",
  "points": [
    { "text": "Feb 2024: the per-seat price was the problem; Cargolytics was about 30% cheaper.",
      "quote": "Honestly, the per-seat price is the problem.",
      "lineId": "m03.4",
      "meeting": { "id": "m03", "title": "Acme <> Quillfield — discovery call", "date": "2024-02-13", "kindLabel": "Customer meeting" },
      "speaker": { "name": "Jonas Weber", "org": "Acme" } }
  ],
  "meta": {
    "model": "Sonnet 5.5", "effort": "low", "why": "Summary across several meetings",
    "totalMs": 4600, "visibleMeetings": 27, "meetingsSearched": 11,
    "quotes": { "checked": 7, "kept": 7 },
    "steps": [
      { "label": "Understood the question", "by": "Haiku 5.5 · low effort", "ms": 640, "detail": "Customer: Acme · from 1 Jan 2024 · topics: price, discount, seat" },
      { "label": "Checked access", "by": "Rules", "ms": 1, "detail": "You can see 27 of 40 meetings" },
      { "label": "Searched", "by": "Rules", "ms": 3, "detail": "11 meetings, 38 matching lines" },
      { "label": "Wrote the answer", "by": "Sonnet 5.5 · low effort", "ms": 3900, "detail": "Summary across several meetings" },
      { "label": "Checked quotes", "by": "Rules", "ms": 1, "detail": "7 of 7 quotes match the transcript word for word" }
    ] } }
```
When nothing is found: `"found": false`, `"points": []`, `"answer": "I couldn't find this in meetings you can see."` (meta present).

**share_confirm**
```json
{ "kind": "share_confirm", "token": "s-8f2c",
  "text": "Share this meeting with Maria Santos?",
  "meeting": { "id": "m15", "title": "Acme discount approval", "date": "2025-03-12", "kindLabel": "Internal meeting", "who": "Oliver Grant, Rachel Kim, Ana Kowalska" },
  "recipient": { "id": "maria", "name": "Maria Santos", "title": "Account Executive" },
  "note": "She'll see the transcript and can ask me about it. I'll send her a message." }
```

**message** — plain bot reply (refusals, help, results of actions). `tone`: `info` | `warn` | `success`.
```json
{ "kind": "message", "tone": "warn", "text": "Private 1:1s can't be shared. Only the two people in it can see it." }
```

**error** — `{ "kind": "error", "text": "The model is not connected yet." }`

### `POST /api/share/confirm` body `{ "as": "oliver", "token": "s-8f2c" }`
→ `{ "kind": "message", "tone": "success", "text": "Done. Maria Santos can now see “Acme discount approval”. I sent her a message." }`
`POST /api/share/cancel` body `{ "as": "oliver", "token": "s-8f2c" }` → `{ "kind": "message", "tone": "info", "text": "Okay, not shared." }`

### `GET /api/meeting/:id?as=maria`
404 `{ "error": "not_found" }` when the meeting doesn't exist **or** the person can't see it.
```json
{ "id": "m03", "title": "Acme <> Quillfield — discovery call", "date": "2024-02-13", "time": "10:00", "durationMin": 30,
  "kind": "customer", "kindLabel": "Customer meeting",
  "access": { "label": "Attendees, Sales and Customer Success", "why": "A customer took part: Acme" },
  "customer": { "name": "Acme", "how": "Jonas Weber's email is an Acme contact in the CRM" },
  "requisition": null,
  "grants": [ { "to": "Maria Santos", "by": "Oliver Grant", "at": "2026-12-07T10:12:00Z" } ],
  "sources": [ { "tool": "MeetRec", "title": "Acme <> Quillfield — discovery call", "lines": 12 },
               { "tool": "NoteBot", "title": "Acme pilot", "lines": 11, "note": "Second recording of the same meeting, merged" } ],
  "dedup": "Same time, same people, 94% same words — merged automatically",
  "participants": [ { "name": "Jonas Weber", "org": "Acme", "role": "Head of Operations", "how": "Email is an Acme contact in the CRM" },
                    { "name": "iPhone (3)", "org": null, "role": null, "how": "Not identified: device name, no email" } ],
  "summary": "First call with Acme…",
  "lines": [ { "id": "m03.1", "t": "00:00:04", "speaker": "Leo Brandt", "org": "Quillfield", "text": "Thanks for joining…" } ] }
```

### `POST /api/reset` → `{ "ok": true }` (clears shares, answers to questions, notifications).

### `GET /api/report` → import report (numbers for the design page)
```json
{ "recordings": 47, "byTool": { "MeetRec": 22, "TalkLog": 13, "NoteBot": 12 }, "meetings": 40,
  "duplicates": { "merged": 7, "byRules": 6, "byOrganizer": 1 },
  "kinds": { "customer": 15, "internal": 7, "interview": 9, "exec_1on1": 5, "company": 3, "unresolved": 1 },
  "people": { "appearances": 160, "identifiedByRules": 150, "unnamed": ["Guest", "iPhone (3)", "+48 600 123 456", "Speaker 2"] },
  "waitingForOrganizer": [ { "meeting": "Call", "date": "2025-03-11", "askTo": "Maria Santos" } ],
  "ai": { "suggestions": 2, "summaries": 40, "model": "Haiku 5.5" },
  "check": { "meetings": "40 of 40 found", "types": "40 of 40 right", "customers": "15 of 15 right" } }
```

### `GET /api/_test/meetings` (prototype only, for tests)
`[{ "id": "m03", "title": "…", "start": "2024-02-13T09:00:00Z", "kind": "customer", "customer": "acme", "requisition": null, "recordings": ["me_1a2b3c4d"], "participants": ["leo", "sam", "jonas.weber@acme.com"] }]`
Map ground-truth meetings (`M01`…`M40` in `data/source/meetings.json`) to these ids through `data/source/recordings-truth.json` (recording id → truth id).
