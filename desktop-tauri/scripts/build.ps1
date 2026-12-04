# desktop-tauri build helper (ARG-085, R1). Cargo must run from PowerShell: Git Bash puts /usr/bin/link before MSVC's.
# Waits for any running test suite (one heavy command at a time), then runs one step. Output goes to build-out\<step>.log.
# Run: powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\build.ps1 -Step install|check|test|debug|release
# -NoWait skips the test-run wait (only when the run it would wait for is known to be idle or hung).
param([string]$Step = 'debug', [switch]$NoWait)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
$out = Join-Path $root 'build-out'
New-Item -ItemType Directory -Force $out | Out-Null

function Wait-NoTests {
  if ($NoWait) { return }
  $deadline = (Get-Date).AddMinutes(60)
  while ($true) {
    $busy = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'node --test|npm-cli\.js"? test' }
    if (-not $busy) { return }
    if ((Get-Date) -gt $deadline) { throw 'Waited 60 min for the test suite to finish' }
    Write-Host ("{0} waiting for test run (pid {1})" -f (Get-Date -Format HH:mm:ss), ($busy.ProcessId -join ','))
    Start-Sleep -Seconds 60
  }
}

function Run-Logged([string]$name, [string]$cmd) {
  Wait-NoTests
  $sw = [Diagnostics.Stopwatch]::StartNew()
  # cargo and the CLI log to stderr: with 'Stop' PowerShell 5 ends the script on the first line, so run through cmd.
  $ErrorActionPreference = 'Continue'
  cmd /c "$cmd > build-out\$name.log 2>&1"
  $code = $LASTEXITCODE
  $sw.Stop()
  "$name exit=$code seconds=$([math]::Round($sw.Elapsed.TotalSeconds,1))" | Tee-Object -FilePath (Join-Path $out "$name-result.txt")
  if ($code -ne 0) { throw "$name failed (see build-out\$name.log)" }
}

switch ($Step) {
  'install' { npm install --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw 'npm install failed' } }
  'check'   { Run-Logged 'check' 'cargo check --manifest-path src-tauri\Cargo.toml' }
  'test'    { Run-Logged 'test' 'cargo test --manifest-path src-tauri\Cargo.toml' }
  'debug'   { Run-Logged 'debug' 'cargo build --manifest-path src-tauri\Cargo.toml' }
  'release' { Run-Logged 'release' 'npx tauri build' }
  default   { throw "unknown step $Step" }
}
