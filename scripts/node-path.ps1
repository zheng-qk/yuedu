param([Parameter(Mandatory=$true)][string]$Workspace)
$deployment = Join-Path $Workspace 'data\deployment.json'
if (Test-Path -LiteralPath $deployment) {
  $configured = (Get-Content -Raw -Encoding UTF8 -LiteralPath $deployment | ConvertFrom-Json).nodeExe
  if ($configured -and (Test-Path -LiteralPath $configured -PathType Leaf)) { return $configured }
}
return (Get-Command node.exe -ErrorAction Stop).Source
