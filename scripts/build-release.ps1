<#
.SYNOPSIS
    Build the Go binaries and organize them into release/vX.Y.Z/ and release/latest/

.DESCRIPTION
    Reads version from main.go, builds two binaries:
      * task-board.exe  — windowed build (WebView2, -tags desktop, no console)
      * task-board-cli.exe — console server build
    Places them in release/v{version}/ and copies to release/latest/ for the
    launch scripts and the scheduler.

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
# Do NOT remove the 'latest' directory; it holds both binaries.
New-Item -ItemType Directory -Path $latestDir -Force | Out-Null

# App icon for the windowed binary: generate web/favicon.ico from the SVG,
# then embed it into task-board.exe as a Windows resource (window + file icon).
$rsrc = Get-Command rsrc -ErrorAction SilentlyContinue
if (-not $rsrc) {
    $rsrcPath = Join-Path $env:USERPROFILE "go\bin\rsrc.exe"
    if (-not (Test-Path $rsrcPath)) {
        Write-Error "rsrc.exe not found. Install it: go install github.com/akavel/rsrc@latest"
        exit 1
    }
    $rsrc = $rsrcPath
}

$iconPy = Join-Path $repoRoot "scripts\generate-icon.py"
& python $iconPy
if ($LASTEXITCODE -ne 0) {
    Write-Error "Icon generation failed: $iconPy"
    exit 1
}

$syso = Join-Path $repoRoot "rsrc_windows_amd64.syso"
try {
    & $rsrc -ico (Join-Path $repoRoot "web\favicon.ico") -o $syso
    if ($LASTEXITCODE -ne 0) {
        Write-Error "rsrc failed to embed the icon"
        exit 1
    }

    # Windowed binary: WebView2 frontend, no console window.
    $windowedPath = Join-Path $versionDir "task-board.exe"
    Write-Host "Building windowed $windowedPath ..."
    go build -tags desktop -o $windowedPath -ldflags "-H=windowsgui -s -w" $repoRoot
    if (-not (Test-Path $windowedPath)) {
        Write-Error "Build failed: $windowedPath not found"
        exit 1
    }
}
finally {
    # The .syso is a build artifact: remove it so the console build below
    # stays icon-free and the repository stays clean.
    if (Test-Path $syso) { Remove-Item $syso -Force -ErrorAction SilentlyContinue }
}

# Console binary: server used by the launch scripts and the scheduler.
$cliPath = Join-Path $versionDir "task-board-cli.exe"
Write-Host "Building console $cliPath ..."
go build -o $cliPath -ldflags "-s -w" $repoRoot
if (-not (Test-Path $cliPath)) {
    Write-Error "Build failed: $cliPath not found"
    exit 1
}

# Copy to latest. A running executable locks its own file on Windows:
# the scheduler server locks task-board-cli.exe, and an open windowed
# app locks task-board.exe. For the server we stop the locking
# processes, copy, and relaunch headless (the scheduler's launch mode).
# The windowed app we never stop: skip its copy with a warning instead
# (the new binary is already in the version folder).
function Copy-ToLatest {
    param([string]$Source, [string]$Destination, [switch]$RestartServer)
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
        if (-not $RestartServer) {
            Write-Warning "Could not update ${Destination}: $copyError New binary stays in $versionDir."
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

$latestWindowed = Join-Path $latestDir "task-board.exe"
$latestCli = Join-Path $latestDir "task-board-cli.exe"
Copy-ToLatest $windowedPath $latestWindowed
Copy-ToLatest $cliPath $latestCli -RestartServer

Write-Host "Done. Binaries in:"
Write-Host "  $versionDir"
Write-Host "  $latestDir (for scheduler)"
Write-Host "  task-board.exe        — windowed app (default launch)"
Write-Host "  task-board-cli.exe    — console server (start-server/restart-server)"
