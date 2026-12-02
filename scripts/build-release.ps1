<#
.SYNOPSIS
    Build the Go binary and organize it into release/vX.Y.Z/ and release/latest/

.DESCRIPTION
    Reads version from main.go, builds the binary, places it in release/v{version}/,
    and copies it to release/latest/ for scheduler usage.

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
if (Test-Path $latestDir) { Remove-Item $latestDir -Recurse -Force }
New-Item -ItemType Directory -Path $latestDir -Force | Out-Null

# Build the binary (Windows GUI: no console window)
$outputPath = Join-Path $versionDir "task-board.exe"
Write-Host "Building to $outputPath ..."
go build -o $outputPath -ldflags "-s -w -H=windowsgui" $repoRoot
if (-not (Test-Path $outputPath)) {
    Write-Error "Build failed: $outputPath not found"
    exit 1
}

# Copy to latest
$latestBinary = Join-Path $latestDir "task-board.exe"
Copy-Item $outputPath $latestBinary -Force

# Also copy to repo root for convenience (existing scripts may expect it)
$rootBinary = Join-Path $repoRoot "task-board.exe"
try {
    Copy-Item $outputPath $rootBinary -Force -ErrorAction Stop
    Write-Host "  $repoRoot (for local dev)"
} catch {
    Write-Warning "Could not copy to repo root (file in use?): $($_.Exception.Message)"
}

Write-Host "Done. Binary in:"
Write-Host "  $versionDir"
Write-Host "  $latestDir (for scheduler)"