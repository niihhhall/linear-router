# Requirements: Linear Workspace Router

EARS form. Tasks and code comments cite these ids.

## Registry
- R1 Registry: THE SYSTEM SHALL read every workspace (slug, role hub or client, env names of its OAuth app client id and client secret, env name of its webhook secret, test flag) from `config/workspaces.yaml`.
- R2 Fail closed: WHEN a workspace is unknown or its key or secret is missing, THE SYSTEM SHALL stop with ConfigError and SHALL NOT use another workspace's key.

## Intake
- R3 Webhook check: WHEN a webhook arrives, THE SYSTEM SHALL verify the `Linear-Signature` HMAC and a timestamp within 60 seconds before it stores anything.
- R4 Fast intake: WHEN a webhook passes the check, THE SYSTEM SHALL store one job keyed by the delivery id and return 200; a repeat delivery id SHALL be ignored.

## Linking
- R5 Link trigger: WHEN a hub project gets the project label `client:<slug>`, THE SYSTEM SHALL propose a link to that client workspace and SHALL wait for operator confirmation.
- R6 First sync: WHEN the operator confirms a link, THE SYSTEM SHALL create the mirror project in the client workspace and copy its open issues, within the write caps.
- R7 One client per link: THE SYSTEM SHALL link a hub project to exactly one client workspace.
- R28 Link to an existing project: WHEN the operator links a hub project to a client project that already exists, THE SYSTEM SHALL join the two projects by their Linear ids (never by name), match open issues by title (trimmed, case and spacing ignored), show the operator a match plan (matched pairs, hub-only issues, client-only issues, titles used more than once) and SHALL NOT write anything until the operator confirms that plan. Matched pairs are joined without changing either side; hub-only issues are copied to the client project within the caps; client-only issues stay in the client project (copied to the hub from Phase 2); titles used more than once are not matched and wait for the operator.

## Sync out (Phase 1)
- R8 Issue sync out: WHEN an issue in a linked hub project is created or changed, THE SYSTEM SHALL make the same change to its mirror (title, description, state, priority, estimate, due date, labels by name, assignee by email when that person is in the client workspace).
- R9 Comment sync out: WHEN a comment is added or edited on a linked hub issue, THE SYSTEM SHALL copy it to the mirror issue with the author name.
- R10 Privacy: IF an issue, project or comment is marked `internal`, THEN THE SYSTEM SHALL NOT copy it, and SHALL remove an existing mirror from client view by setting it to Canceled.
- R11 No deletes: WHEN an item is deleted or archived on one side, THE SYSTEM SHALL set the mirror to Canceled and add a comment, and SHALL NOT delete it.

## Sync back (Phase 2)
- R12 Sync back: WHEN a client changes a mirrored issue or comment, THE SYSTEM SHALL make the same change in the hub.
- R13 Echo guard: THE SYSTEM SHALL skip a webhook made by the router's own API user or matching the last written content hash for that link.
- R14 Conflict: WHEN both sides change the same field, THE SYSTEM SHALL keep the newest `updatedAt` and write the conflict to the sync log.
- R15 Project details: WHEN a linked project's status, description or milestones change, THE SYSTEM SHALL copy them to the other side.
- R26 Documents: WHEN a document in a linked project is created or changed, THE SYSTEM SHALL copy its title and content to the mirror project, SHALL NOT copy a document whose title starts with `[internal]`, and SHALL mark a deleted document as removed instead of deleting the copy.
- R27 Cycles: WHEN a mirrored issue is in a hub cycle, THE SYSTEM SHALL put the mirror issue in a client team cycle with the same name, start and end date, creating that cycle when it is missing, and SHALL NOT change team cycle settings.

## MCP router (Phase 3)
- R16 Any workspace: THE SYSTEM SHALL offer MCP tools that take a `workspace` slug (or a repo path resolved by the registry) and act in that workspace only.
- R17 Link tools: THE SYSTEM SHALL offer MCP tools `list_workspaces`, `link_client_project`, `unlink_client_project`, `sync_status` and `resync`.

## Safety and operations (Phase 4)
- R18 Caps: IF a job or a workspace hour goes over the write caps in `config/guardrails.yaml`, THEN THE SYSTEM SHALL stop, alert and wait for the operator.
- R19 Test mode: WHILE `ROUTER_TEST_MODE=1`, THE SYSTEM SHALL write only to workspaces with `test: true` and at most 5 issues per test run.
- R20 Catch-up: THE SYSTEM SHALL check every linked project every 15 minutes and fix changes that no webhook delivered.
- R21 Alerts: WHEN a job fails after retries, THE SYSTEM SHALL send an alert with ids, error class, fix line and a link to the log.
- R22 Add client: WHEN the operator runs the add-client command, THE SYSTEM SHALL check the key, create the webhook in that workspace and add the registry entry.
- R23 Logs: THE SYSTEM SHALL log ids, workspace slug, step and error class only, never issue text, comment text or keys.

## Client GitHub copy
- R24 Repo copy: WHEN the operator pushes to `main` of a hub repo that has a client repo in the registry, THE SYSTEM SHALL push the same commits to `main` of that client repo with a deploy key for that repo only, and SHALL NOT force push.
- R25 Commit links: WHEN a GitHub commit or PR link is attached to a mirrored hub issue, THE SYSTEM SHALL attach the same link to the mirror issue with the hub repo address changed to the client repo address, and SHALL skip PR links that do not exist in the client repo.
