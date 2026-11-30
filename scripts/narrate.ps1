param([ValidateSet('voices','synthesize')][string]$Action='voices',[string]$RequestFile)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
$speaker=New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $voices=@($speaker.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like 'zh-*' } | ForEach-Object {
    [pscustomobject]@{id=$_.VoiceInfo.Name;name=$_.VoiceInfo.Name;lang=$_.VoiceInfo.Culture.Name}
  })
  if ($Action -eq 'voices') { ConvertTo-Json -InputObject $voices -Compress; exit 0 }
  $request=[IO.File]::ReadAllText($RequestFile,[Text.Encoding]::UTF8) | ConvertFrom-Json
  if (-not ($voices | Where-Object { $_.id -eq $request.voice })) { throw 'Requested Chinese voice is unavailable' }
  $speaker.SelectVoice($request.voice)
  $format=New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000,[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,[System.Speech.AudioFormat.AudioChannel]::Mono)
  $speaker.SetOutputToWaveFile([string]$request.output,$format)
  $speaker.Speak([string]$request.text)
  $speaker.SetOutputToNull()
  Write-Output '{"ok":true}'
} finally { $speaker.Dispose() }
