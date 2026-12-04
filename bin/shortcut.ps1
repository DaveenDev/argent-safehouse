param([string]$Desktop = [Environment]::GetFolderPath('Desktop'))
$repo = Split-Path -Parent $PSScriptRoot
$vbs = Join-Path $repo 'bin\launch.vbs'
$lnk = Join-Path $Desktop 'Argent Safehouse.lnk'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$s.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
$s.Arguments = '"' + $vbs + '"'
$s.WorkingDirectory = $repo
$s.Description = 'Argent Safehouse command center'
$s.Save()
Write-Output $lnk
