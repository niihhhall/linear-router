---
inclusion: always
---
# Build queue (source of truth after any chat summary)

Set by the operator on 2026-11-02. Linear (project `Workspace Router`, once created) and this file are the record. If a chat summary and this file disagree, this file and Linear win. Read this file at the start of every session and after every summary, then tell the operator which item is next.

Reminder for every session: the operator chose Option 2 (build our own sync) on 2026-11-02. Hosting is Render (Pro plan). Do not drop items. Do not create or cancel Linear issues unless the operator says so.

## Order
| # | Item | Linear | Note |
|---|---|---|---|
| 0 | Docs and steering set up | none | DONE 2026-11-02: steering, spec, build.md, README, CONTEXT, runbooks, skills committed on local main. Push waits on the GitHub repo yes |
| 1 | T01 Repo scaffold | OPEN | Waits on: GitHub repo and Linear project yes |
| 2 | T02 Registry | OPEN | |
| 3 | T03 Linear service | OPEN | Needs a key for Markeye and the sandbox workspace |
| 4 | T04 Database | OPEN | |
| 5 | T05 Webhook intake | OPEN | |
| 6 | T06 Link | OPEN | |
| 7 | T07 Issue sync out | OPEN | |
| 8 | T08 Comment sync out and privacy | OPEN | |
| 9 | T09 Render deploy | OPEN | Needs Render access |
| 10 | T10 Sandbox test | OPEN | Needs sandbox client workspace |
| 11 | T11 to T12 Phase 2 | OPEN | |
| 12 | T13 to T15 Phase 3 MCP router | OPEN | |
| 13 | T16 to T18 Phase 4 | OPEN | |
| 14 | T20 to T21 Client GitHub copy | OPEN | Added by operator 2026-11-02. Needs client repo and deploy key per client |
| 15 | T19 First real client | OPEN | |

## Waiting on the operator
1. Yes to the GitHub repo (private) and its name.
2. Yes to the Linear project `Workspace Router` in Markeye, its team key, and the 21 issues T01 to T21.
3. Create a sandbox client workspace in Linear (free plan is fine) for tests.
4. One Linear personal API key each for Markeye and the sandbox workspace, put in `.env` on this PC and later on Render. Never in chat.
5. Admin access in each workspace (needed to create webhooks).
6. Which review bot is installed on the new repo.
7. Where alerts go (Slack channel or email).
8. Client list (slug for each client) before Phase 4.

## Housekeeping
- None yet.

## What is already done (so nobody asks the operator again)
Research (2026-11-02): the official Linear MCP connects one workspace at a time. No open-source Linear-to-Linear sync exists. Unito does it but is paid. SyncLinear (Linear to GitHub, MIT) is archived, used as a reference design only. Operator chose to build our own (Option 2), hosted on Render.
