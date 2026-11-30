param([Parameter(Mandatory)][string]$Source)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$output = Join-Path (Split-Path -Parent $PSScriptRoot) 'data\reference-portraits'
New-Item -ItemType Directory -Path $output -Force | Out-Null
$photo = [System.Drawing.Bitmap]::new((Resolve-Path -LiteralPath $Source).Path)
try {
  $split = [int][Math]::Floor($photo.Width * 0.493)
  $bounds = @{
    'bangbang-portrait.jpg' = [System.Drawing.Rectangle]::new(0, 0, $split, $photo.Height)
    'yaya-portrait.jpg' = [System.Drawing.Rectangle]::new($split, 0, $photo.Width - $split, $photo.Height)
  }
  $jpeg = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
  $params = [System.Drawing.Imaging.EncoderParameters]::new(1)
  $params.Param[0] = [System.Drawing.Imaging.EncoderParameter]::new([System.Drawing.Imaging.Encoder]::Quality, [long]96)
  try {
    foreach ($name in $bounds.Keys) {
      $crop = $photo.Clone($bounds[$name], [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
      try { $crop.Save((Join-Path $output $name), $jpeg, $params) } finally { $crop.Dispose() }
    }
  } finally { $params.Dispose() }
} finally { $photo.Dispose() }
