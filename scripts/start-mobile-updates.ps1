$ErrorActionPreference = 'Stop'
$workspace = Split-Path -Parent $PSScriptRoot
$entry = Join-Path $PSScriptRoot 'mobile-updates.mjs'
try {
  $response = & curl.exe --noproxy '*' -fsS --max-time 3 'http://127.0.0.1:3221/health' 2>$null
  if ($LASTEXITCODE -ne 0) { throw 'No response from the local update service.' }
  $health = $response | ConvertFrom-Json
  if ($health.service -ne 'zhangjian-mobile-updates') { throw 'Port 3221 is already used by another service.' }
  if ($health.version -ge 6) { return }
  $pidFile = Join-Path $workspace 'android\private\updates.pid'
  if (-not (Test-Path -LiteralPath $pidFile)) { throw 'Port 3221 needs a managed service restart, but its PID is unavailable.' }
  $servicePid = [int]([IO.File]::ReadAllText($pidFile))
  $existing = Get-CimInstance Win32_Process -Filter "ProcessId=$servicePid" -ErrorAction SilentlyContinue
  if (-not $existing -or -not $existing.CommandLine.Contains($entry)) { throw 'Port 3221 service identity could not be verified.' }
  Stop-Process -Id $servicePid
  Wait-Process -Id $servicePid -Timeout 4 -ErrorAction SilentlyContinue
} catch {
  if ($_.Exception.Message -like 'Port 3221*') { throw }
}
$nodePath = & (Join-Path $PSScriptRoot 'node-path.ps1') -Workspace $workspace
$process = Start-Process -FilePath $nodePath -ArgumentList ('"' + $entry + '"') -WorkingDirectory $workspace -WindowStyle Hidden -PassThru
$privateDir = Join-Path $workspace 'android\private'
New-Item -ItemType Directory -Path $privateDir -Force | Out-Null
[IO.File]::WriteAllText((Join-Path $privateDir 'updates.pid'), [string]$process.Id)
Write-Output 'Mobile update service started on loopback port 3221.'
