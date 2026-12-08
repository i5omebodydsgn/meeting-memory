# Meeting memory — working slice

A bot in the team chat that answers questions about past meetings, **only from meetings the asking person may see**. Everything here is made up: Quillfield is a hypothetical 300-person software company.

## Run it

```bash
npm install
node scripts/make-raw.mjs     # 40 sample meetings → 47 messy exports from 3 recorders (data/raw)
node scripts/ingest.mjs       # import by rules (+ Haiku 5.5 suggestions and summaries if the API is connected)
node scripts/check.mjs        # score the import against the ground truth
node server.mjs               # http://localhost:4350
```

The model is called through the Anthropic API. On your machine: `ant auth login` (or set `ANTHROPIC_API_KEY`).

Tests run against a server started in test mode, which opens the answer key at `/api/_test/meetings` (closed otherwise):

```bash
MM_TEST=1 PORT=4359 node server.mjs
BASE=http://localhost:4359 node scripts/eval.mjs     # add --no-model for the access checks only
```

`/before/` serves the screen as it was at the hallway test (`public/before/`, a copy of `archive/ui-before-hallway-test/` without the dev-only mock mode), for a before/after.

## Hosted demo (Vercel)

The same code runs on Vercel: `api/index.js` hands every `/api/*` request to `app.mjs`, and Vercel serves `public/` itself. What differs from the local server:

- **Demo state per browser.** Organizer answers, shares, read marks and share requests live in one cookie signed by the server (`lib/session.mjs`). Every reviewer gets their own demo, and *Reset demo* resets only theirs. A cookie with a wrong signature is ignored, so editing it can't open a meeting.
- **Model.** The server reads `ANTHROPIC_API_KEY` from the project's environment variables. The key never reaches the browser.
- **Limits.** 20 questions per 10 minutes and 150 a day from one address, 400 an hour per server instance. The hard cap is the spend limit on the API key.
- **Log.** Usage rows go to the Vercel log: who asked (persona), found or not, model, time, tokens and cost. Never the question.
- Pages are `noindex`. Only what the demo runs on is uploaded (`.vercelignore`): no ground truth, raw exports, archive or tests.

Live: https://meeting-memory-pi.vercel.app. Hosted mode on your machine: `MM_HOSTED=1 node server.mjs`. Deploy: `npx vercel deploy --prod` from this folder.

## What's where

| Path | What |
|---|---|
| `data/source/` | Ground truth: 40 meetings (`meetings.json`) and their transcripts. Only the generator and `check.mjs` read it. |
| `data/raw/` | What the importer sees: 22 MeetRec JSON, 13 TalkLog text, 12 NoteBot JSON exports — duplicates, guests without names, phone numbers, missing attendee lists, local time zones. |
| `data/world/` | Staff directory, CRM, hiring system (ATS). |
| `lib/sources.mjs` | Reads the three formats; identifies people by rules (`lib/world.mjs`). |
| `lib/build.mjs` | Finds duplicates, merges them into one transcript, decides the meeting type (and so the access). |
| `lib/store.mjs` | Access rules, organizer confirmations, shares, notifications. |
| `app.mjs`, `server.mjs`, `api/index.js` | The request handler (API + static files); the local server around it; the Vercel entry. |
| `lib/session.mjs`, `vercel.json` | Hosted demo: per-browser state in a signed cookie; Vercel routes and headers. Limits are in `app.mjs`. |
| `lib/ask.mjs` | The question pipeline: understand (Haiku 5.5) → access filter → search by words, then by meeting summaries if words find too little → answer (model chosen by rules) → quote check. “How many meetings” questions are counted by rules, with no model. Sharing rules. |
| `lib/ai.mjs` | All model calls: model ids, effort, structured JSON output, server-side fallback for Sonnet/Opus, tokens and cost per question. |
| `public/` | The chat screen (`index.html`), the one-page design (`design.html`) and the screen as tested (`before/`). |
| `tests/`, `scripts/eval.mjs` | Access matrix (40 meetings × 13 people), sharing rules, answer checks, red-team questions, checks for the fixes after review and the hallway test. |
| `data/import-report.md` | What the import did with each meeting, and why. |

## Measured on this data (7 Dec 2026)

| What | Result |
|---|---|
| Import vs ground truth | 40 of 40 meetings found, 40 of 40 types right (2 wait for the organizer), 15 of 15 customers, 8 of 8 jobs |
| Duplicates | 47 recordings → 40 meetings; 7 merged (6 by rules, 1 confirmed by the organizer) |
| AI at import (Haiku 5.5, low effort) | 2 of 2 suggestions right (Acme for the “Guest” call, job R-102 for “Felix W.”), each with a checked quote; 40 summaries |
| Tests (`scripts/eval.mjs`) | 82 of 82 passed: access matrix 40 meetings × 13 people before and after confirmations, sharing rules, answers, 12 red-team questions, 24 checks for the fixes (static files, share then stricter type, candidate names, counts, plans, Russian) |
| “What did Acme say about pricing since 2024?” (Sales) | Sonnet 5.5, low effort: about 8 s end to end, 12 meetings and 110 lines sent, 7 of 7 quotes match word for word |
| “How did Acme’s position on price change over time?” (VP Sales) | Opus 5.5, low effort: about 11 s, 15 meetings, 7 of 7 quotes |
| Deep analysis effort (Opus 5.5) | medium effort 18 s, low effort 10 s with the same 7 of 7 checked quotes → low effort kept |
| “How many calls did we have with Acme?” | counted by rules, about 2 s, no model; the model alone had counted 4 of the 7 meetings |
| Understanding the question (Haiku 5.5, low effort) | about 1.4 s |

## Rules in one table

| Meeting type | Who can see it |
|---|---|
| Private 1:1 with an executive (also with an external person) | only the two people |
| Interview or debrief | the hiring team of that job (from the ATS) |
| Customer meeting | attendees + Sales + Customer Success |
| Internal | attendees and invitees |
| All-hands | everyone |
| Not identified yet | attendees; with no attendee list, only the person who recorded it |

Two types fit → the stricter wins: a candidate who joins from a customer’s email stays a candidate; “all-hands” in a title needs the invite to the whole company or 30+ people; a name-only CRM match needs the title or a CRM contact of that customer to back it, and an email on the customer’s domain needs that CRM contact (the title is not enough: a candidate who works at a customer joins from its domain). Shares never open interviews or exec 1:1s, even if a meeting gets that type later.

AI only suggests. A rule or a person widens access, never the model. The model only receives lines from meetings the person can see, and every quote it returns is checked word for word before it is shown.
