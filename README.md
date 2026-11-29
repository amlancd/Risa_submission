# CampusFest Growth Center

RISA Growth APM assignment, Challenge A (attendee growth). Submitted by **[Your Name]**.

| Deliverable | Where |
|---|---|
| Three-slide strategy (PDF) | `[add the exported PDF or its link]` |
| Working product | `[add your deployed URL, e.g. https://<project>.vercel.app]` |
| This README | research, assumptions, calculations, sources, setup, limitations |

The product is a command center for a college-festival marketing team: a funnel dashboard, campaign and task management, scale/change/stop decisions, and an embedded AI analyst that answers from the live data and turns its recommendations into tasks after a person confirms them. It ships with the original Challenge A dataset loaded.

Throughout this document **Fact** means a number computed from the supplied dataset or quoted from a cited source, and **Assumption** means a choice I made that the data cannot settle. Every assumption is numbered (A1, A2, ...) so it can be challenged.

---

## 1. Run it

No dependencies and no build step. Node 20 or newer.

```bash
NVIDIA_API_KEY=nvapi-your_key node dev-server.mjs     # http://localhost:3000
npm test                                         # engine tests against the dataset
```

Without `NVIDIA_API_KEY` everything works except the analyst, which says the key is missing.

### Deploy (Vercel, free tier)

1. Create a free NVIDIA API key at build.nvidia.com (sign in, then generate a key; it starts with `nvapi-`).
2. Push this folder to a GitHub repository and import it at vercel.com (New Project). Framework preset: **Other**. Leave build command and output directory empty.
3. In Project > Settings > Environment Variables add `NVIDIA_API_KEY`. Optional: `NVIDIA_MODEL` (default `nvidia/nemotron-3-super-120b-a12b`), `NVIDIA_REASONING` (`off`, `low`, `high` or `default`; default `low`), `NVIDIA_TIMEOUT_MS` (default `50000`).
4. Deploy, open the URL, click **Ask the analyst**. The header should read "connected".

`index.html` is served as a static site and `api/chat.js` becomes one serverless function that forwards the conversation to NVIDIA's hosted NIM API (OpenAI-compatible chat completions) so the key never reaches the browser. `vercel.json` pins the framework preset to Other and gives that function 60 seconds.

### Five-minute demo script

1. **Overview.** Final state: 2,050 verified external visitors against a goal of 2,200, on ₹2,74,000 of a ₹3,00,000 budget.
2. **Replay.** Drag the date to 14 March. The page now shows only what was known then: 1,506 registered, the launch-plan targets, and a projection with its assumptions marked.
3. **Campaigns.** Sort by ₹/attendee. Open *Log* on Paid Social, add a day with ₹5,000 spend, and watch spend, cost and budget figures change. Reload the page: the edit is still there.
4. **Decisions.** Paid Social and Creator Partners read *stop*, with the evidence listed. Change a rule and the verdicts update. Add a target version with a smaller budget and return to Overview.
5. **Analyst workflow.** Ask "Which campaigns should we scale, change or stop, and why?" then "Create tasks for that". A card lists the proposed tasks; **Confirm** puts them on the Tasks board. Ask a follow-up, then ask "Which colleges did most attendees come from?" to see it say the data cannot answer.
6. **Changed data.** On Data, upload an edited copy of the dataset (.xlsx with the same sheets). Every page and the analyst use it immediately. *Reset* restores the original.

---

## 2. What the dataset says (facts)

Computed from `Attendee Dataset.xlsx` after applying the rules in its Read me sheet. The same figures are asserted in `tests/engine.test.mjs` and were first computed independently in pandas.

