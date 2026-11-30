$ErrorActionPreference = 'Stop'
$workspace = Split-Path -Parent $PSScriptRoot
$runtimeDir = Join-Path $workspace 'data'
$task = Get-ScheduledTask -TaskName 'NovelStudio' -ErrorAction SilentlyContinue
if ($task -and $task.State -eq 'Running') { Stop-ScheduledTask -TaskName 'NovelStudio' }
foreach ($name in @('supervisor','server')) {
  $pidFile = Join-Path $runtimeDir ($name + '.pid')
  if (Test-Path -LiteralPath $pidFile) {
    $serviceProcessId = [int]([IO.File]::ReadAllText($pidFile))
    $process = Get-CimInstance Win32_Process -Filter "ProcessId=$serviceProcessId" -ErrorAction SilentlyContinue
    $expected = if ($name -eq 'server') { Join-Path $workspace 'src/server.mjs' } else { Join-Path $PSScriptRoot 'supervisor.mjs' }
    if ($process -and $process.CommandLine.Contains($expected)) { Stop-Process -Id $serviceProcessId -Force }
    Remove-Item -LiteralPath $pidFile
  }
}
Write-Output 'Novel Studio stopped. Startup registration was kept.'
