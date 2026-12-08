<#
.SYNOPSIS
    Build the Go binary and organize it into release/vX.Y.Z/ and release/latest/

.DESCRIPTION
    Reads version from main.go, builds the console server binary
    task-board-cli.exe, and places it in release/v{version}/ and
    release/latest/ for the launch scripts and the scheduler.

.USAGE
    powershell -ExecutionPolicy Bypass -File scripts\build-release.ps1
#>

param()

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$mainGo = Join-Path $repoRoot "main.go"

# Extract version from main.go
$versionLine = Select-String -Path $mainGo -Pattern 'const version = "(.+)"' | Select-Object -First 1
if (-not $versionLine) {
    Write-Error "Could not find version in main.go"
    exit 1
}
$version = $versionLine.Matches.Groups[1].Value
Write-Host "Version: $version"

$releaseDir = Join-Path $repoRoot "release"
$versionDir = Join-Path $releaseDir "v$version"
$latestDir = Join-Path $releaseDir "latest"

# Clean and create directories
if (Test-Path $versionDir) { Remove-Item $versionDir -Recurse -Force }
New-Item -ItemType Directory -Path $versionDir -Force | Out-Null
# Do NOT remove the 'latest' directory; it holds the running binary.
New-Item -ItemType Directory -Path $latestDir -Force | Out-Null

# Console binary: server used by the launch scripts and the scheduler.
$cliPath = Join-Path $versionDir "task-board-cli.exe"
Write-Host "Building $cliPath ..."
go build -o $cliPath -ldflags "-s -w" $repoRoot
if (-not (Test-Path $cliPath)) {
    Write-Error "Build failed: $cliPath not found"
    exit 1
}

# Copy to latest. A running executable locks its own file on Windows:
# the scheduler server locks task-board-cli.exe. Stop the locking
# processes, copy, and relaunch headless (the scheduler's launch mode).
function Copy-ToLatest {
    param([string]$Source, [string]$Destination)
    try {
        Copy-Item $Source $Destination -Force
        return
    } catch {
        $copyError = $_.Exception.Message
        $processName = [System.IO.Path]::GetFileNameWithoutExtension($Destination)
        $locking = @(Get-Process -Name $processName -ErrorAction SilentlyContinue |
            Where-Object { $_.Path -eq $Destination })
        if ($locking.Count -eq 0) {
            # The locking process may have exited between the failed copy
            # and the check above: retry once before giving up.
            try {
                Copy-Item $Source $Destination -Force
            } catch {
                Write-Warning "Could not update ${Destination}: $copyError New binary stays in $versionDir."
            }
            return
        }
        Write-Host "Stopping $($locking.Count) process(es) running from $Destination ..."
        $locking | Stop-Process -Force -ErrorAction SilentlyContinue
        $deadline = (Get-Date).AddSeconds(10)
        while ((Get-Date) -lt $deadline -and
               @(Get-Process -Name $processName -ErrorAction SilentlyContinue |
                   Where-Object { $_.Path -eq $Destination }).Count -gt 0) {
            Start-Sleep -Milliseconds 200
        }
        try {
            Copy-Item $Source $Destination -Force
        } catch {
            Write-Warning "Could not update ${Destination}: $copyError New binary stays in $versionDir."
        } finally {
            Start-Process "conhost.exe" -ArgumentList "--headless", ('"' + $Destination + '"') `
                -WindowStyle Hidden -ErrorAction SilentlyContinue
            $restartDeadline = (Get-Date).AddSeconds(10)
            $restarted = $false
            while ((Get-Date) -lt $restartDeadline) {
                if (@(Get-Process -Name $processName -ErrorAction SilentlyContinue |
                        Where-Object { $_.Path -eq $Destination }).Count -gt 0) {
                    $restarted = $true
                    break
                }
                Start-Sleep -Milliseconds 250
            }
            if ($restarted) {
                Write-Host "Server restarted from $Destination"
            } else {
                Write-Warning "Server did not restart automatically; start $Destination manually."
            }
        }
    }
}

$latestCli = Join-Path $latestDir "task-board-cli.exe"
Copy-ToLatest $cliPath $latestCli

Write-Host "Done. Binary in:"
Write-Host "  $versionDir"
Write-Host "  $latestDir (for scheduler)"
Write-Host "  task-board-cli.exe    — console server (start-server/restart-server)"
