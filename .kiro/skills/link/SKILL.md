---
name: link
description: Use when joining a hub project to a client workspace, or when unlinking (task T06, T14).
---
# Skill: link

Input: a hub project with the project label `client:<slug>`, or MCP `link_client_project` (optionally with an existing client project, R28).
Output: a `links` row, a mirror project in the client workspace, first copy of open issues.

Steps:
1. Check the slug is a client workspace in the registry, and the project has no other link (R7).
2. Save the link as `proposed`. Tell the operator.
3. Wait for `confirm: true` from the operator.
4. Create the mirror project in the client team. Save ids in `entity_map`.
5. Queue one job per open, non-internal issue, within the caps.

Existing client project (R28):
1. Join the two project ids. Never match projects by name.
2. Match open, non-internal issues by normalized title. Titles used more than once on either side are not matched.
3. Show the plan: matched pairs, hub-only, client-only, duplicate titles. Write nothing yet.
4. After `confirm: true`: save matched pairs in `entity_map` without writes, copy hub-only issues within the caps.

Rules: no first sync without confirmation. Test mode: test workspaces only, max 5 issues.
Code: `src/domain/link-plan.ts`, `src/actions/link.ts`, `scripts/router-link.ts`.

Commands:
- `pnpm router:link preview --dry-run --hub <id or name> --client <slug> [--client-project <id or name>] [--team <KEY>]`: plan only, no database, no writes.
- `pnpm router:link propose ...` (same flags): saves a proposed link and prints its plan and the confirm line.
- `pnpm router:link preview <link id>`: the current plan.
- `pnpm router:link confirm <link id> --plan <hash>`: runs that exact plan; stops if it changed.
Test: `tests/unit/link-plan.test.ts`, `tests/unit/link.test.ts`, `tests/unit/link-cli.test.ts`, `tests/unit/linear-projects.test.ts`.