| Measure | Value |
|---|---|
| Import copies removed (same stable ID) | 2 daily rows, 4 history rows, 20 check-in rows |
| Excluded non-external identities | 60 people (40 internal, 10 staff, 10 test) |
| Impressions / clicks / sessions / form starts (anonymous events) | 10,29,015 / 32,070 / 24,645 / 5,548 |
| Identified external people | 3,625 (3,500 via a campaign, 125 walk-ins) |
| Registered external people | 2,800 |
| Status at event start | 2,500 confirmed, 183 cancelled, 88 waitlisted, 29 interested |
| Verified external visitors | **2,050** (1,925 registered + 125 walk-ins); day 1: 1,430, day 2: 1,345, both days: 725 |
| Net spend | ₹2,74,000 of a ₹3,00,000 approved limit |
| Revised goals (15 Mar) | 3,600 identified, 3,200 registered, 2,200 visitors: visitors reached 93% |
| Cost per verified visitor | ₹134 |

By recorded source campaign:

| Campaign | Spend ₹ | Registered | Confirmed | Attended | Confirmed→attended | ₹ per attendee | Opt-out |
|---|---|---|---|---|---|---|---|
| Campus Ambassadors | 42,000 | 520 | 480 | 390 | 81.2% | 108 | 3.0% |
| College Partnerships | 31,000 | 450 | 420 | 385 | 91.7% | 81 | 3.2% |
| Student Referrals | 19,000 | 350 | 320 | 275 | 85.9% | 69 | 3.4% |
| Organic Search | 14,000 | 250 | 225 | 195 | 86.7% | 72 | 3.8% |
| Community Groups | 16,000 | 200 | 185 | 165 | 89.2% | 97 | 4.0% |
| Paid Social | 93,000 | 680 | 580 | 340 | 58.6% | 274 | 12.2% |
| Creator Partners | 59,000 | 350 | 290 | 175 | 60.3% | 337 | 8.8% |

What I take from it:

- Paid Social and Creator Partners took **55% of spend and produced 27% of registered attendees**: ₹295 per attendee against ₹87 on the five peer-led channels.
- They account for **355 of the 575 confirmed no-shows**. Peer-led confirmed sign-ups attended at 86.5%, paid ones at 59.2%.
- **60 confirmed registrants reached the gate and were never verified as admitted** (30 denied, 30 pending), all sourced from Campus Ambassadors.
- **117 registrants were still waitlisted or interested at event start** while 23% of confirmed people did not come.
- The interaction log contains **no message to anyone after they registered** (the only post-registration events are 69 opt-outs). All 1,400 nurture emails went to people who had not yet registered.
- Referrals produced 350 registrations from 2,450 seeded ones: **0.14 referred per seeded sign-up**.
- College Partnerships has the weakest landing-session to form-start rate (16.0% against 22.5% overall).
- The warning signs were visible before the event: replaying the data, Paid Social passes an 8% opt-out limit on 14 March (9.4%), and by 11 April both paid campaigns cost 1.45x and 1.90x the blended cost per confirmed registration.

Limits of these facts: attribution is the recorded source campaign, not proof of causation; summed daily reach is not unique reach; the dataset is synthetic and names no city.

---

## 3. City choice: Bengaluru

**Fact.** Bengaluru Urban has more colleges than any other district in India: 1,106 in AISHE 2021-22, ahead of Jaipur (703), Hyderabad (491) and Pune (475). Karnataka's colleges average 413 enrolled students. [S1][S2]

**Why it matters for this plan.** The 2025 data says peer-led channels (ambassadors, college clubs, referrals) are three to four times cheaper per attendee than paid reach. Those channels scale with the number of colleges and clubs within travelling distance, which is the one thing Bengaluru has more of than any other Tier 1 city.

- **A1.** Addressable students ≈ 1,106 × 413 ≈ 4.6 lakh. This applies the state average to the district and ignores universities and stand-alone institutions, so it is a rough floor.
- **A2.** 60 partner colleges near the venue with about 1,500 students each ≈ 90,000 priority students. Neither number is in any source; they set the scope of the ambassador programme and must be replaced with a real list.

Even the stretch case needs under 4,000 registrations, less than 1% of A1, so audience size is not the binding constraint. Budget and gate capacity are.

---

## 4. Target model (slide 1)

Reproduce with `python3 strategy/model.py`.

**Framing assumptions**

