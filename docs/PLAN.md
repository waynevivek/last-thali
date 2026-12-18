---
template: sheet
theme: auto
title: "LastThali: your 4-day build plan"
subtitle: "Winter Hacks 2026 · 3–4 builders · Frontend, backend and AI voice covered · AWS account ready"
cols: 3
source: tailored build sheet
---
Build the handoff, not just the listing. A caterer speaks in Hinglish, AI turns it into a safe pickup, and a server-side claim race picks exactly one volunteer. That is the demo.

## A The bet and the owners
**User:** A winter-wedding caterer at 10:40 PM with 80 untouched, sealed veg meals.

**Promise:** Route safe surplus to nearby night shelters before the cutoff, with a volunteer on the way.

**Hard part:** One pickup, many volunteers. Exactly one wins. A dropout reopens it. AI must never decide food safety or the winner.

| Owner | Job |
|---|---|
| Frontend lead | Caterer voice flow, shelter feed, volunteer pickup, error states. |
| Backend lead | SAM app, DynamoDB, atomic claims, watchdog, race test. |
| AI voice lead | Transcribe, Bedrock, Polly, Hinglish extraction, audio brief, fallbacks. |
| Platform and demo lead | Amplify, env, CORS, alerts, playtest, video, README. With three people, share this load. |

**Cut from v1:** payments, chat, ratings, NGO KYC, route optimisation, image-based food checks, phone-call alerts.

**AI boundary:** AI handles language: speech to draft, pickup brief, nudge text. Code handles cutoffs, matching and claims. Say this in the demo.

## B The core loop, with AI where it earns its place {span=2}
```flow LR
(Caterer speaks) -> [AI draft]: Transcribe + Bedrock
[AI draft] -> (Caterer confirms): edit and post
(Caterer confirms) -> (Shelter claims): stock reserved
(Shelter claims) -> (Volunteer race): one claim wins
(Volunteer race) -> (Handoff): brief, code, impact
```
- **Speak, don't type:** the caterer holds the mic for 15 seconds. Transcribe returns Hindi or Indian English text. Bedrock extracts quantity, food type, prepared time, pickup window and address.
- **Human confirms:** show a draft with low-confidence fields marked. The caterer fixes them and taps post. AI never posts on its own.
- **Pickup brief:** after a volunteer wins, Bedrock writes two Hinglish lines with gate, cutoff and a checklist. Polly turns it into an MP3.
- **Nudge on dropout:** the deterministic engine picks the next volunteer. Bedrock drafts the message. The model never awards the pickup.
- **Safety stays human:** a caterer checklist covers sealed, veg and prepared time. AI does not certify food safety.

## C Claim race: one winner, never two {span=3}
```sequence num
Shelter -> API: claim 50 meals
API -> DynamoDB: reserve if remaining >= 50
DynamoDB --> API: 50 reserved, 30 left
Volunteer A -> API: claim pickup
Volunteer B -> API: claim pickup
API -> DynamoDB: conditional claim write
DynamoDB --> API: A wins
DynamoDB --> API: B gets ConditionalCheckFailed
API --> Volunteer A: 200, pickup brief
API --> Volunteer B: 409, winner and ETA
API --> Shelter: poll shows A en route
```
- **Stock race:** update `remaining` with `ConditionExpression: remaining >= :qty`. A shortfall gets `409` with meals left.
- **Volunteer race:** update the pickup with `attribute_not_exists(volunteerId) AND #status IN (:shelterClaimed, :reopened)`. One winner.
- **Re-route:** on drop (`POST /pickups/{id}/drop`) or watchdog `eta + grace`, execute `REMOVE volunteerId, eta` and `SET #status = :reopened` so future re-claims pass `attribute_not_exists(volunteerId)`. Notify the next volunteer. Keep the safety cutoff.
- **Delivery code:** the shelter holds a 4-digit code (never returned in volunteer-facing responses). The volunteer enters it to mark `Delivered` with condition `#status = :pickedUp AND code = :code`. This blocks fake handoffs.
- **Test:** fire two parallel claims. Assert exactly one `200` and one `409`. Put the test output in the README and video.

