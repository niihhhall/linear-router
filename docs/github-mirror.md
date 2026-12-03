# Runbook: copy a hub repo to a client repo

Status: planned (task T20). Nothing is set up yet.

## What it does
You push to `main` in your repo. A GitHub Action pushes the same commits to `main` in the client's repo. The client connects their repo to their own Linear workspace.

## Steps for each new client
1. The client makes an empty private repo in their GitHub account, for example `acme/acme-app`.
2. On this PC, make a deploy key: `ssh-keygen -t ed25519 -f acme_deploy -N ""`. This makes two files.
3. The client adds `acme_deploy.pub` in their repo: Settings, Deploy keys, Add, tick "Allow write access".
4. You add the contents of `acme_deploy` in your repo: Settings, Secrets and variables, Actions, new secret `CLIENT_DEPLOY_KEY`.
5. Delete both key files from this PC.
6. Add the client's `github_repo` to `config/workspaces.yaml`.
7. Push to `main`. Check the Action is green and the client repo has the commits.
8. In the client's Linear workspace: Settings, Integrations, GitHub, connect the client's GitHub account and repo.

## Rules
- Only you push to the client repo. If the client pushes, the next copy fails and shows an error. It never overwrites their work.
- Write commit messages on `main` as if the client reads them.
- Default copy is exact (all folders). Leaving folders out changes the commit ids, and commit links on client issues then go to the repo home page.

## If it fails
| What you see | Fix |
|---|---|
| Permission denied (publickey) | The client removed the deploy key, or it has no write access. Add it again |
| Updates were rejected | The client repo has commits you do not have. Agree with the client, then pull them into your repo first |
| Secret not found | Add `CLIENT_DEPLOY_KEY` in your repo settings |
