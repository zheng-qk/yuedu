param([ValidateSet('read','write')][string]$Action, [string]$DataDir)
$ErrorActionPreference = 'Stop'
$secretPath = Join-Path $DataDir 'credentials.dpapi'
if ($Action -eq 'write') {
  $payload = [Console]::In.ReadToEnd()
  $null = $payload | ConvertFrom-Json
  $secure = ConvertTo-SecureString -String $payload -AsPlainText -Force
  $cipher = ConvertFrom-SecureString -SecureString $secure
  [IO.File]::WriteAllText($secretPath, $cipher)
} else {
  $secure = ConvertTo-SecureString ([IO.File]::ReadAllText($secretPath))
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { [Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}
