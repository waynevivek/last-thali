<div align="center">

# LastThali

### Voice-first surplus food handoff for winter weddings

A caterer speaks in Hinglish. AI drafts a safe listing, the caterer confirms it, shelters reserve meals atomically, and DynamoDB picks exactly one volunteer — with a 4-digit code to verify the handoff.

[![CI](https://github.com/waynevivek/last-thali/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/waynevivek/last-thali/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-15803d.svg)](LICENSE)
[![Node 22+](https://img.shields.io/badge/node-22%2B-5FA04E.svg)](https://nodejs.org/)
[![AWS SAM](https://img.shields.io/badge/AWS-SAM-FF9900.svg)](backend/template.yaml)
[![Region: ap-south-1](https://img.shields.io/badge/AWS%20Region-ap--south--1-232F3E.svg)](backend/template.yaml)

[Overview](#screens) · [How it works](#how-it-works) · [Quick start](#quick-start) · [API](#api-overview) · [Testing](#testing-and-verification) · [Docs](docs/PLAN.md)

</div>

---

## The moment

It's 10:40 PM at a winter wedding in Rohini, Delhi. The caterer has **80 untouched, sealed vegetarian thalis** left. Two kilometres away, Asha Night Shelter still has no dinner for tonight. The pickup window closes at midnight.

Phone calls and group chats lose track of who is coming, how many meals are actually left, and whether the food reached the shelter. LastThali closes that loop in one mobile-first app with three roles:

- **Caterer** speaks a 15-second Hinglish note → AI drafts the listing → the caterer edits, ticks the sealed/vegetarian/prepared-time safety checklist, and posts it.
- **Shelter** reserves meals atomically and receives a private 4-digit delivery code.
- **Volunteer** claims the pickup in a server-side race — exactly one winner — gets a Hinglish brief, and confirms delivery by entering the shelter's code.

The hard part is not the listing. It is making **one pickup with many volunteers** produce **one winner, never two**, and keeping that guarantee when someone drops or goes quiet.

---

## Screens

<p align="center">
  <img src="docs/assets/shelter-reservation.png" alt="Shelter feed showing 50 meals reserved, the 4-digit delivery code, and the pickup timeline" width="880" />
</p>
<p align="center"><em>Shelter view — atomic reservation, private 4-digit delivery code, and live pickup timeline. Capture from the local app running in mock mode.</em></p>

| Caterer — voice to verified listing | Volunteer — active pickup |
| :---: | :---: |
| [![Caterer voice draft with transcript, flagged low-confidence fields, and safety checklist](docs/assets/caterer-voice-draft.png)](docs/assets/caterer-voice-draft.png) | [![Volunteer active pickup with Hinglish brief and handoff controls](docs/assets/volunteer-active-pickup.png)](docs/assets/volunteer-active-pickup.png) |
| Hinglish transcript, low-confidence fields highlighted, and a required human safety checklist before posting. | Active pickup with quantity, shelter, ETA, Hinglish brief (cached fallback shown), and status controls. |

| Volunteer — stale claim rejected | Volunteer — code-verified delivery |
| :---: | :---: |
| [![Volunteer sees ALREADY_CLAIMED with winner Priya and ETA](docs/assets/volunteer-claim-race.png)](docs/assets/volunteer-claim-race.png) | [![Delivery receipt showing 50 meals rescued and verified delivery code](docs/assets/volunteer-delivery-receipt.png)](docs/assets/volunteer-delivery-receipt.png) |
| Losing a claim race returns `409 ALREADY_CLAIMED` with the winner and their ETA — never the delivery code. | Entering the shelter's code completes the handoff and updates live impact metrics. |

<details>
<summary><strong>Mobile layout (390 px wide)</strong></summary>

<p align="center">
  <img src="docs/assets/mobile-shelter-reservation.png" alt="Mobile screenshot of the shelter reservation screen" width="320" />
</p>

</details>

> All screenshots were captured from the running app in its default mock mode (`VITE_API_MODE=mock`). The "Demo data" chip is part of the UI.

---

## How it works

```mermaid
flowchart LR
  subgraph Client["React + Vite app (mobile-first)"]
    UI["Caterer · Shelter · Volunteer views"]
    Mock["Mock adapter<br/>localStorage, no AWS"]
    Live["Live adapter<br/>HTTP API"]
    UI --> Mock
    UI --> Live
  end

  Live --> APIGW["API Gateway HTTP API"]
  APIGW --> Lambda["Lambda router + handlers"]
  Lambda --> DDB[("DynamoDB · 3 tables<br/>Listings · Pickups · Events")]
  Lambda --> S3[("S3 audio bucket<br/>voice jobs + pickup briefs")]
  Lambda --> AI["Transcribe · Bedrock Nova Micro<br/>Polly Kajal neural"]
  Lambda --> TG["Telegram Bot API"]
  Scheduler["EventBridge Scheduler<br/>every minute"] --> Watchdog["Watchdog Lambda"]
  Watchdog --> DDB
  Watchdog --> TG
```

### The three-step loop

1. **Speak → safe draft → human post.**
   The browser records up to 15 seconds (`webm` on Chrome, `mp4` on Safari) and posts base64 audio to `POST /voice/start`. Transcribe produces a transcript; Bedrock (`apac.amazon.nova-micro-v1:0`) extracts a structured draft in S3 and caches it. Polling runs every 2 seconds: a cached sample draft is offered at 20 seconds, and polling times out at 35 seconds. The caterer can always switch to typed entry. Nothing is posted until the caterer confirms the **sealed**, **vegetarian**, and **prepared time** checklist.
   Live browser speech recognition is also supported: a browser transcript goes straight to the same extraction/draft pipeline when AWS Transcribe is unavailable.

2. **Reserve stock atomically.**
   A shelter reserves meals with a single DynamoDB conditional update:

   ```text
   remaining >= :qty  AND  #status = :open  AND  pickupBy > :now
   ```

   One request wins; concurrent requests get `409 INSUFFICIENT_STOCK` with the exact meals remaining. A 4-digit delivery code is generated and is returned only to the owning shelter.

3. **Race for the pickup, then prove the handoff.**
   Volunteers claim with:

   ```text
   attribute_not_exists(volunteerId)  AND  #status IN (:shelterClaimed, :reopened)
   ```

   DynamoDB gives the pickup to exactly one volunteer. Losers get `409 ALREADY_CLAIMED` with the winner's name and ETA, and no delivery code ever appears in a volunteer-facing response. The winner receives a Hinglish brief — Bedrock text plus a Polly Kajal neural MP3 — capped at 4 seconds inline, with a deterministic text brief and pre-cached audio fallback.

```mermaid
sequenceDiagram
  participant A as Volunteer A
  participant B as Volunteer B
  participant API as LastThali API
  participant DB as DynamoDB

  A->>API: POST /pickups/{id}/claim
  B->>API: POST /pickups/{id}/claim
  API->>DB: Conditional update (no volunteerId yet)
  DB-->>API: A wins
  DB-->>API: B condition fails
  API-->>A: 200 pickup + Hinglish brief (no code)
  API-->>B: 409 ALREADY_CLAIMED winner + ETA
```

### Dropouts and cutoffs are deterministic

- **Volunteer drops** (`POST /pickups/{id}/drop`): `REMOVE volunteerId, eta` and `SET #status = :reopened`, append an event, and nudge the next volunteer. The safety cutoff is preserved.
- **Watchdog** (EventBridge Scheduler, every minute): expires listings and pickups past `pickupBy`, reopens overdue `Assigned`/`EnRoute` pickups after `eta + grace` with the same cleanup clause, and notifies the next volunteer via Telegram (or logs the nudge when Telegram is not configured).
- **Delivery code** (`POST /pickups/{id}/status` → `Delivered`): succeeds only when `#status = :pickedUp` and the submitted code matches the stored code. Wrong codes return `409 INVALID_CODE`.

### AI boundary

| AI handles language | Deterministic code handles trust |
| --- | --- |
| Speech-to-draft extraction (Transcribe + Bedrock, or browser transcript) | Cutoffs, stock reservation, claim races, reopen cleanup |
| Hinglish pickup brief text + Polly audio | 4-digit delivery code generation and verification |
| Dropout nudge text | Winner selection, ETA, status transitions, impact counts |

Food safety remains human: the caterer's checklist is required, and AI never certifies a meal as safe or awards a pickup.

---

## Tech stack

| Layer | What it uses |
| --- | --- |
| **Frontend** | React 19, Vite 6, TypeScript 5.7, mobile-first CSS design system (`DESIGN.md`), Vitest 3 + Testing Library |
| **Backend** | Node.js 22 ESM, AWS SAM, one Lambda router + one watchdog Lambda (arm64, outside a VPC for fast cold starts) |
| **API** | Amazon API Gateway HTTP API (`ap-south-1`), OpenAPI 3.1 contract in `docs/api-contract.yaml` |
| **Data** | Exactly **3 DynamoDB tables**: `Listings` (with `status + pickupBy` GSI), `Pickups`, `Events` — all pay-per-request |
| **Voice & AI** | Amazon Transcribe, Amazon Bedrock (`apac.amazon.nova-micro-v1:0`), Amazon Polly (`Kajal`, neural, `ap-south-1`), private S3 audio bucket |
| **Automation & alerts** | EventBridge Scheduler minute watchdog, Telegram Bot API dropout nudges, S3 lifecycle expiry for voice job artifacts |

**Mock-first development:** the frontend defaults to `VITE_API_MODE=mock`, a localStorage-backed adapter that mirrors the live API's responses and race semantics. That means the whole demo runs locally with no AWS account, and the same UI can switch to the deployed API by setting two environment variables.

---

## Quick start

**Prerequisites:** Node.js 22+ and npm. AWS SAM CLI and AWS credentials are only needed for deploying the backend.

### 1. Run the frontend in mock mode (no AWS required)

```bash
git clone https://github.com/waynevivek/last-thali.git
cd last-thali/frontend
npm ci
npm run dev
```

Open <http://localhost:5173>. Mock mode is the default — no `.env` file needed.

**Try the three-role loop:**

1. **Caterer:** use **Speak live** (browser speech recognition), expand **Use AWS Transcribe audio instead** to record a 15-second note, or choose **Type manually**. Review the draft, ensure the prepared time is filled, tick both safety checks (sealed + vegetarian), and click **Confirm & post listing**.
2. **Shelter:** switch the role tab, reserve meals, and note the 4-digit delivery code in **My reservations**.
3. **Volunteer:** switch the role tab, pick an ETA, and click **Claim pickup**. Use a second browser tab with a different volunteer profile to see the race: one wins, the other gets `409 ALREADY_CLAIMED` with the winner's name and ETA. Then **Start trip → Picked up → enter the code → Confirm delivered**.

Each tab remembers its role/profile in `sessionStorage`, while mock data lives in `localStorage` and syncs across tabs. Use **Refresh demo** (or reload) to pull the latest state; clear site data to reset the demo.

### 2. Connect to the deployed live API

The hackathon API is live in Mumbai (`ap-south-1`):

```bash
curl https://obh3bmgxg6.execute-api.ap-south-1.amazonaws.com/impact
```

Point the frontend at it:

```bash
cd frontend
cp .env.example .env.local
```

```dotenv
VITE_API_MODE=live
VITE_API_BASE_URL=https://obh3bmgxg6.execute-api.ap-south-1.amazonaws.com
```

Restart `npm run dev`. For a production deployment, deploy your own stack (below) and use that URL instead.

### 3. Deploy your own backend with AWS SAM

**Prerequisites:** AWS SAM CLI, AWS credentials, and access to `ap-south-1` (the stack is region-locked for Polly Kajal neural and low-latency Mumbai traffic). Enable Bedrock model access for `apac.amazon.nova-micro-v1:0` if your account/SCP allows it.

```bash
cd backend
npm ci
cp samconfig.toml.example samconfig.toml
sam build
sam deploy
```

The stack outputs `ApiBaseUrl`, `ListingsTableName`, `PickupsTableName`, `EventsTableName`, and `AudioBucketName`. Before production, set `AllowedOrigin` to your frontend origin (the example config uses `*` for local/demo use) and pass Telegram parameters if you want live nudges:

```bash
sam deploy --parameter-overrides \
  AllowedOrigin=https://your-frontend.example \
  TelegramBotToken=<bot-token> \
  TelegramChatId=<chat-id>
```

Seed the cached fallback brief audio in the private bucket:

```bash
scripts/seed-fallback-audio.sh path/to/pickup-brief-fallback.mp3 <AudioBucketName>
```

A short generic recording is enough — it keeps the fallback brief audible when Bedrock or Polly exceeds the 4-second inline budget.

### Configuration reference

| Setting | Where | Default | Purpose |
| --- | --- | --- | --- |
| `VITE_API_MODE` | `frontend/.env.local` | `mock` | `mock` for localStorage demo data, `live` to call the HTTP API |
| `VITE_API_BASE_URL` | `frontend/.env.local` | — | Required when `VITE_API_MODE=live`; stack's `ApiBaseUrl` |
| `AllowedOrigin` | SAM parameter | `*` | CORS origin for API Gateway and the S3 audio bucket; restrict in production |
| `TelegramBotToken` | SAM parameter | `""` | Optional bot token (NoEcho); blank logs nudges to CloudWatch |
| `TelegramChatId` | SAM parameter | `""` | Optional chat ID for dropout/reopen nudges |
| `BEDROCK_MODEL_ID` | Lambda env var in `backend/template.yaml` | `apac.amazon.nova-micro-v1:0` | Model used for draft extraction and pickup briefs |

---

## API overview

The full request/response schemas and error envelopes live in [`docs/api-contract.yaml`](docs/api-contract.yaml).

| Route | Used by | What it does |
| --- | --- | --- |
| `POST /voice/start` | Caterer | Start an async voice job from base64 audio (`webm`/`mp4`/`wav`/`ogg`, max 4 MB) or a browser transcript |
| `GET /voice/{jobId}` | Caterer | Poll Transcribe/extraction progress; returns `processing`, `ready` (draft + confidence), or `failed` |
| `POST /listings` | Caterer | Create a confirmed listing with sealed/veg checks and pickup cutoff |
| `GET /listings?status=open` | All | Open listings sorted by soonest cutoff, then distance |
| `POST /listings/{id}/claims` | Shelter | Reserve meals atomically; `200` returns the pickup with its 4-digit code, `409` returns `INSUFFICIENT_STOCK` or `LISTING_EXPIRED` |
| `GET /pickups` | All / Shelter | Filter pickups by listing, shelter, volunteer, or status; `code` is visible only when scoped to the owning shelter |
| `GET /pickups/{id}` | All / Shelter | Pickup detail plus chronological event timeline; code omitted for volunteers |
| `POST /pickups/{id}/claim` | Volunteer | Atomic claim race; `200` returns pickup + brief without code, `409` returns winner + ETA |
| `POST /pickups/{id}/drop` | Volunteer | Reopen the pickup, remove volunteer/ETA, append event, nudge next volunteer |
| `POST /pickups/{id}/status` | Volunteer / Shelter | Move `EnRoute` / `PickedUp` / `Delivered`; delivery validates the 4-digit code |
| `GET /impact` | All | Meals rescued, shelters served, pickups completed, reroutes |

Error codes include `INSUFFICIENT_STOCK`, `LISTING_EXPIRED`, `ALREADY_CLAIMED`, `INVALID_STATUS`, `INVALID_TRANSITION`, `INVALID_CODE`, `NOT_OWNER`, `NOT_FOUND`, and `VALIDATION_ERROR`.

---

## Project structure

```text
last-thali/
├── frontend/                    # React + Vite + TypeScript mobile-first app
│   ├── src/
│   │   ├── api/                 # client selector, live HTTP adapter, localStorage mock adapter
│   │   ├── components/          # CatererView, ShelterFeed, VolunteerView, ImpactStrip, PickupTimeline
│   │   ├── voice/               # recorder, polling controller, sample draft fallback
│   │   ├── profiles.ts          # demo caterer/shelter/volunteer profiles
│   │   └── App.tsx              # role tabs, shared shell, periodic refresh
│   ├── index.html
│   └── .env.example
├── backend/                     # AWS SAM app (ap-south-1)
│   ├── template.yaml            # HTTP API, API + watchdog Lambdas, 3 tables, S3, EventBridge schedule
│   ├── src/                     # router, store, claim/handoff logic, voice + brief pipelines, watchdog, notify
│   ├── tests/                   # node:test suites (10 files)
│   └── samconfig.toml.example
├── scripts/
│   ├── race-test.mjs            # parallel stock/volunteer claim race proof against a live API
│   └── seed-fallback-audio.sh   # upload cached fallback MP3 to the audio bucket
├── docs/
│   ├── PLAN.md                  # product bet, sprint plan, demo script, locked decisions
│   ├── api-contract.yaml        # OpenAPI 3.1 contract
│   ├── assets/                  # real screenshots used in this README
│   └── agents/                  # issue tracker, triage label, and domain workflow notes
├── DESIGN.md                    # design tokens and component specs
├── LICENSE                      # MIT
└── README.md
```

---

## Testing and verification

| Check | Command | Status |
| --- | --- | --- |
| Backend unit tests | `cd backend && npm test` | 61 tests in 10 suites — pass |
| Frontend unit/component tests | `cd frontend && npm test` | 39 tests in 13 files — pass |
| TypeScript check | `cd frontend && npm run typecheck` | Pass |
| Production build | `cd frontend && npm run build` | Pass (Vite build) |

CI in [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs all four checks on every push to `main` and on pull requests.

### Parallel claim race proof

`scripts/race-test.mjs` creates a live listing, fires concurrent shelter reservations, then fires concurrent volunteer claims and asserts exactly one winner per race with no code leakage:

```bash
node scripts/race-test.mjs \
  --url https://obh3bmgxg6.execute-api.ap-south-1.amazonaws.com \
  --concurrency 5
```

Trimmed output from a live run against the deployed Mumbai API:

```text
LastThali | Parallel claim race proof
======================================
Race 1 | Shelter stock
  200: 1  409 INSUFFICIENT_STOCK: 4  remaining: 10
  invariant: PASS (exactly one winner, no negative stock)

Race 2 | Volunteer pickup
  200: 1  409 ALREADY_CLAIMED: 4
  code leak: NONE
  invariant: PASS (exactly one winner, N-1 losers)
```

Use `--dry-run` to inspect the resolved target without making network requests.

---

## Scope, limitations, and pre-production notes

LastThali was built as a hackathon vertical slice; it is honest about what is demo-grade and what comes next.

- **Demo profiles are not authentication.** Role/profile IDs come from seeded demo profiles, and shelter code lookup is unlocked by a caller-supplied `shelterId`. Before production, require Cognito (or equivalent) and derive the shelter identity from a verified token before returning or checking delivery codes.
- **Harden the delivery code.** Codes are 4 digits, stripped from volunteer-facing responses, and only stored in the `Pickups` table. Production should add attempt rate limiting/lockout and audit logging.
- **AWS SCP constraints.** On AWS Starter accounts, Amazon Transcribe job APIs are denied in some Regions and Bedrock invocation may return `Operation not allowed`. The app is built for this: browser speech recognition can send a transcript directly, extraction falls back to a deterministic low-confidence draft, pickup briefs fall back to a template plus cached audio, and the human safety checklist is always required.
- **Browser speech support varies.** Live browser recognition depends on the browser's Speech Recognition API; the secondary recorder, cached sample, and typed/manual entry remain available.
- **Mock mode is local-only.** It stores data in browser `localStorage` and syncs tabs in one browser; it is not a shared backend.
- **Intentionally out of scope for v1:** payments, chat, ratings, NGO KYC, route optimisation, and image-based food checks.
- **Frontend hosting is not provisioned by the SAM stack.** Build `frontend/dist` and serve it from any static host (for example AWS Amplify Hosting), then set `AllowedOrigin` to that origin and point `VITE_API_BASE_URL` at your API. The deployed API above is a shared hackathon demo — data written to it is public demo data.
- **Multi-region is out of scope.** The SAM stack and Polly voice are intentionally pinned to `ap-south-1`.

---

## Docs

- [`docs/PLAN.md`](docs/PLAN.md) — the bet, claim-race design, sprint plan, 3-minute demo script, and locked engineering decisions.
- [`docs/api-contract.yaml`](docs/api-contract.yaml) — frozen OpenAPI 3.1 contract and exact `200`/`409` envelopes.
- [`DESIGN.md`](DESIGN.md) — palette, typography, and component tokens behind the UI.
- [`docs/agents/`](docs/agents/) — the ticket-first workflow notes used while building (issue tracker, triage labels, domain docs).

## Contributing

Issues and pull requests are welcome. Please keep changes small and test-backed:

1. Fork or branch from `main`.
2. If you touch API shapes, update [`docs/api-contract.yaml`](docs/api-contract.yaml) and both the live and mock adapters.
3. Run the frontend and backend test commands above, plus `npm run typecheck` and `npm run build`.
4. Describe the behavior change and the manual flow you verified.

## Author

Built by **[Vivek Yadav](https://github.com/waynevivek)** for Winter Hacks 2026.

## License

[MIT](LICENSE) © 2026 Vivek Yadav
