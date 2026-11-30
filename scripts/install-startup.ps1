$ErrorActionPreference = 'Stop'
$workspace = Split-Path -Parent $PSScriptRoot
$entry = Join-Path $PSScriptRoot 'run-service.ps1'
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -File "' + $entry + '"') -WorkingDirectory $workspace
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -Hidden -StartWhenAvailable
Register-ScheduledTask -TaskName 'NovelStudio' -Action $action -Principal $principal -Trigger $trigger -Settings $settings -Description 'Novel Studio background service for the signed-in user; accessible over existing Tailscale.' -Force | Out-Null
# Retire only this app's previous login entry after registration succeeds.
Remove-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'NovelStudio' -ErrorAction SilentlyContinue
Write-Output 'Novel Studio registered as a hidden Windows background task for this user.'
