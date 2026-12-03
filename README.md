# Linear Workspace Router

Work in one Linear workspace. Your clients see their own work in their own workspace, kept up to date by itself.

## The problem
Today every Linear workspace is handled by hand. You switch workspaces and type the same updates twice. Client work and personal work sit together in Markeye, so you cannot show a client their work alone.

## What this does
1. You keep working in Markeye.
2. You tag a project with `client:<name>`.
3. After you confirm, the router makes the same project in that client's workspace.
4. Every change to issues and comments copies across automatically.
5. Anything you mark `internal` never leaves Markeye.
6. Later, changes your client makes come back to Markeye too.
7. Kiro gets one tool that can work in any of your workspaces.

## Status
Phase 1 code is built and tested: linking, issue copy and comment copy, with test mode and write limits. The Render deploy (T09) and the first real test in the Especia workspace (T10) come next, then Phase 2 (changes from the client come back to Markeye). See `build.md`.

## How you use it today
- `pnpm router:link preview --dry-run --hub "<Markeye project>" --client <client> [--client-project "<client project>"]` shows what would be linked and copied. It writes nothing.

## Where things are
- `build.md`: what is built, what is next, test results.
- `.kiro/steering/`: rules every Kiro session reads.
- `.kiro/specs/workspace-router/`: requirements, design and task list.
- `docs/`: how to run it on Render and how to fix problems.

## Hosting
Render.
