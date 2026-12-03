# Runbook: copy a hub repo to a client repo (T20, T21)

Status: built 2026-12-03 (template plus registry field). Not in use yet: no client repo is set up.

## What it does
You push to `main` in your repo. A GitHub Action pushes the same commits to `main` in the client's repo. The client connects their repo to their own Linear workspace. Commit links on your Markeye issues are added to the client's copies, pointing at the client repo (T21).

## Steps for each new client repo
1. The client makes an empty private repo in their GitHub account, for example `acme/acme-app`.
2. On this PC, make a deploy key in the project folder:
   ```
   cd "C:\Users\nihal\Desktop\Build\linear"; ssh-keygen -t ed25519 -f acme_deploy -N '""'
   ```
   This makes two files: `acme_deploy` (private) and `acme_deploy.pub` (public).
3. The client adds the contents of `acme_deploy.pub` in their repo: Settings, Deploy keys, Add deploy key, tick "Allow write access".
4. In YOUR repo (for example `niihhhall/acme-app`):
   - Settings, Secrets and variables, Actions, Secrets: new secret `CLIENT_DEPLOY_KEY` with the contents of `acme_deploy`.
   - Same page, Variables: new variable `CLIENT_REPO` with `acme/acme-app`.
5. Delete both key files from this PC:
   ```
   cd "C:\Users\nihal\Desktop\Build\linear"; Remove-Item acme_deploy, acme_deploy.pub
   ```
6. Copy `templates/client-mirror.yml` from this repo to `.github/workflows/client-mirror.yml` in your repo and push it to `main`.
7. Check that the Action is green and the client repo has the commits.
8. Add the pair to the client in `config/workspaces.yaml` of this repo, so commit links are copied:
   ```yaml
     - slug: acme
       ...
       github:
         - hub_repo: niihhhall/acme-app
           client_repo: acme/acme-app
   ```
   Commit and push; Render redeploys.
9. In the client's Linear workspace: Settings, Integrations, GitHub, connect the client's GitHub account and repo.

## Rules
- Only you push to the client repo. If the client pushes, the next copy fails and shows an error. It never overwrites their work (never a force push).
- Write commit messages on `main` as if the client reads them.
- The copy is exact (all folders), so commit ids stay the same and commit links work.
- PR links are never copied: only `main` goes to the client, so your PRs do not exist there.
- One hub repo goes to one client only (the registry refuses a second).

## If it fails
| What you see | Fix |
|---|---|
| Permission denied (publickey) | The client removed the deploy key, or it has no write access. Add it again |
| The client repo refused the push | The client repo has commits you do not have. Agree with the client, then pull them into your repo first |
| Add the repo secret CLIENT_DEPLOY_KEY | Step 4 secret is missing |
| Set the repo variable CLIENT_REPO | Step 4 variable is missing or not `owner/name` |