## D Architecture and the voice pipeline {span=2}
```flow LR
(Three phones) -> [Amplify Hosting]: React app
[Amplify Hosting] -> [API Gateway]: HTTPS
[API Gateway] -> [Lambda]: router
[Lambda] -> [(DynamoDB)]: atomic writes
[Lambda] -> [S3]: audio files
[Lambda] -> [Telegram or SES]: alerts
[EventBridge Scheduler] -> [Lambda]: watchdog each minute
```
- **Frontend:** React + Vite on Amplify Hosting. Three role views, mobile-first. Use `sessionStorage` so one laptop can run caterer, shelter and volunteer tabs, plus `VITE_API_MODE=mock|live` against `docs/api-contract.yaml`.
- **Backend:** one AWS SAM `template.yaml` locked to **`ap-south-1` (Mumbai)** for the API, Lambda, three tables, audio bucket and schedule. Keep the Lambda outside a VPC.
- **Voice input:** record 15 seconds in the browser (`webm` on Chrome, `mp4` on Safari), send base64 via `POST /voice/start` (S3 audio + Transcribe + `voice-jobs/{jobId}.json`), and poll `GET /voice/{jobId}` every 2s. Surface **"Use sample note"** at 20s and allow live polling up to 35s before timing out; typed/manual fallback stays one tap away.
- **Voice brief:** Bedrock writes the Hinglish brief. Polly `ap-south-1` (`Engine: "neural"`, `VoiceId: "Kajal"`, bilingual `hi-IN`/`en-IN`) renders an MP3 to S3. Cap inline generation at 4s and fall back to a deterministic template + pre-cached generic S3 MP3.
- **Reliability:** request Bedrock and Transcribe access today. Pre-record one sample voice note. Cache a generic brief. Never let model latency block posting or claiming.
- **Alerts:** use a Telegram bot for a live phone ping. SES email needs verified addresses in the sandbox. SNS SMS to Indian numbers usually needs DLT registration.

## E Three tables and the routes that matter {span=3}
| Table | Key | Fields that matter |
|---|---|---|
| `Listings` | `id` (PK); GSI `status + pickupBy` | quantity, remaining, preparedAt, pickupBy, lat, lng, sealed, veg, source, transcriptKey |
| `Pickups` | `id` (PK) | listingId, shelterName, quantity, volunteerId, eta, status, code, version |
| `Events` | `pickupId` (PK), SK `at#id` | type, actor, message, at |

| Route | Who | Job |
|---|---|---|
| `POST /voice/start` | Caterer | Accept base64 audio + `mediaFormat` (`webm`/`mp4`/`wav`/`ogg`), write S3 audio + `voice-jobs/{jobId}.json`, start Transcribe, return `202 { jobId, status: "processing" }`. |
| `GET /voice/{jobId}` | Caterer | Poll Transcribe status; run Bedrock extraction once when complete, cache to S3 job JSON, return `processing`, `ready` (draft + confidence), or `failed`. |
| `POST /listings` | Caterer | Create a confirmed listing (human safety checklist required) and set the cutoff. |
| `GET /listings?status=open` | All | Feed sorted by closing soon and distance. |
| `GET /pickups` | All | List pickups by `listingId`, `shelterId`, or `volunteerId` for refresh restore (`code` only returned for owning shelter). |
| `GET /pickups/{id}` | All | Pickup detail + `Events` timeline (`code` omitted for volunteers). |
| `POST /listings/{id}/claims` | Shelter | Reserve meals atomically (`remaining >= :qty AND #status = :open AND pickupBy > :now`). `200` returns pickup with 4-digit `code`; `409` returns `INSUFFICIENT_STOCK` / `LISTING_EXPIRED` with `remaining`. |
| `POST /pickups/{id}/claim` | Volunteer | Win with `attribute_not_exists(volunteerId) AND #status IN (:shelterClaimed, :reopened)`. `200` returns pickup (**no `code`**) + `brief`; `409` returns winner and ETA. |
| `POST /pickups/{id}/drop` | Volunteer | Conditional drop (`REMOVE volunteerId, eta`, `SET #status = :reopened`) and notify the next volunteer. |
| `POST /pickups/{id}/status` | Volunteer, shelter | Move to `EnRoute`, `PickedUp`, or `Delivered`. Delivery checks `#status = :pickedUp AND code = :code` (`409 INVALID_CODE` on mismatch). |
| `GET /impact` | All | Meals rescued, shelters served, pickups completed, re-routes. |

**Watchdog, every minute:** expire past `pickupBy`; reopen `Assigned` or `EnRoute` pickups past `eta + grace` (executing `REMOVE volunteerId, eta` + `SET #status = :reopened`); notify the next volunteer. **Auth:** start with seeded demo profiles; add Cognito only if the core is done by Saturday noon.

## Locked Engineering Decisions

Full schemas and `200`/`409` envelopes live in [`docs/api-contract.yaml`](api-contract.yaml).

