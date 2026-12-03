# Runbook: add a client workspace (T18) and link its first project (T19)

## 1. In the client's Linear workspace (you need admin there)
1. Settings, API, OAuth applications, new application `Workspace Router`. Developer URL: `https://router-web-f0f7.onrender.com`. Turn on client credentials. Scopes: read, write.
2. Copy the client id and secret.

## 2. On this PC
1. Add two lines to `C:\Users\nihal\Desktop\Build\linear\.env` (replace `ACME` with the slug in capitals, hyphens as `_`):
   ```
   LINEAR_CLIENT_ID_ACME=<client id>
   LINEAR_CLIENT_SECRET_ACME=<client secret>
   ```
   Optional: `LINEAR_KEY_ACME=<a personal admin API key of that workspace>`, so the command can create the webhook. Agent use only, never on Render.
2. Dry run (changes nothing):
   ```
   cd "C:\Users\nihal\Desktop\Build\linear"; pnpm router:add-client --slug acme
   ```
   It checks the env names, that the app acts as `Workspace Router`, and that the workspace is not already registered.
3. Without the admin key it prints the webhook steps: in the client workspace, Settings, API, Webhooks, new webhook, URL `https://router-web-f0f7.onrender.com/webhooks/linear/acme`, all public teams, events Issues, Comments, Projects, Documents. Put its signing secret in `.env` as `LINEAR_WEBHOOK_SECRET_ACME`.
4. Make the changes and set the env vars on Render:
   ```
   cd "C:\Users\nihal\Desktop\Build\linear"; pnpm router:add-client --slug acme --yes --render
   ```
5. Commit and push `config/workspaces.yaml` and `.env.example` to `main`. Render redeploys; the worker log shows `bootstrap.workspace_recorded` for `acme`.

## 3. Link the first project (T19, operator only)
1. Test mode is on until go live. Turning it off for real clients is a Render env change (`ROUTER_TEST_MODE` to `0` on both services) and needs the operator's yes.
2. Link with a plan first: give the hub project the label `client:acme`, or run the link command as a Render one-off job (`docs/render.md`). Check the plan, then confirm the exact plan hash.
3. Watch the first copies in the worker log and in the client workspace.

## Rules
- One client per workspace. The registry refuses a second entry for the same Linear workspace.
- New clients get `test: false`; while test mode is on, the router writes nothing there.
- Nothing marked `internal` ever reaches a client workspace.
