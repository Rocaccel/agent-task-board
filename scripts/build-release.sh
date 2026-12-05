#!/usr/bin/env bash
# Build the Go binary and organize it into release/vX.Y.Z/ and release/latest/
# Usage: ./scripts/build-release.sh

set -euo pipefail
cd "$(dirname "$0")/.."

# Extract version from main.go
version=$(grep -o 'const version = "[^"]*"' main.go | head -1 | sed 's/.*"\(.*\)"/\1/')
if [[ -z "$version" ]]; then
    echo "Could not find version in main.go" >&2
    exit 1
fi
echo "Version: $version"

releaseDir="release"
versionDir="$releaseDir/v$version"
latestDir="$releaseDir/latest"

# Clean and create directories. Do NOT remove 'latest': it holds the binaries
# used by the launch scripts and the scheduler (same rule as build-release.ps1).
rm -rf "$versionDir"
mkdir -p "$versionDir"
mkdir -p "$latestDir"

targetOS="${GOOS:-$(go env GOOS)}"

if [[ "$targetOS" == "windows" ]]; then
    # Windowed build (WebView2 frontend, no console window)
    windowedPath="$versionDir/task-board.exe"
    echo "Building windowed $windowedPath ..."
    go build -tags desktop -o "$windowedPath" -ldflags "-H=windowsgui -s -w" .
    if [[ ! -f "$windowedPath" ]]; then
        echo "Build failed: $windowedPath not found" >&2
        exit 1
    fi

    # Console build: server used by the launch scripts and the scheduler.
    cliPath="$versionDir/task-board-cli.exe"
    echo "Building console $cliPath ..."
    go build -o "$cliPath" -ldflags "-s -w" .
    if [[ ! -f "$cliPath" ]]; then
        echo "Build failed: $cliPath not found" >&2
        exit 1
    fi

    binaries=("$windowedPath" "$cliPath")
else
    outputPath="$versionDir/task-board"
    echo "Building to $outputPath ..."
    go build -o "$outputPath" -ldflags "-s -w" .
    if [[ ! -f "$outputPath" ]]; then
        echo "Build failed: $outputPath not found" >&2
        exit 1
    fi
    binaries=("$outputPath")
fi

# Copy the built binaries into latest; the directory itself is never removed
# (same rule as build-release.ps1).
for bin in "${binaries[@]}"; do
    cp "$bin" "$latestDir/$(basename "$bin")"
done

echo "Done. Binaries in:"
echo "  $versionDir"
echo "  $latestDir (for scheduler)"