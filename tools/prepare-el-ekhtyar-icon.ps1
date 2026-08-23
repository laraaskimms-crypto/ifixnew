param(
  [string]$Source = 'C:\Users\zas\Desktop\el-ekhtyar-exe-icon-HD.png',
  [string]$OutputDir = (Join-Path $PSScriptRoot '..\build')
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$OutputDir = [IO.Path]::GetFullPath($OutputDir)
New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
$sourceImage = [Drawing.Image]::FromFile($Source)
try {
  if ($sourceImage.Width -ne 1024 -or $sourceImage.Height -ne 1024) {
    throw "The supplied source must be exactly 1024x1024; got $($sourceImage.Width)x$($sourceImage.Height)."
  }

  $png1024 = Join-Path $OutputDir 'icon-1024.png'
  Copy-Item -LiteralPath $Source -Destination $png1024 -Force

  $sizes = @(16, 24, 32, 48, 64, 128, 256)
  $pngs = @()
  foreach ($size in $sizes) {
    $bitmap = New-Object Drawing.Bitmap($size, $size, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
    try {
      $graphics = [Drawing.Graphics]::FromImage($bitmap)
      try {
        $graphics.Clear([Drawing.Color]::Transparent)
        $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::HighQuality
        $graphics.DrawImage($sourceImage, 0, 0, $size, $size)
      } finally { $graphics.Dispose() }
      $pngPath = Join-Path $OutputDir "icon-$size.png"
      $bitmap.Save($pngPath, [Drawing.Imaging.ImageFormat]::Png)
      # Keep each PNG as one byte array; PowerShell otherwise flattens it into individual bytes.
      $pngs += ,([IO.File]::ReadAllBytes($pngPath))
    } finally { $bitmap.Dispose() }
  }

  $header = New-Object IO.MemoryStream
  $writer = New-Object IO.BinaryWriter($header)
  $writer.Write([uint16]0)
  $writer.Write([uint16]1)
  $writer.Write([uint16]$sizes.Count)

  $directoryBytes = 6 + (16 * $sizes.Count)
  $offset = $directoryBytes
  for ($i = 0; $i -lt $sizes.Count; $i++) {
    $size = $sizes[$i]
    $data = $pngs[$i]
    $writer.Write([byte]($(if ($size -eq 256) { 0 } else { $size })))
    $writer.Write([byte]$(if ($size -eq 256) { 0 } else { $size }))
    $writer.Write([byte]0)
    $writer.Write([byte]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]32)
    $writer.Write([uint32]$data.Length)
    $writer.Write([uint32]$offset)
    $offset += $data.Length
  }
  foreach ($data in $pngs) { $writer.Write($data) }
  $writer.Flush()
  [IO.File]::WriteAllBytes((Join-Path $OutputDir 'icon.ico'), $header.ToArray())
  $writer.Dispose()
  $header.Dispose()
} finally {
  $sourceImage.Dispose()
}

Write-Output "Created $OutputDir\icon-1024.png and $OutputDir\icon.ico with sizes: $($sizes -join ', ')"
