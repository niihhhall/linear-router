---
name: mcp-router
description: Use when adding or changing MCP tools that act in a chosen workspace (tasks T13 to T15).
---
# Skill: mcp-router

Input: an MCP tool call with a `workspace` slug (or a repo path the registry maps to a slug).
Output: the tool result from that workspace only.

Steps:
1. Validate the input with zod.
2. Resolve the workspace in the registry. Unknown: ConfigError.
3. Call LinearPort for that workspace only.
4. Tools that change links or resync need `confirm: true`.

Rules: same guardrails as the sync. Hosted mode needs the bearer token.
Code: `src/mcp/server.ts`, `src/mcp/tools/*.ts`.
Test: `tests/unit/mcp-*.test.ts`. Kiro config steps: `docs/mcp.md` (from T15).
