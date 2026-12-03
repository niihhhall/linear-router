---
inclusion: always
---
# Product: Linear Workspace Router

Purpose: keep Nihal's main Linear workspace (Markeye) and one Linear workspace per client in sync automatically, and give Kiro one MCP tool that can work in any workspace.

One operator (Nihal) approves every new client link, every first sync into a client workspace and every go-live.

Input: changes in Linear (projects, issues, comments, milestones) in the hub workspace or a client workspace, sent by Linear webhooks.

Output: the same change in the linked workspace, plus a sync log. For Kiro: MCP tools that read and write any registered workspace.

Phases:
- Phase 1: one-way sync, Markeye to one test client workspace, on Render.
- Phase 2: two-way sync (client changes come back to Markeye).
- Phase 3: MCP router for Kiro (any workspace, link and resync tools).
- Phase 4: hardening (catch-up job, alerts, add-client command), then real clients.

Non-goals:
- Never send anything marked `internal` to a client workspace.
- Never delete data in any workspace. A delete becomes "Canceled" plus a comment.
- Not a general Linear-to-GitHub or Linear-to-other-tool sync.
- No web dashboard in Phases 1 to 4.

Terms: see CONTEXT.md. Rules: tech.md, guardrails.md.
