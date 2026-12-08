# Hallway test — one real person

**Who:** one person in the role of a salesperson. Had not seen the prototype before.
**When:** 7 Dec 2026, on the last iteration before the video.
**Setup:** prototype on my laptop, persona *Maria Santos (Sales)*, after *Reset demo*. I read the context below, gave the tasks one at a time, and asked "why?" when they judged something. The session was in Russian; their words below are translated and lightly cleaned up.

## Context I gave (read aloud)

"You're Maria, an account executive at Quillfield. Next week you have a call with Acme: they want to add seats. This is the company chat, and there's a bot that remembers past meetings. Get ready for the call however you like."

## Tasks

1. What has Acme said about price so far?
2. Pick one point in the answer. Can you trust it? Why?
3. The bot asked you something about an old call. Deal with it.
4. *(As Oliver, VP Sales)* Maria needs the call where the Acme discount was approved. Give it to her.
5. *(As Maria)* Ask anything of your own.
6. *(My follow-up)* Ask how many calls there were with Acme.

## What they tried

| # | What they did or typed | What happened | Note |
|---|---|---|---|
| 1 | Clicked the suggested question about Acme pricing | An answer with 7 points, each with a quote | Read it right: "it named everyone who said something about price, quoted them, and drew a conclusion from the quotes." |
| 2 | Picked one point to judge | Trusted it, because of the quotes and the link to the meeting | Found that a quote opens the meeting only on hover. All points looked the same, so it was hard to pick one. |
| 3 | Read the bot's question about the 11 Mar 2025 call | Answered "Yes, link to Acme" on their own | "It isn't sure, so I tell it yes or no." No help needed. |
| 4 | As Oliver, used the suggested share question | Got the share card, confirmed, and Maria got the meeting | Understood the idea at once: "this is exactly the feature: you can give someone access." Paused for a moment over what Maria could see without it. |
| 5 | As Maria, in Russian: "Are any calls planned with the client?" | "I couldn't find this in meetings you can see", in English | Accepted it as "fair, there are none". The bot didn't say that it only knows past meetings. |
| 6 | In Russian: how many calls were there with Acme? | "8 calls, Maria was in 4", followed by 8 points with quotes, one per call | Liked that it counted only meetings Maria can see ("there may be more than 8"). Called the list spam. |

## What didn't work

- **The screen is monotone.** Grey on grey, white on white, no accents, so nothing says where to look. "In Slack you can see what's going on": new messages sit under a red line, unread chats are bold, and a question to you stands out.
- **All points look the same.** "Everything is in one color. I can't pick out the main thing."
- **The quote is a link, but only hover shows it.**
- **"How many calls" got a wall of quotes.** "With a hundred calls it would be a mess." Their wish: just the number first, then what each call was about, shortest possible, and only after a follow-up. Calls they were in should go on top.
- **The model can't count.** Found when I replayed the question after the test: on the same data the model said 4 of the 7 Acme meetings Maria can see. It counts only the meetings that search sent it.
- **Questions about plans.** The bot knows only past meetings and didn't say so. Its fixed sentence came in English to a Russian question.

## What I changed after the test

| Problem | Change | Where |
|---|---|---|
| Monotone screen | Dark sidebar with the open chat highlighted. Your question sits in a tinted bubble. A bot question that waits for you is highlighted like a Slack mention, under a red "New" line, tagged "Needs your answer". Suggested questions look like buttons. | `styles.css`, `app.js` |
| Can't pick the main point | The answer's first sentences in bold. Dates as colored labels. The three points that matter most come first; the rest wait behind "Show N more". | `app.js`, `lib/ask.mjs` (points ordered by importance) |
| Quote link hidden | Every quote shows "Open meeting →". | `app.js` |
| Count = wall of quotes, and the model miscounts | "How many…" questions are counted by rules from meeting records: the number, the dates, how many you were in. The meetings appear on request, yours first, each with a two-line summary. No model involved; about 2 s. | `lib/ask.mjs`, `app.js` |
| "You" not marked | Quotes say "You" instead of your own name; meeting lists have a "You were there" group. | `lib/ask.mjs`, `app.js` |
| Plans; English fixed sentence | Fixed sentences come in the language of the question. For plans, the bot first looks for what was agreed in past meetings; if nothing, it says "I only know meetings that have already happened, and none you can see mention this." | `lib/ask.mjs` |

The UI as tested is kept in `prototype/archive/ui-before-hallway-test/`.

## Their words worth keeping

- "The quotes make me believe it. I can click and check when he said it."
- "Oh, that's very cool: I can go inside and see what happened."
- "Everything is in one color. I can't pick out the main thing."
- "With a hundred calls it would be a mess. Just give me the number, and what each call was about after I ask."

## What I'd test next

- They expected the bot to know upcoming calls. The calendar is already read at import, to sort meetings by type, so upcoming meetings are a cheap next step.
- Give the first task without a suggested question ("get ready for the call, ask the way you'd ask a colleague"), to see the first question people actually type.
