# Run this script once to generate PNG icons for the extension.
# Requires PowerShell 5+ and System.Drawing (included in Windows).

Add-Type -AssemblyName System.Drawing

function Make-Icon($size, $path) {
    $bmp = New-Object System.Drawing.Bitmap($size, $size)
    $g   = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias

    # Background gradient (dark blue)
    $bg = [System.Drawing.Color]::FromArgb(255, 26, 26, 46)
    $g.Clear($bg)

    # Rounded rect overlay
    $brush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 10, 77, 140))
    $g.FillRectangle($brush, [int]($size*0.1), [int]($size*0.1), [int]($size*0.8), [int]($size*0.8))

    # White "E" letter
    $font  = New-Object System.Drawing.Font("Arial", [int]($size * 0.5), [System.Drawing.FontStyle]::Bold)
    $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $sf    = New-Object System.Drawing.StringFormat
    $sf.Alignment        = [System.Drawing.StringAlignment]::Center
    $sf.LineAlignment    = [System.Drawing.StringAlignment]::Center
    $rect  = New-Object System.Drawing.RectangleF(0, 0, $size, $size)
    $g.DrawString("E", $font, $white, $rect, $sf)

    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
    Write-Host "Created: $path"
}

$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
Make-Icon 16  "$dir\icon16.png"
Make-Icon 48  "$dir\icon48.png"
Make-Icon 128 "$dir\icon128.png"
Write-Host "Icons generated successfully."
