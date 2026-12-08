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

# Clean and create directories. Do NOT remove 'latest': it holds the binary
# used by the launch scripts and the scheduler (same rule as build-release.ps1).
rm -rf "$versionDir"
mkdir -p "$versionDir"
mkdir -p "$latestDir"

targetOS="${GOOS:-$(go env GOOS)}"
if [[ "$targetOS" == "windows" ]]; then
    outputPath="$versionDir/task-board-cli.exe"
else
    outputPath="$versionDir/task-board"
fi

echo "Building $outputPath ..."
go build -o "$outputPath" -ldflags "-s -w" .
if [[ ! -f "$outputPath" ]]; then
    echo "Build failed: $outputPath not found" >&2
    exit 1
fi

# Copy the built binary into latest; the directory itself is never removed
# (same rule as build-release.ps1).
cp "$outputPath" "$latestDir/$(basename "$outputPath")"

echo "Done. Binary in:"
echo "  $versionDir"
echo "  $latestDir (for scheduler)"
