---
name: registry
description: Use when loading workspaces, keys or caps, or when adding a new workspace (tasks T02, T03, T18).
---
# Skill: registry

Input: `config/workspaces.yaml`, `config/guardrails.yaml`, env vars.
Output: a typed `Registry` (slug to role, test flag, Linear client) and typed `Guardrails`.

Steps:
1. Parse both files with zod.
2. For each workspace, read the OAuth app client id, client secret and webhook secret from the named env vars.
3. Reject guardrail values looser than `.kiro/steering/guardrails.md`.
4. Build one Linear client per workspace behind LinearPort. It gets an app token (client credentials) and acts as `Workspace Router`.

Rules: fail closed (R2). Never print a secret or token. Never fall back to another workspace's credentials.
Code: `src/domain/registry.ts`, `src/services/linear.ts`.
Test: `tests/unit/registry.test.ts`, fixture `tests/fixtures/workspaces.yaml`.
