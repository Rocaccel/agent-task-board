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

# A running server locks its own exe on Windows, so a plain Copy-Item to
# release\latest fails while the scheduler server is up. Stop the server
# processes running from that exact path, copy, then relaunch the server
# headless (the same way the scheduled task starts it). A promotion
# failure only warns: every suite has already passed at this point.
$promoted = $false
try {
    Copy-Item $binary $latestBinary -Force
    $promoted = $true
} catch {
    $copyError = $_.Exception.Message
    $locking = @(Get-Process -Name "task-board-cli" -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -eq $latestBinary })
    if ($locking.Count -eq 0) {
        # The locking process may have exited between the failed copy and
        # the check above: retry once before giving up.
        try {
            Copy-Item $binary $latestBinary -Force
            $promoted = $true
        } catch {
            Write-Warning "Could not update ${latestBinary}: $copyError"
        }
    } else {
        Write-Host "Stopping $($locking.Count) server process(es) running from $latestBinary ..."
        $locking | Stop-Process -Force -ErrorAction SilentlyContinue
        $deadline = (Get-Date).AddSeconds(10)
        while ((Get-Date) -lt $deadline -and
               @(Get-Process -Name "task-board-cli" -ErrorAction SilentlyContinue |
                   Where-Object { $_.Path -eq $latestBinary }).Count -gt 0) {
            Start-Sleep -Milliseconds 200
        }
        try {
            Copy-Item $binary $latestBinary -Force
            $promoted = $true
        } catch {
            Write-Warning "Could not update ${latestBinary}: $copyError"
        } finally {
            Start-Process "conhost.exe" -ArgumentList "--headless", ('"' + $latestBinary + '"') `
                -WindowStyle Hidden -ErrorAction SilentlyContinue
            $restartDeadline = (Get-Date).AddSeconds(10)
            $restarted = $false
            while ((Get-Date) -lt $restartDeadline) {
                if (@(Get-Process -Name "task-board-cli" -ErrorAction SilentlyContinue |
                        Where-Object { $_.Path -eq $latestBinary }).Count -gt 0) {
                    $restarted = $true
                    break
                }
                Start-Sleep -Milliseconds 250
            }
            if ($restarted) {
                Write-Host "Server restarted from $latestBinary"
            } else {
                Write-Warning "Server did not restart automatically; start $latestBinary manually."
            }
        }
    }
}

Write-Host "All suites passed."
if ($promoted) {
    Write-Host "Binary promoted to $latestBinary"
} else {
    Write-Warning "release/latest was not updated. Stop the server running from $latestBinary and re-run."
}
