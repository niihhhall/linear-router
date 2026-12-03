# Tasks: Linear Workspace Router

One task = one Linear issue = one PR where possible. Linear ids go in `.kiro/steering/linear.md` after the issues exist.

## Phase 1: one-way sync to a test client, on Render
- [x] T01 Repo scaffold: package, tsconfig strict, biome, vitest, CI (gitleaks, lint, types, tests, dash check, codemap check, env name check), `scripts/codemap.ts`, `.env.example`, pre-commit · infra
- [x] T02 Registry: `config/workspaces.yaml` and `config/guardrails.yaml` loaders with zod, fail closed · R1 R2 · skill: registry
- [x] T03 Linear service: one client per workspace behind LinearPort, rate limit back off · R2 R9 · skill: registry
- [x] T04 Database: migrations for workspaces, links, entity_map, jobs, sync_log, cursors; StorePort · R4 R14
- [x] T05 Webhook intake: signature and timestamp check, store job, dedupe · R3 R4 · skill: intake
- [x] T06 Link: `client:<slug>` label proposal, operator confirm, create mirror project, first copy within caps; or link to an existing client project with a title match plan the operator confirms first (operator choice A, 2026-12-03) · R5 R6 R7 R28 · skill: link
- [x] T07 Issue sync out: field mapping, state mapping, labels, assignee by email, sub-issues · R8 R11 · skill: sync
- [x] T08 Comment sync out and privacy rule · R9 R10 · skill: sync
- [x] T09 Render deploy: `render.yaml` (web, worker, db), `docs/render.md`, `/healthz` · infra
- [x] T10 Sandbox test: one hub project `Router Test`, max 5 issues, results in `build.md` · R19

## Phase 2: two-way sync
- [x] T11 Sync back for issues and comments, echo guard, conflict rule · R12 R13 R14 · skill: sync
- [x] T12 Project status, description and milestones both ways · R15 · skill: sync
- [x] T22 Documents sync: project documents both ways, `[internal]` title stays in the hub, delete becomes `[Removed]` · R26 · skill: sync
- [x] T23 Cycles sync: matching client team cycle by name and dates, mirror issue put in it · R27 · skill: sync

## Phase 3: MCP router for Kiro
- [ ] T13 MCP server (stdio) with pass-through tools per workspace · R16 · skill: mcp-router
- [ ] T14 Link tools: list_workspaces, link, unlink, sync_status, resync · R17 · skill: mcp-router
- [ ] T15 Hosted MCP on Render (`/mcp`, bearer token) and Kiro config runbook · R16

## Phase 4: hardening, then real clients
- [ ] T16 Catch-up cron job · R20 · skill: sync
- [ ] T17 Failure alerts and `docs/troubleshooting.md` · R21
- [ ] T18 Add-client command (check key, create webhook, add registry entry) · R22
- [ ] T19 First real client link with operator, README walkthrough update, handover · R5 R6

## Phase 4b: client GitHub copy (before T19 for clients who want their own repo)
- [ ] T20 GitHub copy: reusable workflow `.github/workflows/client-mirror.yml` (copies `main` on push, deploy key secret, no force push, fails loudly), `docs/github-mirror.md` runbook, `github_repo` field in `config/workspaces.yaml` · R24 · infra
- [ ] T21 Commit links: copy GitHub commit and PR links from hub issues to mirror issues with the address changed to the client repo · R25 · skill: sync
