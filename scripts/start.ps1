param([int]$Port = 3219)
$ErrorActionPreference = 'Stop'
$workspace = Split-Path -Parent $PSScriptRoot
& (Join-Path $PSScriptRoot 'start-mobile-updates.ps1')
try {
  $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2
  if ($health.ok) { Write-Output "Novel Studio is already running: http://127.0.0.1:$Port"; exit 0 }
} catch {}
$task = Get-ScheduledTask -TaskName 'NovelStudio' -ErrorAction SilentlyContinue
if ($task) {
  Start-ScheduledTask -TaskName 'NovelStudio'
  Write-Output "Novel Studio starting through Windows: http://127.0.0.1:$Port"
  exit 0
}
$nodePath = & (Join-Path $PSScriptRoot 'node-path.ps1') -Workspace $workspace
$entry = Join-Path $PSScriptRoot 'supervisor.mjs'
Start-Process -FilePath $nodePath -ArgumentList ('"' + $entry + '"') -WorkingDirectory $workspace -WindowStyle Hidden
Write-Output "Novel Studio starting: http://127.0.0.1:$Port"
