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
Setup stage. Docs and plan are ready. Code starts with task T01. See `build.md`.

## Where things are
- `build.md`: what is built, what is next, test results.
- `.kiro/steering/`: rules every Kiro session reads.
- `.kiro/specs/workspace-router/`: requirements, design and task list.
- `docs/`: how to run it on Render and how to fix problems.

## Hosting
Render.
