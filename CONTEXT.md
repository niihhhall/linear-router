# Glossary

Use only these terms in code, docs and chat.

- **Hub**: the main workspace where the operator works. Today: Markeye.
- **Client workspace**: a Linear workspace made for one client. The client sees only this workspace.
- **Workspace slug**: the short name for a workspace in `config/workspaces.yaml`, for example `markeye` or `acme`.
- **Registry**: `config/workspaces.yaml`, the list of workspaces and the env names of their keys.
- **Link**: one hub project joined to one mirror project in one client workspace.
- **Mirror**: the copy of a hub item in the client workspace (project, issue, comment, milestone).
- **Sync out**: a change copied from the hub to a client workspace.
- **Sync back**: a change copied from a client workspace to the hub.
- **Internal**: the label (or `[internal]` comment start) that keeps an item in the hub only.
- **Job**: one stored webhook waiting for the worker.
- **Echo**: a webhook caused by the router's own write. It is skipped.
- **Conflict**: both sides changed the same field. Newest change wins and is logged.
- **Catch-up**: the 15 minute job that fixes changes no webhook delivered.
- **Test mode**: `ROUTER_TEST_MODE=1`; writes only go to test workspaces, max 5 issues per test.
- **MCP router**: the MCP server Kiro uses to act in any registered workspace.
- **Operator**: Nihal. Approves new links, first syncs and go-live.