- **A3.** CampusFest 2025 is last year's edition of this festival and its conversion rates carry over to the next one.
- **A4.** Budget is the same ₹3.0 lakh approved limit as the 2025 revised plan.
- **A5.** Registration is free. The dataset has no price or revenue field.

**Structure.** Two registrant classes with their own 2025 rates, because they behave differently:

| Class | Reg → confirmed | Confirmed → attended | Stuck (waitlisted or interested) |
|---|---|---|---|
| Peer-led (ambassadors, colleges, referrals, organic, community) | 92.1% | 86.5% | 3.0% of registrations |
| Paid (paid social, creators) | 84.5% | 59.2% | 6.2% of registrations |

`visitors = Σ class registrations × confirm rate × show rate + walk-ins`, with referral registrations = k × seeded registrations and treated as peer-led. With 2025 inputs this returns exactly 2,050.

**Budget (₹3,00,000)**

| Line | ₹ |
|---|---|
| Ambassadors + college partnerships at 2025 level | 73,000 |
| Ambassador league expansion (bet 1) | 37,000 |
| Reserve, released at week 6 to the best channel (modelled in bet 1) | 10,000 |
| Show-up engine (bet 2) | 20,000 |
| Squad referrals and day-2 loop (bet 3; 2025 spent 19,000) | 50,000 |
| Paid social + creators on pay-per-result terms (bet 4; 2025 spent 1,52,000) | 50,000 |
| Competition league (bet 5) | 30,000 |
| Organic search + community groups at 2025 level | 30,000 |

**Scenario inputs (all assumptions)**

| Input | 2025 fact | Base | Stretch |
|---|---|---|---|
| A6. Cost of added peer outreach vs 2025 average (₹75.3 per registration) | 1.0x | 1.5x | 1.2x |
| A7. Paid cost per registration | ₹147.6 | ₹147.6 | ₹110 |
| A8. Referred sign-ups per seeded sign-up (k) | 0.14 | 0.30 | 0.45 |
| A9. Share of stuck waitlisted/interested sign-ups cleared | 0% | 60% | 90% |
| A10. Reduction in no-shows from gate fix + reminders | 0% | 15% | 25% |
| A11. Extra walk-ins from the day-2 bring-a-friend pass | 0 | 100 | 225 |
| A12. Competition league costs the same per registration as added ambassador outreach and behaves like a peer channel | n/a | yes | yes |

On A10: the 60 people lost at the gate are 10% of all confirmed no-shows on their own, so a 15% cut needs reminders to add only about 5 points. Evidence that reminders reduce no-shows comes from healthcare appointment trials (one behavioural-insights trial reports a 19% cut in no-shows and cites a UK trial at 32%; a systematic review finds multiple notifications work better than single ones) [S4][S5]. That is a different setting, so I use it only as direction.

**Results**

| | 2025 | Base | Stretch |
|---|---|---|---|
| Impressions (at 2025 impressions per registration) | 10.3 lakh | 9.7 lakh | 12.1 lakh |
| Registrations | 2,800 | 3,173 | 3,954 |
| Confirmed | 2,500 | 2,960 | 3,727 |
| Attended (registered) | 1,925 | 2,551 | 3,266 |
| Walk-ins and day-2 friends | 125 | 225 | 350 |
| **Verified external visitors** | **2,050** | **2,776 (+35%)** | **3,616 (+76%)** |
| Show rate of confirmed | 77.0% | 86.2% | 87.6% |
| Cost per visitor | ₹134 | ₹108 | ₹83 |

**Base-case bridge** (levers applied in this order; steps rounded)

| Step | Visitors |
|---|---|
| 2025 actual | 2,050 |
| Cut paid and creator spend from ₹1.52 lakh to ₹50,000 | −424 |
| Ambassador league expansion incl. reserve | +379 |
| Competition league | +242 |
| Squad referrals, k 0.14 → 0.30 | +306 |
| Day-2 bring-a-friend | +100 |
| Clear waitlisted/interested | +52 |
| Gate fix and reminders | +72 |
| **Base case** | **2,776** |

