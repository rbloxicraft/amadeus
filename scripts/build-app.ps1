$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$exe = Join-Path $root 'Amadeus.exe'
$logo = Join-Path $root 'frontend\vendor\brand\amadeus-logo.png'
$icon = Join-Path $root 'data\amadeus-color.ico'
$options = @('/nologo', '/target:winexe', '/reference:System.Windows.Forms.dll', "/out:$exe")
if (Test-Path -LiteralPath $logo) {
    Add-Type -AssemblyName System.Drawing
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $icon) | Out-Null
    $image = [Drawing.Image]::FromFile($logo)
    # GetHicon suivi de Icon.Save reduit le logo a 16 couleurs sous Windows
    # PowerShell. Encapsuler les PNG 32 bits directement, avec leur transparence.
    $sizes = @(16, 20, 24, 32, 40, 48, 64, 96, 128, 256)
    $stream = [IO.BinaryWriter]::new([IO.File]::Create($icon))
    try {
        $stream.Write([uint16]0)
        $stream.Write([uint16]1)
        $stream.Write([uint16]$sizes.Count)
        $offset = 6 + 16 * $sizes.Count
        foreach ($size in $sizes) {
            $bitmap = [Drawing.Bitmap]::new($size, $size, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
            $graphics = [Drawing.Graphics]::FromImage($bitmap)
            $png = [IO.MemoryStream]::new()
            try {
                $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
                $scale = $size / [Math]::Max($image.Width, $image.Height)
                $w = [int]($scale * $image.Width)
                $h = [int]($scale * $image.Height)
                $rect = [Drawing.Rectangle]::new([int](($size-$w)/2), [int](($size-$h)/2), $w, $h)
                $graphics.DrawImage($image, $rect)
                $bitmap.Save($png, [Drawing.Imaging.ImageFormat]::Png)
                $stream.Write([byte]($size % 256))
                $stream.Write([byte]($size % 256))
                $stream.Write([uint16]0)
                $stream.Write([uint16]1)
                $stream.Write([uint16]32)
                $stream.Write([uint32]$png.Length)
                $stream.Write([uint32]$offset)
                $next = $stream.BaseStream.Position
                $stream.BaseStream.Position = $offset
                $stream.Write($png.ToArray())
                $offset += $png.Length
                $stream.BaseStream.Position = $next
            } finally {
                $png.Dispose()
                $graphics.Dispose()
                $bitmap.Dispose()
            }
        }
    } finally {
        $stream.Dispose()
        $image.Dispose()
    }
    $options += "/win32icon:$icon"
}
& $compiler @options (Join-Path $PSScriptRoot 'Amadeus.cs')
if ($LASTEXITCODE -ne 0) { throw 'Compilation de Amadeus.exe impossible.' }
$shell = New-Object -ComObject WScript.Shell
foreach ($location in 'DesktopDirectory', 'Programs') {
    $folder = [Environment]::GetFolderPath($location)
    $shortcut = $shell.CreateShortcut((Join-Path $folder 'Amadeus.lnk'))
    $shortcut.TargetPath = $exe
    $shortcut.WorkingDirectory = $root
    $shortcut.IconLocation = if (Test-Path -LiteralPath $logo) { "$icon,0" } else { "$exe,0" }
    $shortcut.Save()
}
