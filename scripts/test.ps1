$ErrorActionPreference = 'Continue'
Set-Location (Join-Path $PSScriptRoot '..')

$suites = @(
    @('unit', 'node', 'test/unit.js'),
    @('api', 'node', 'test/api.js'),
    @('lan', 'node', 'test/lan.js'),
    @('port', 'node', 'test/port.js'),
    @('reconnect', 'node', 'test/reconnect.js'),
    @('skill', 'python', 'test/skill.py'),
    @('e2e', 'node', 'test/e2e.js')
)

$failed = @()
foreach ($s in $suites) {
    Write-Host "=== $($s[0]) ==="
    & $s[1] $s[2]
    if ($LASTEXITCODE -ne 0) { $failed += $s[0] }
}

if ($failed) {
    Write-Host ("FAILED: " + ($failed -join ', '))
    exit 1
}
Write-Host 'All suites passed'
exit 0
