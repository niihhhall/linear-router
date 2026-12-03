---
inclusion: always
---
# Test mode

## Rules while test mode is on (`ROUTER_TEST_MODE=1`)
- Writes go only to workspaces with `test: true` in `config/workspaces.yaml` (the sandbox client workspace).
- At most 5 issues per test run. Plan the exact run first: which project, which issues, which fields, expected result.
- The hub side of a test uses one hub project named `Router Test` only.
- All guardrails still apply (no deletes, `internal` never leaves the hub).
- After each test: write the result in `build.md` (Tests section), then delete test data the router created, with operator yes.

## Current state (2026-11-02)
- Live: nothing. No code, no Render services, no webhooks.
- Open: sandbox client workspace not created yet; API keys not issued yet.
- Before go-live: Phase 1 sandbox test passes (T10), operator approves the first real client link.
