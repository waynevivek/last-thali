# LastThali

Read `docs/PLAN.md` and `docs/api-contract.yaml` before designing, slicing tickets, or changing table/API contracts.

## Layout

- `frontend/` — React + Vite mobile-first views for caterer, shelter, and volunteer (`sessionStorage` per tab).
- `backend/` — AWS SAM app (`template.yaml`), API Gateway, Lambda (outside VPC), 3 DynamoDB tables (`Listings`, `Pickups`, `Events`), S3 audio bucket, EventBridge Scheduler watchdog.
- `scripts/` — Parallel claim-race verification script, seed data, and demo helpers.

## Settled invariants

- **3 DynamoDB tables**: `Listings`, `Pickups`, `Events`.
- **AI boundary**: AI handles language only (speech-to-draft, Hinglish pickup brief, dropout nudge text). Deterministic code and DynamoDB conditional writes handle cutoffs, stock reservation, volunteer claim races, and the 4-digit delivery code.
- **Safety stays human**: Caterer checklist confirms sealed, veg, and prepared time before posting.
- **Alerts**: Telegram bot for live notifications.
- **Fallback discipline**: Pre-recorded sample voice note and typed fallback keep posting and claiming working even when Transcribe or Bedrock lags.

## Workflow

`grill-with-docs` (or `grilling`) -> update `docs/PLAN.md` -> `to-tickets` (GitHub vertical slices) -> `implement` one unblocked frontier ticket at a time.

## Agent skills

### Issue tracker

GitHub Issues on `waynevivek/last-thali` via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five canonical triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context (`GLOSSARY.md` + `docs/adr/` at the repo root, created lazily). See `docs/agents/domain.md`.
