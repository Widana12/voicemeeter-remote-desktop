Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root 'build'
New-Item -ItemType Directory -Force -Path $out | Out-Null

function New-RoundedPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function Draw-Icon([int]$size, [string]$file, [bool]$withBackground) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::Transparent)
  $scale = $size / 108.0
  $g.ScaleTransform($scale, $scale)

  $track = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml('#2A3B55'))
  $amber = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml('#FFB454'))
  $green = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml('#3DDC97'))
  $blue = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml('#5B9DFF'))

  if ($withBackground) {
    $bg = New-RoundedPath 0 0 108 108 24
    $bgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml('#0B0F14'))
    $g.FillPath($bgBrush, $bg)
    $ring = New-Object System.Drawing.Pen([System.Drawing.ColorTranslator]::FromHtml('#223044'), 2.0)
    $g.DrawPath($ring, $bg)
  }

  $t1 = New-RoundedPath 30 22 6 64 3
  $t2 = New-RoundedPath 51 22 6 64 3
  $t3 = New-RoundedPath 72 22 6 64 3
  $g.FillPath($track, $t1)
  $g.FillPath($track, $t2)
  $g.FillPath($track, $t3)

  $k1 = New-RoundedPath 25 52 16 11 4
  $k2 = New-RoundedPath 46 33 16 11 4
  $k3 = New-RoundedPath 67 62 16 11 4
  $g.FillPath($amber, $k1)
  $g.FillPath($green, $k2)
  $g.FillPath($blue, $k3)

  $track.Dispose(); $amber.Dispose(); $green.Dispose(); $blue.Dispose()
  $g.Dispose()
  $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

Draw-Icon 512 (Join-Path $out 'icon.png') $true
Draw-Icon 32 (Join-Path $out 'tray.png') $false
Write-Output ('icon: ' + (Join-Path $out 'icon.png'))
Write-Output ('tray: ' + (Join-Path $out 'tray.png'))
