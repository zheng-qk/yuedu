$ErrorActionPreference = 'Stop'
$workspace = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $workspace
& (Join-Path $PSScriptRoot 'start-mobile-updates.ps1')
$nodePath = & (Join-Path $PSScriptRoot 'node-path.ps1') -Workspace $workspace
# This process stays with the Windows task; it is not a child of a development terminal.
& $nodePath (Join-Path $PSScriptRoot 'supervisor.mjs')
exit $LASTEXITCODE
