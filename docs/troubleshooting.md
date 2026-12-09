# Troubleshooting

## How to read an alert
An alert is sent when a job fails for good: after its retries (1, 5 and 15 minutes), or at once for a config, auth, mapping or guardrail error. It goes to `ALERT_WEBHOOK_URL` as Slack text. It never holds issue text, comment text or keys. At most one alert per workspace and error class per 15 minutes.

```
Workspace Router: a RouterCopyIssue job failed for good (MappingError).
Workspace: markeye
Link: <link id or none>
Job: <job id> (tries: 1)
Fix: <the fix line of that class, from the table below>
Log: https://dashboard.render.com/worker/<router-worker id>/logs
```

No `ALERT_WEBHOOK_URL` set: the worker writes `alert.not_configured` to its log instead. Set the URL on `router-worker` (Render, Environment) to turn alerts on.

## Catch-up
The worker runs a catch-up every 15 minutes (`reconcile.done` in its log). It finds issue changes no webhook delivered and syncs them, and syncs project details and milestones. Run one now as a Render one-off job on `router-worker`: `pnpm reconcile`.

## Error classes
| Class | What it means | Fix |
|---|---|---|
| ConfigError | Workspace, key or secret missing | Add the env var on Render and the entry in `config/workspaces.yaml` |
| AuthError | Linear rejected the app credentials or token | Check the Workspace Router app id and secret in that workspace, client credentials on, then update the env vars |
| SignatureError | Webhook check failed | Check the webhook secret env var matches the one in Linear |
| RateLimitError | Linear rate limit hit | Wait; the worker retries with back off |
| MappingError | No matching state, team or field | Add the missing state or label in the client team, then `resync` |
| GuardrailError | Cap, privacy or test mode stopped a write | Read the log line; raise the cap only with operator yes |
| LinearError | Other Linear API error | Read the log line and retry with `resync` |
| NotionError | Notion API error on a client dashboard | Check `NOTION_TOKEN` and that the dashboard parent page is shared with the integration, then `resync` |
