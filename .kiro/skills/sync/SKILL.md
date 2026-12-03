---
name: sync
description: Use when copying issues, comments, project details or milestones between workspaces, or in the catch-up job (tasks T07, T08, T11, T12, T16).
---
# Skill: sync

Input: one queued job.
Output: the change written to the other side, `entity_map` and `sync_log` updated.

Steps:
1. Load the link for the item. No link: mark skipped.
2. Privacy check: `internal` never goes to a client (R10).
3. Echo check: skip the router's own writes (R13).
4. Map fields with the table in `design.md`.
5. Conflict check: newest `updatedAt` wins, log it (R14).
6. Cap check (R18) and test mode check (R19).
7. Write through LinearPort. Save the new content hash.

Rules: never delete (R11). Retries: 3 with back off, then failed plus alert.
Code: `src/domain/mapping.ts`, `src/actions/sync-issue.ts`, `src/workers/run-jobs.ts`, `src/workers/worker.ts` (reconcile comes with T16).
Test: `tests/unit/mapping.test.ts`, `tests/unit/sync-issue.test.ts`, `tests/unit/run-jobs.test.ts`, `tests/unit/linear-issues.test.ts`.
Run: `pnpm dev:worker` (this PC, needs `DATABASE_URL`), `pnpm start:worker` (Render).
