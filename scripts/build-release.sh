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

# Clean and create directories
rm -rf "$versionDir"
mkdir -p "$versionDir"
rm -rf "$latestDir"
mkdir -p "$latestDir"

# Build the binary (Windows GUI: no console window when GOOS=windows)
outputPath="$versionDir/task-board"
if [[ "${GOOS:-}" == "windows" ]]; then
    outputPath="${outputPath}.exe"
fi
echo "Building to $outputPath ..."
ldflags="-s -w"
if [[ "${GOOS:-}" == "windows" ]]; then
    ldflags="$ldflags -H=windowsgui"
fi
go build -o "$outputPath" -ldflags "$ldflags" .
if [[ ! -f "$outputPath" ]]; then
    echo "Build failed: $outputPath not found" >&2
    exit 1
fi

# Copy to latest, keeping the built file name (task-board / task-board.exe)
latestBinary="$latestDir/$(basename "$outputPath")"
cp "$outputPath" "$latestBinary"

echo "Done. Binary in:"
echo "  $versionDir"
echo "  $latestDir (for scheduler)"