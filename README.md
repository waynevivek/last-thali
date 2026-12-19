# LastThali

Voice-first surplus food handoff for winter weddings (Winter Hacks 2026 — deadline Sunday, Dec 20, 2026 midnight IST).

A caterer speaks in Hinglish, AI drafts a safe pickup for human confirmation, shelters atomically reserve meals, and a server-side DynamoDB claim race selects exactly one volunteer — with a 4-digit delivery code to verify handoff.

## Status

Pre-implementation setup. Architecture and sprint plan live in [`docs/PLAN.md`](docs/PLAN.md).

## Layout

- `frontend/` — React + Vite mobile-first app (Amplify Hosting; caterer, shelter, and volunteer role views).
- `backend/` — AWS SAM app (API Gateway, Lambda, DynamoDB, S3, EventBridge Scheduler, Transcribe, Bedrock, Polly, Telegram alerts).
- `scripts/` — Race test, seed profiles, and demo/fallback helpers.
- `docs/PLAN.md` — Working build plan extracted from the starter build sheet.
- `docs/agents/` — Repo configuration for the engineering skill workflow.

## Workflow

We use the Matt Pocock skill workflow to keep scope tight and testable:

1. **Grill the plan** (`grill-with-docs` / `grilling`) — resolve open engineering gaps and record settled decisions in `docs/PLAN.md` (and `GLOSSARY.md` / `docs/adr/` when needed).
2. **Slice into tickets** (`to-tickets`) — break `docs/PLAN.md` into small, vertical tracer-bullet GitHub Issues with explicit blocking edges.
3. **Implement** (`implement` / `tdd`) — build one unblocked frontier ticket at a time.

## Pre-deploy notes

- The demo API uses profile IDs for scoping. Before production, require Cognito authentication and derive the shelter identity from the token before allowing delivery-code lookup; a caller-supplied `shelterId` is not authorization.
- After deploying the SAM stack, upload a short generic MP3 to the private audio bucket so the cached voice fallback can play:

  ```sh
  scripts/seed-fallback-audio.sh path/to/pickup-brief-fallback.mp3 <AudioBucketName>
  ```

  The bucket name is available as the `AudioBucketName` CloudFormation output.
