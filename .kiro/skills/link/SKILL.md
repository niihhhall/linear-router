---
name: link
description: Use when joining a hub project to a client workspace, or when unlinking (task T06, T14).
---
# Skill: link

Input: a hub project with the project label `client:<slug>`, or MCP `link_client_project`.
Output: a `links` row, a mirror project in the client workspace, first copy of open issues.

Steps:
1. Check the slug is a client workspace in the registry, and the project has no other link (R7).
2. Save the link as `proposed`. Tell the operator.
3. Wait for `confirm: true` from the operator.
4. Create the mirror project in the client team. Save ids in `entity_map`.
5. Queue one job per open, non-internal issue, within the caps.

Rules: no first sync without confirmation. Test mode: test workspaces only, max 5 issues.
Code: `src/actions/link.ts`.
Test: `tests/unit/link.test.ts`.
