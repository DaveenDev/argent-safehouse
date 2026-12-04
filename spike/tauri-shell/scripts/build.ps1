# M-032 spike build: waits for any running test suite (one heavy command at a time),
# then npm install, icon generation and a timed release build (NSIS).
# Run: powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\build.ps1 [-Step install|icon|build|all]
param([string]$Step = 'all')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
$out = Join-Path $root 'measure'
New-Item -ItemType Directory -Force $out | Out-Null

function Wait-NoTests {
  $deadline = (Get-Date).AddMinutes(60)
  while ($true) {
    # No PIDs are ignored: Windows reuses PIDs (Counterintel L3, M-032).
    $all = Get-CimInstance Win32_Process
    $skip = New-Object System.Collections.Generic.HashSet[int]
    do {
      $added = $false
      foreach ($p in $all) { if ($skip.Contains([int]$p.ParentProcessId) -and $skip.Add([int]$p.ProcessId)) { $added = $true } }
    } while ($added)
    $busy = $all | Where-Object { $_.Name -eq 'node.exe' -and -not $skip.Contains([int]$_.ProcessId) -and $_.CommandLine -match 'node --test|npm-cli\.js"? test' }
    if (-not $busy) { return }
    if ((Get-Date) -gt $deadline) { throw 'Waited 60 min for the test suite to finish' }
    Write-Host ("{0} waiting for test run (pid {1})" -f (Get-Date -Format HH:mm:ss), ($busy.ProcessId -join ','))
    Start-Sleep -Seconds 60
  }
}

if ($Step -in 'install','all') {
  Wait-NoTests
  npm install --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw 'npm install failed' }
}
if ($Step -in 'icon','all') {
  npx tauri icon ..\..\desktop\build\icon.png -o src-tauri\icons
  if ($LASTEXITCODE -ne 0) { throw 'tauri icon failed' }
}
if ($Step -in 'build','all') {
  Wait-NoTests
  $sw = [Diagnostics.Stopwatch]::StartNew()
  # cargo and the CLI log to stderr: with 'Stop' PowerShell 5 ends the script on the first line.
  $ErrorActionPreference = 'Continue'
  cmd /c "npx tauri build > measure\build.log 2>&1"
  $code = $LASTEXITCODE
  $sw.Stop()
  "exit=$code seconds=$([math]::Round($sw.Elapsed.TotalSeconds,1))" | Tee-Object -FilePath (Join-Path $out 'build-time.txt')
  if ($code -ne 0) { throw 'tauri build failed' }
}
