# Script: scripts/build-release.ps1
# Builds release zip archive for the agent-task-board project.
# Usage: .
# Sets up a temporary release directory, copies the required files, creates a zip archive, and places it in release/vX.Y.Z/ and release/latest/.

# Define project version (read from server.js)
$version = Select-String -Path "server.js" -Pattern "const VERSION = '([^']+)'" | ForEach-Object { $_.Matches.Groups[1].Value }
if (-not $version) { $version = "0.45.4" }

# Create release directories
$releaseDir = "release/v$version"
$latestDir = "release/latest"
New-Item -ItemType Directory -Path $releaseDir -Force | Out-Null
New-Item -ItemType Directory -Path $latestDir -Force | Out-Null

# Copy necessary files
$files = @(
    "README.md",
    "CHANGELOG.md",
    "LICENSE",
    "favicon.svg",
    "icon-192.png",
    "icon-512.png",
    "manifest.webmanifest",
    "server.js",
    "app.js",
    "todo.css",
    "lib.js",
    "log.js",
    "picker.js",
    "shortcut.js",
    "update.js",
    "package.json",
    "bin",
    "config.example.json",
    "scripts/board.py",
    "scripts/test.ps1",
    "scripts/generate-icon.py",
    "skill/task-board/SKILL.md",
    "skill/task-board/scripts/board.py"
)

foreach ($file in $files) {
    if (Test-Path $file) {
        Copy-Item $file -Destination "$releaseDir/$file"
        Copy-Item $file -Destination "$latestDir/$file"
        Write-Host "Copied $file to release directories"
    } else {
        Write-Warning "File $file not found, skipping"
    }
}

# Create zip archive
$zipPath = "release\${version}.zip"
$filesToZip = Get-ChildItem -Path $releaseDir -Recurse
Add-Type -AssemblyName System.IO.Compression
$zip = [System.IO.Compression.ZipFile]::Open($zipPath, [System.IO.Compression.ZipArchiveMode]::Create)
foreach ($file in $filesToZip) {
    $entryName = $file.FullName.Substring($releaseDir.Length + 1)
    $entry = $zip.CreateEntry($entryName)
    $streamWriter = [System.IO.StreamWriter]::new($entry.Open())
    $streamWriter.Write([System.IO.File]::ReadAllText($file.FullName))
    $streamWriter.Close()
}
$zip.Dispose()
Write-Host "Created release archive: $zipPath"

# Clean up release directory (optional)
Remove-Item -Path $releaseDir -Recurse -Force
Write-Host "Release process completed."