<#
.SYNOPSIS
    Run every test suite and promote the built binary to release/latest.

.DESCRIPTION
    Builds the server into a temp folder, runs each suite against that fresh
    binary, and copies it to release/latest/ only when every suite passes.
    Nothing is written to the repository root.

.USAGE
    powershell -ExecutionPolicy Bypass -File scripts\test.ps1
#>

param()

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

# Fresh binary in a temp folder: tests must never run a stale build.
$binDir = Join-Path ([System.IO.Path]::GetTempPath()) "task-board-test"
New-Item -ItemType Directory -Path $binDir -Force | Out-Null
$binary = Join-Path $binDir "task-board-cli.exe"
Write-Host "Building $binary ..."
go build -o $binary .
if (-not (Test-Path $binary)) {
    Write-Error "go build failed"
    exit 1
}

$suites = @(
    @{ name = "go unit";   run = { go test ./... } },
    @{ name = "api";       run = { python test/api_go.py } },
    @{ name = "e2e";       run = { python test/test/e2e.py } },
    @{ name = "lan";       run = { python test/test/lan.py } },
    @{ name = "port";      run = { python test/test/port.py } },
    @{ name = "reconnect"; run = { python test/test/reconnect.py } },
    @{ name = "skill";     run = { python test/test/skill.py } }
)

$failed = @()
foreach ($s in $suites) {
    Write-Host ""
    Write-Host ("=== {0} ===" -f $s.name)
    & $s.run
    if ($LASTEXITCODE -ne 0) {
        $failed += $s.name
    }
}

Write-Host ""
if ($failed.Count -gt 0) {
    Write-Host ("FAILED: {0}" -f ($failed -join ", "))
    Write-Host "release/latest was not updated."
    exit 1
}

$latestDir = Join-Path $repoRoot "release\latest"
New-Item -ItemType Directory -Path $latestDir -Force | Out-Null
$latestBinary = Join-Path $latestDir "task-board-cli.exe"
Copy-Item $binary $latestBinary -Force

Write-Host "All suites passed."
Write-Host "Binary promoted to $latestBinary"
