# Troubleshooting

## How to read an alert
Each alert holds: workspace slug, link id, job id, error class, one fix line and a link to the log. It never holds issue text.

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
