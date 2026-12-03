---
inclusion: always
---
# Guardrails (code must enforce these)

Values live in `config/guardrails.yaml`. The config loader rejects any value looser than this file: you can tighten, never loosen.

- Client privacy: an issue, project or comment with the label `internal` (or a comment starting with `[internal]`) never leaves the hub workspace. Checked in `domain`, again in the worker right before the write.
- One client per link: a hub project syncs to exactly one client workspace. Data from client A must never reach client B.
- No deletes: the router never deletes anything in any workspace. A delete on one side becomes state Canceled plus a comment on the other side.
- New link needs approval: the first sync of a hub project into a client workspace runs only after the operator confirms (CLI or MCP `link_client_project` with `confirm: true`).
- Every webhook must pass the signature and timestamp check. A failed check is logged and dropped, never processed.
- Write caps per run: at most `max_writes_per_job` (default 50) writes per job and `max_writes_per_hour_per_workspace` (default 500). Over the cap: stop, alert, wait for the operator.
- Test mode (`ROUTER_TEST_MODE=1`, set only in the Render dashboard): writes go only to workspaces marked `test: true` in `config/workspaces.yaml`, and at most 5 issues per test run.
- Secrets: never commit keys or real client data. gitleaks runs in pre-commit and CI. Logs hold ids only.
- Unknown workspace, missing key or missing webhook secret: fail closed (ConfigError), never fall back to another workspace's key.