**Sensitivity (base case)**

| Change | Visitors |
|---|---|
| Referral rate stays at 0.14 | 2,457 |
| Reminders and gate fix do nothing | 2,704 |
| Added peer outreach costs 2.0x instead of 1.5x | 2,592 |
| No day-2 loop | 2,676 |
| All four of the above together | 2,134 |
| Budget cut 20% to ₹2.4 lakh (drop competition league, reserve and ₹20,000 of expansion) | 2,202 |
| +0.05 on referral rate | +101 |
| No-show cut 25% instead of 15% | +48 |

The floor of 2,134 is still above 2025 because the reallocation away from low-show paid sign-ups does not depend on any new mechanic.

**Capacity.** Day 1 carried 1,430 of 2,050 visitors (70%). At that mix the base case needs room for about 1,940 people on the peak day and the stretch about 2,520. Venue capacity is not in the data (**A13**: to be confirmed). In 2025, 88 people were waitlisted while only 77% of confirmed people came, so the confirmation cap should be capacity ÷ expected show rate, not capacity.

---

## 5. Prioritisation (slide 2)

Score = base-case visitors × confidence ÷ budget in ₹ thousand. Visitors are the bridge steps above. **Confidence is my judgement (A14):** 0.8 for a leak observed in the data, 0.7 for a proven channel being scaled, 0.6 for a proven channel on new terms, 0.5 for a proven mechanic with a new incentive, 0.4 for an untested idea.

| Rank | Bet | Visitors | Budget ₹ | Confidence | Score | Call |
|---|---|---|---|---|---|---|
| 1 | Ambassador league | 379 | 47,000 | 0.7 | 5.6 | Double down |
| 2 | Show-up engine | 124 | 20,000 | 0.8 | 5.0 | Double down |
| 3 | Squads and day-2 loop | 406 | 50,000 | 0.5 | 4.1 | Big bet with a kill switch |
| 4 | Pay-per-result ads and creators | 280 | 50,000 | 0.6 | 3.4 | Cut 67% and cap |
| 5 | Competition league | 242 | 30,000 | 0.4 | 3.2 | Small test, stage-gated |

Bet 4 is scored on what its retained ₹50,000 still delivers (about 280 visitors, measured by removing it from the base case). The −424 on the slide is the net effect of cutting ₹1.02 lakh, which is what pays for bets 1, 2, 3 and 5.

Rejected: cold prospecting ads (₹274 per attendee, 12.2% opt-outs), flat-fee creator posts (₹337 per attendee), more email to cold leads, outdoor and print that cannot be tied to a verified entry.

Overlap and dependencies: referrals multiply whatever the other bets seed, so bet 3 underdelivers if bets 1, 4 and 5 do; the show-up engine lifts every registration, so it and the ambassador league start first.

## 6. Signals and thresholds (slide 3)

The thresholds on the slide are assumptions set against 2025 baselines (ambassador + college cost per registration ₹75, show rate 77%, referral rate 0.14, paid cost per registration ₹148, peer opt-out 3 to 4%). They are starting points to be revised after two weeks of data, and the equivalent rules in the product are editable for that reason.

---

## 7. The product

```
index.html, css/            static shell
js/engine.js                all metrics, diagnosis, verdicts, projection, query layer (pure functions)
js/store.js                 persistence in the browser (IndexedDB), seed, export/import, reset
js/xlsx-import.js           reads an uploaded dataset .xlsx with browser built-ins
js/charts.js                SVG charts
js/ai.js                    analyst: tool definitions, tool execution, model loop
js/app.js                   UI
api/chat.js                 serverless proxy to NVIDIA's NIM chat completions API
vercel.json                 framework preset Other, 60 s limit for api/chat.js
data/seed.json              the original dataset, raw rows (import copies kept so de-duplication is real)
data/Attendee Dataset (original).xlsx
strategy/model.py           target model; strategy/make_seed.py builds seed.json from the xlsx
tests/                      engine tests, browser test, mock model
```

