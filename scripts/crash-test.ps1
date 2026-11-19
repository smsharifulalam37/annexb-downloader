# Crash test for the download engine (milestone 1).
# Downloads a 2 GiB file over 8 connections, hard-kills the process partway, resumes it
# in a new process, and checks the result is byte-for-byte identical (SHA-256).
#   powershell -ExecutionPolicy Bypass -File scripts\crash-test.ps1 [-SizeMb 2048] [-KillAfterSec 6]
param([int]$SizeMb = 2048, [int]$KillAfterSec = 6, [int]$RateKbps = 16384, [int]$Port = 8787)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$work = Join-Path $root 'testdata\crash'
$bin = Join-Path $root 'target\release'
Set-Location $root
cargo build --release -p dm-core --bins
if ($LASTEXITCODE) { throw 'build failed' }
New-Item -ItemType Directory -Force $work | Out-Null
Remove-Item "$work\dm.db*", "$work\out" -Recurse -Force -ErrorAction SilentlyContinue
$src = Join-Path $work "source-$SizeMb.bin"

$server = Start-Process "$bin\dm-testserver.exe" -ArgumentList "`"$src`"", '--port', $Port, '--rate-kbps', $RateKbps, '--make-mb', $SizeMb -PassThru -NoNewWindow -RedirectStandardOutput "$work\server.log"
while (-not (Select-String -Path "$work\server.log" -Pattern 'serving' -Quiet -ErrorAction SilentlyContinue)) { Start-Sleep -Milliseconds 300 }
$url = "http://127.0.0.1:$Port/source-$SizeMb.bin"
try {
  "== 1. start download, kill it after $KillAfterSec s"
  $dm = Start-Process "$bin\dm.exe" -ArgumentList 'get', $url, '--db', "`"$work\dm.db`"", '--dir', "`"$work\out`"", '--connections', '8' -PassThru -NoNewWindow -RedirectStandardOutput "$work\run1.log"
  Start-Sleep -Seconds $KillAfterSec
  Stop-Process -Id $dm.Id -Force           # like Task Manager > End task: no cleanup runs
  $dm.WaitForExit()
  Get-Content "$work\run1.log" | Select-Object -Last 3
  "== 2. state after the kill"
  & "$bin\dm.exe" list --db "$work\dm.db"
  "== 3. resume in a new process"
  & "$bin\dm.exe" resume --db "$work\dm.db" --connections 8 | Select-Object -Last 4
  "== 4. compare"
  $a = (Get-FileHash $src -Algorithm SHA256).Hash
  $b = (Get-FileHash (Get-ChildItem "$work\out" -File | Where-Object Extension -ne '.part' | Select-Object -First 1).FullName -Algorithm SHA256).Hash
  "source  $a"; "result  $b"
  if ($a -eq $b) { 'PASS: identical after kill + resume' } else { 'FAIL: hashes differ'; exit 1 }
} finally {
  Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
}
