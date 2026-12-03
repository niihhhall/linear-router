# Adds the Workspace Router MCP (hosted on router-web) to the GLOBAL Kiro MCP config (T15).
# Run in PowerShell from anywhere:
#   & "C:\Users\nihal\Desktop\Build\linear\scripts\add-kiro-mcp.ps1"
# It backs up the config first, keeps every other server, reads the token from this project's
# .env (never prints it) and adds or replaces only the "workspace-router" entry.

$ErrorActionPreference = "Stop"
$project = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $project ".env"
$config = Join-Path $env:USERPROFILE ".kiro\settings\mcp.json"

$line = Get-Content $envFile | Where-Object { $_ -like "MCP_BEARER_TOKEN=*" } | Select-Object -First 1
if (-not $line) { throw "MCP_BEARER_TOKEN is missing in $envFile" }
$token = $line.Substring("MCP_BEARER_TOKEN=".Length).Trim()
if ($token.Length -lt 32) { throw "MCP_BEARER_TOKEN in $envFile is shorter than 32 characters" }

if (Test-Path $config) {
  $backup = "$config.bak-$(Get-Date -Format yyyyMMdd-HHmmss)"
  Copy-Item $config $backup
  $json = Get-Content $config -Raw | ConvertFrom-Json
} else {
  New-Item -ItemType Directory -Force -Path (Split-Path $config) | Out-Null
  $backup = $null
  $json = [pscustomobject]@{ mcpServers = [pscustomobject]@{} }
}
if (-not $json.mcpServers) { $json | Add-Member -NotePropertyName mcpServers -NotePropertyValue ([pscustomobject]@{}) }

$entry = [pscustomobject]@{
  url = "https://router-web-f0f7.onrender.com/mcp"
  headers = [pscustomobject]@{ Authorization = "Bearer $token" }
  disabled = $false
  autoApprove = @("list_workspaces", "list_teams", "list_projects", "list_issues", "get_issue", "sync_status")
}
if ($json.mcpServers.PSObject.Properties.Name -contains "workspace-router") {
  $json.mcpServers."workspace-router" = $entry
} else {
  $json.mcpServers | Add-Member -NotePropertyName "workspace-router" -NotePropertyValue $entry
}
$json | ConvertTo-Json -Depth 10 | Set-Content $config -Encoding utf8

$check = Get-Content $config -Raw | ConvertFrom-Json
Write-Host "Saved $config"
if ($backup) { Write-Host "Backup $backup" }
Write-Host ("Servers now: " + (($check.mcpServers.PSObject.Properties | ForEach-Object Name) -join ", "))
