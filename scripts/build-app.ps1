$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$exe = Join-Path $root 'Amadeus.exe'
$logo = Join-Path $root 'frontend\vendor\brand\amadeus-logo.png'
$icon = Join-Path $root 'data\amadeus.ico'
$options = @('/nologo', '/target:winexe', '/reference:System.Windows.Forms.dll', "/out:$exe")
if (Test-Path -LiteralPath $logo) {
    Add-Type -AssemblyName System.Drawing
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $icon) | Out-Null
    $image = [Drawing.Image]::FromFile($logo)
    $bitmap = [Drawing.Bitmap]::new($image, 256, 256)
    $stream = [IO.File]::Create($icon)
    try {
        $appIcon = [Drawing.Icon]::FromHandle($bitmap.GetHicon())
        $appIcon.Save($stream)
    } finally {
        $stream.Dispose()
        $bitmap.Dispose()
        $image.Dispose()
    }
    $options += "/win32icon:$icon"
}
& $compiler @options (Join-Path $PSScriptRoot 'Amadeus.cs')
if ($LASTEXITCODE -ne 0) { throw 'Compilation de Amadeus.exe impossible.' }
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $desktop 'Amadeus.lnk'))
$shortcut.TargetPath = $exe
$shortcut.WorkingDirectory = $root
$shortcut.IconLocation = "$exe,0"
$shortcut.Save()