1. **Async voice split (no 4th table):** `POST /voice/start` (base64 + `mediaFormat`, supporting Chrome `webm` and Safari `mp4`) writes audio and `voice-jobs/{jobId}.json` to S3 and starts Transcribe (`202`); `GET /voice/{jobId}` polls and caches Bedrock's draft JSON to S3. Avoids API Gateway's 29s timeout and keeps exactly 3 DynamoDB tables.
2. **Region lock:** entire SAM stack in **`ap-south-1` (Mumbai)** with Polly `Engine: "neural"`, `VoiceId: "Kajal"` (Generative `Arjun`/`Kiara` are unavailable in `ap-south-1`; single-region keeps latency low and IAM simple).
3. **Atomic contracts & `code` privacy:** exact `200`/`409` JSON envelopes with machine-readable `error` codes (`INSUFFICIENT_STOCK`, `LISTING_EXPIRED`, `ALREADY_CLAIMED`, `INVALID_STATUS`, `INVALID_CODE`, `INVALID_TRANSITION`, `NOT_OWNER`); `REMOVE volunteerId, eta` on both drop and watchdog reopen; `code` is stripped from all volunteer-facing responses; delivery enforces `#status = :pickedUp AND code = :code`.
4. **Lag & failure fallback ladder:** voice polling runs every 2s — surface **"Use sample note"** at **20s** (visibly tagged `Sample demo draft`, still requiring human edit + safety checklist before posting), while continuing live polling up to **35s** before timing out. Pickup briefs cap Bedrock/Polly at **4s** inline and fall back to a deterministic template + pre-cached generic S3 MP3 (`brief.cached: true`).
5. **Parallel-build freeze:** single OpenAPI 3.1 contract at `docs/api-contract.yaml` + `VITE_API_MODE=mock|live` adapter in `frontend/` returning identical shapes — no codegen pipeline.

## F Four-day sprint {span=1}
```timeline v
*Thu 17 | Skeleton and AI spike | Check in and verify every student. Create the public repo and set a Budgets alarm. Request Bedrock and Transcribe access. Deploy one listing and one AI draft.
Fri 18 | Core loop | Ship stock reservation, volunteer claim with 409, drop, delivery code and events timeline. Freeze the API at noon. Add the Polly pickup brief. Play a three-tab round.
Sat 19 | Hard part and polish | Add watchdog re-route, race test, refresh restore and error states. Run a real 5–6 person playtest. Freeze at 4 PM. Record a rough demo.
*Sun 20 | Record and submit | Rehearse twice. Record the 3:00 video and a backup. Upload to YouTube. Submit by 6 PM IST. Verify every student profile.
```

## G 3:00 demo script {span=2}
| Time | Beat | What the judges see |
|---|---|---|
| 0:00–0:20 | The moment | 10:40 PM. A winter wedding ends with 80 sealed veg meals. Asha Night Shelter, 2 km away, has no dinner. |
| 0:20–0:45 | Speak the listing | The caterer speaks Hinglish. Transcribe and Bedrock draft the listing. She confirms 80 meals, veg, sealed, pickup by 00:15. |
| 0:45–1:15 | Shelters claim | Asha claims 50. Roti Bank claims 30. A third shelter sees "0 left." The stock drops atomically. |
| 1:15–1:50 | The race | Two volunteers tap the same pickup. Priya wins. Arjun sees "Too late: Priya, ETA 11:05." A premature claim gets "Need 2 more." |
| 1:50–2:15 | Re-route and handoff | Priya drops. The pickup reopens. Arjun claims it, hears the Hinglish brief, and enters Asha's code. Impact updates. |
| 2:15–2:40 | Where AWS fits | One diagram: Amplify, API Gateway, Lambda, DynamoDB conditional writes, EventBridge, Transcribe, Bedrock, Polly, S3. |
| 2:40–2:55 | Proof and repo | Show the real playtest count. What comes next: verified NGOs, Cognito, more languages. Repo link. |

The race is the money shot. Record it live with two tabs or two phones. Keep one backup take and stay under 3:00.

## H Why this wins
| Criterion | Your edge |
|---|---|
| Idea and impact | A winter-wedding surplus and a night shelter 2 km away. The voice flow fits a caterer with full hands at 10:40 PM. |
| Built on AWS | DynamoDB conditional writes pick one winner. Transcribe, Bedrock, Polly and S3 handle the voice. EventBridge reopens late pickups. |
| Design and usability | Three clear roles. AI drafts, the human confirms. A lost claim names the winner and the ETA. |
| Execution | A full loop works: voice draft, stock claim, volunteer race, re-route, delivery code, impact. |
| Demo video | The voice draft and the blocked second claim are memorable. AWS appears in 25 seconds. |

**What AI changes:** every team can generate an idea, screens and boilerplate. Few teams can show a live claim race, a Hinglish voice-to-listing flow, a real playtest and a clean 3:00 story.

**Your three edges**
1. **Specific moment:** speak once, hands free, at the exact time a caterer cannot type.
2. **Correctness:** AI never decides the winner or food safety. DynamoDB does the claim; a human does the checklist.
3. **Proof:** race test output, real playtest, and a demo with two memorable moments.
