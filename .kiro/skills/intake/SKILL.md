---
name: intake
description: Use when working on the webhook route, signature check or job storage (task T05).
---
# Skill: intake

Input: `POST /webhooks/linear/:workspace` with raw body and `Linear-Signature` header.
Output: one row in `jobs` (status queued), HTTP 200. Bad check: HTTP 401, log line, no job.

Steps:
1. Find the workspace slug in the registry. Unknown slug: 404.
2. Check HMAC SHA-256 of the raw body with that workspace's secret, using a constant-time compare.
3. Check `webhookTimestamp` is within 60 seconds.
4. Insert the job with the delivery id as a unique key. Duplicate: return 200, do nothing.

Rules: no Linear calls in this route (tech rule 5). Log ids only.
Code: `src/web/verify.ts`, `src/actions/intake.ts`.
Test: `tests/unit/intake.test.ts`, fixtures `tests/fixtures/webhooks/*.json`.
