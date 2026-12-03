---
inclusion: always
---
# Test mode

## Rules while test mode is on (`ROUTER_TEST_MODE=1`)
- Writes go only to workspaces with `test: true` in `config/workspaces.yaml` (today: Especia).
- At most 5 issues per test run. Plan the exact run first: which project, which issues, which fields, expected result.
- The hub side of a test uses one hub project named `Router Test` only.
- All guardrails still apply (no deletes, `internal` never leaves the hub).
- After each test: write the result in `build.md` (Tests section), then delete test data the router created, with operator yes.

## Test workspace
Especia (`especia`) is the test workspace (`test: true`), by operator decision on 2026-12-03. It is also a client workspace, so test issues use the `Router Test` project only and are removed after each test.

## Current state (2026-12-03)
- Code: Phase 1 code complete (T01 to T08). No real write to Linear yet.
- Render: T09 deploy in progress; test mode is set to 1 on every router service.
- Identity: the router acts as the OAuth app `Workspace Router` in markeye and especia (checked 2026-12-03 with `pnpm test:live`).
- Before go-live: Phase 1 sandbox test passes (T10), operator approves the first real client link.
