# LastThali

Voice-first surplus food handoff for winter weddings (Winter Hacks 2026 — deadline Sunday, Dec 20, 2026 midnight IST).

A caterer speaks in Hinglish, AI drafts a safe pickup for human confirmation, shelters atomically reserve meals, and a server-side DynamoDB claim race selects exactly one volunteer — with a 4-digit delivery code to verify handoff.

## Status

Live demo deployed in `ap-south-1`. Architecture and sprint plan live in [`docs/PLAN.md`](docs/PLAN.md).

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

## Live API and race proof

Live API: <https://obh3bmgxg6.execute-api.ap-south-1.amazonaws.com>

Verified against the deployed Mumbai API:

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

The AWS Starter project is subject to organization SCP controls: Amazon Transcribe job APIs are explicitly denied in the checked Regions, and Bedrock invocation may return `Operation not allowed`. The demo therefore supports browser speech recognition that sends a transcript directly for extraction, while retaining the audio + Transcribe path for environments where it is permitted. When Bedrock is blocked, the backend uses a deterministic, low-confidence draft and still requires the caterer to review it and confirm the sealed/vegetarian/prepared-time safety checklist.