| Brief | Where it is |
|---|---|
| 1. Measure | Overview: funnel, goals vs actuals, budget, pace, projection. Campaigns: KPIs, costs, conversion rates, weekly trends |
| 2. Diagnose | Campaigns: stage-conversion heat map against the portfolio, bottleneck per campaign, 7-day movers. Overview: where people are lost |
| 3. Decide | Decisions: scale/change/stop/hold verdict with evidence, editable rules, budget what-if, targets |
| 4. Execute | Campaign editor, daily activity log, target versions, task board with owners and due dates. Every change is saved and recomputes every page |
| 5. AI analyst | Side panel on every page |

**The date control.** The dataset's Read me defines a snapshot as "the end of the selected day". The date scrubber applies that everywhere, so the tool can replay what the team knew on any day and nothing from a later date leaks into an earlier view.

**Metric rules** (from the dataset's Read me, implemented in `engine.js`): rows repeating a stable ID count once; only `external` people count; status = latest history version effective by the date; attendance = distinct external people with an admitted and verified check-in; daily marketing rows are anonymous events, never people; timestamps are IST and compared as plain ISO text so no timezone conversion can move a day boundary.

**Verdict rules** (defaults, editable): *stop* if cost is at least 1.3x the portfolio and there is a quality flag (opt-outs above 8%, or after the event a show rate under 65%); *scale* if cost is at most 0.85x with no flag; *change* if there is a flag, a bottleneck stage under 80% of the portfolio rate, or cost above 1.1x; otherwise *hold*; *insufficient data* under 30 registrations or 14 active days. Cost means cost per confirmed registration before the event and cost per verified attendee after it.

**Projection** (before the event only): registrations so far + trailing-14-day daily rate × days to the event, × current confirm rate, × expected show rate, + expected walk-ins. The show rate (default 0.75) and walk-ins (default 0) are settings, labelled as assumptions on screen, because no attendance exists before the event. For reference, one event-platform study puts median no-shows at about 28% for free events and 20% overall [S3]; CampusFest 2025 came in at 23%.

### How the analyst works

The model never receives the tables. It is given nine tools that run the same engine as the dashboard, so a chat answer cannot disagree with a chart:

`get_snapshot`, `get_campaign_performance`, `get_trend`, `query_data` (filter, group and aggregate any table as of any date), `simulate_reallocation`, `calculate` (exact arithmetic), `list_tasks`, `propose_tasks`, `propose_campaign_change`.

- **Grounded.** The system prompt requires every number to come from a tool call in the current turn, because the data can change between turns. Each answer has an expandable list of the lookups behind it.
- **Changed data and unfamiliar questions.** Tools read the current workspace, including uploaded datasets and edits. `query_data` covers questions no fixed report anticipates.
- **Calculations.** Aggregation happens in code. Derived arithmetic goes through `calculate`, a small parser that accepts only numbers and operators.
- **Uncertainty.** The prompt lists what the dataset does not contain (demographics, colleges, price, capacity, reasons for cancellation, unique reach, multi-touch paths and so on). A query for a missing field returns an error naming the real fields, which the model is told to report as "not in data". Answers label evidence, assumption and missing data.
- **Execution.** `propose_tasks` and `propose_campaign_change` create nothing. They show a card; only the user's Confirm writes to the board or the campaign, and the outcome is passed back to the model on the next turn.
- **No canned answers.** If the model or the network fails, the chat shows the error. There is no scripted fallback reply.
- **Model.** `nvidia/nemotron-3-super-120b-a12b`, which NVIDIA describes as built for agentic reasoning and tool calling, with reasoning set to low because the tools do the arithmetic. Any tool-calling chat model on build.nvidia.com can be substituted through `NVIDIA_MODEL`.

---

## 8. What was tested, and what was not

| Check | Result |
|---|---|
| Engine against an independent pandas computation (funnel, campaign table, snapshots at four dates, queries, edits) | 7 of 7 tests pass (`npm test`) |
| Browser test in headless Chrome (`tests/run-ui.sh`): time travel, edit and add activity, persistence across reload, rules, targets, what-if, tasks, the full chat tool loop with task confirmation and follow-up, hidden inline reasoning, an unanswerable question, an empty model reply, a model that recovers after two busy replies, a slow model, a persistently busy model, an HTML error page from the model host, failed turns dropped from history, chat restored after reload, re-upload of a changed dataset (2,002 visitors, new goal and budget), rejection of a malformed upload, reset, phone-width layout | 34 of 34 checks pass |
| Dataset import | re-uploading the original .xlsx reproduces `seed.json` field for field |
| Slide arithmetic | every figure regenerated by `strategy/model.py` |

**Not tested.** The build environment had no outbound network and no API key, so two things were never exercised against the real service:

1. **The live NVIDIA call.** The chat loop was tested against `tests/mock-nim.mjs`, which enforces the request rules taken from NVIDIA's documentation: bearer key, `stream: false` (the endpoint streams by default), OpenAI-style tool definitions, the Nemotron reasoning flags, and every tool result tied by `tool_call_id` to a call the model made [S6][S7]. Answer quality, how reliably the model chooses tools, and the free tier's rate limit (widely reported as about 40 requests a minute, not published by NVIDIA) are unverified until the first deployed conversation.
2. **The deployed function with a real key.** The static site and the function's health check are confirmed live on Vercel (`/api/chat` answers, using the documented `GET`/`POST` exports with `"type": "module"` [S8]). The `POST` path has not yet completed a real model call there.

Before submitting: deploy, run the demo script in section 1 end to end, and fix anything the real model does differently.

**Provider history (29 Nov 2026).** The first deployment used Google's Gemini API. Its first live question failed with a bare HTTP 504 from the hosting platform; after a timeout, a lower reasoning setting and readable errors were added, the next attempt returned Gemini's own HTTP 503 ("This model is currently experiencing high demand"). The analyst was then moved to NVIDIA's hosted NIM API. What carried over: a 50-second budget per call, up to three retries with exponential backoff on 429, 500, 502 and 503, an explicit 60-second function limit in `vercel.json` [S9], and one log line per call with status, attempts and duration. The NVIDIA version has not yet answered a live question.

## 9. Fallbacks in the system (all of them)

| Situation | What happens |
|---|---|
| Browser blocks IndexedDB | The app runs in memory and shows a banner that changes will be lost when the tab closes |
| `NVIDIA_API_KEY` missing, API error, empty model reply | The chat shows the error text. Nothing is answered from a script |
| Model does not finish within 10 tool rounds | The turn stops with a message asking for a narrower question |
| NVIDIA answers 429, 500, 502 or 503 | The proxy retries up to three times (after about 1, 2 and 4 seconds) within the 50-second budget, then passes the error on with the number of tries |
| The model takes longer than 50 seconds in total | The proxy stops waiting and the chat shows a message saying so |
| `NVIDIA_REASONING` not set | Low reasoning is requested (`enable_thinking` with `low_effort`). Set it to `default` to send no reasoning flags, for a model that rejects them |
| The hosting platform returns an error page instead of JSON | The chat shows the status, says the platform (not the model) failed, and quotes the first 160 characters |
| `NVIDIA_MODEL` not set | Uses `nvidia/nemotron-3-super-120b-a12b` |
| The model writes its reasoning inline in `<think>` tags | The tags and their content are removed before the answer is shown or stored |
| The model sends tool arguments that are not valid JSON | The tool is not run; the model is told to call it again with a JSON object |
| A saved chat from the earlier Gemini version | It cannot be replayed in the new format, so the chat starts empty |
| NVIDIA queues a request (HTTP 202) instead of answering | Reported as "send again"; the proxy does not poll for the queued result |
| Uploaded dataset has a missing sheet or column | Rejected with the reason; the current data is left untouched |
| A date outside the data range | Clamped to the range in the UI; tools add a note saying no data exists there |
| A ninth or later campaign | Drawn in neutral grey, since only eight validated chart colours exist |
| A blank or non-numeric count in a daily activity row | Counted as 0 in sums |
| The analyst omits a date | The command-center date is used, and the answer is told to state it |
| The analyst proposes a task with an unknown priority | Stored as medium; an unknown owner, campaign or date is rejected back to the model instead |
| A chat turn fails part-way | That turn is removed from the history so the next question starts clean |
| First visit, or after Reset | The original dataset is loaded from `data/seed.json`, with four sample tasks marked "sample" |

## 10. Known limitations

- **Storage is per browser.** Edits, tasks and chat live in the visitor's IndexedDB. Two reviewers do not see each other's changes, and there are no accounts. This was a deliberate trade: every reviewer gets a clean, working copy with no database to fall asleep, at the cost of shared state. A hosted database (for example Supabase) is the next step for a real team.
- **The proxy is open.** Anyone with the URL can spend the NVIDIA key's rate limit. It forwards only to the configured model and caps request size, but has no auth or rate limit of its own.
- **Person-level rows are not editable in the UI.** Campaigns, daily activity, targets, rules and tasks are. Registrations and check-ins change by uploading a dataset.
- **Verdicts use average cost.** Marginal cost and incrementality are unknown from this data; the Decisions page and the analyst both say so.
- **Dataset upload expects the original layout** (.xlsx, same sheet and column names). CSV upload is not supported.
- **Light theme only.** Charts carry direct labels and a table view because four of the chart colours sit under 3:1 contrast on white.
- **The strategy rests on one synthetic year** and on assumptions A1 to A14. The thresholds exist so that a wrong assumption shows up in week 2 rather than at the gate.

## 11. Tools used

| Tool | Use | Plan |
|---|---|---|
| Claude (Anthropic) | Data analysis, the target model, all application code, tests and this document, under my direction | `[your plan]` |
| NVIDIA NIM API (build.nvidia.com), `nvidia/nemotron-3-super-120b-a12b` | The embedded analyst | Free developer endpoint, intended for prototyping |
| Vercel | Hosting and the one serverless function | Hobby (free) |
| Python (pandas, openpyxl), Node.js, Playwright | Verification and tests | Open source |

Nothing was reused from templates or component libraries; the app has no runtime dependencies. What I verified myself: `[list what you checked by hand before submitting]`.

## 12. Sources

- **[S1]** AISHE 2021-22 district college counts, as reported by PTI: https://thesouthfirst.com/pti/karnataka-has-3rd-highest-number-of-colleges-in-india-aishe-report/
- **[S2]** AISHE 2021-22, Karnataka average college enrolment of 413 and the Bengaluru Urban count, Deccan Herald: https://www.deccanherald.com/india/karnataka/state-s-gross-enrolment-ratio-up-by-0-2-in-2021-22-2867728
- **[S3]** PheedLoop Event Data Lab Report #05, no-show rates for free and paid events: https://pheedloop.com/blog/event-data-lab-report-5
- **[S4]** NSW Behavioural Insights Unit, reminder messages and missed appointments: https://www.nsw.gov.au/departments-and-agencies/behavioural-insights-unit/blog/using-reminders-to-cut-missed-hospital-appointments
- **[S5]** "Using digital notifications to improve attendance in clinic: systematic review and meta-analysis" (PubMed 27798006): https://pubmed.ncbi.nlm.nih.gov/27798006/
- **[S6]** NVIDIA API reference for `nvidia/nemotron-3-super-120b-a12b` (endpoint, parameters, reasoning flags): https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-3-super-120b-a12b-infer
- **[S7]** NVIDIA NIM, function (tool) calling: https://docs.nvidia.com/nim/large-language-models/1.15.0/function-calling.html
- **[S8]** Vercel Functions API reference: https://vercel.com/docs/functions/functions-api-reference
- **[S9]** Vercel, configuring function duration: https://vercel.com/docs/functions/configuring-functions/duration
- Dataset: `Attendee Dataset.xlsx`, RISA Growth APM assignment (synthetic; CampusFest 2025).
