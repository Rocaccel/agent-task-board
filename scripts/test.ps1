$ErrorActionPreference = 'Continue'
Set-Location (Join-Path $PSScriptRoot '..')

$suites = @(
    @('unit', 'node', 'test/unit.js'),
    @('api', 'python', 'test/api.py'),
    @('lan', 'python', 'test/lan.py'),
    @('port', 'python', 'test/port.py'),
    @('reconnect', 'python', 'test/reconnect.py'),
    @('skill', 'python', 'test/skill.py'),
    @('e2e', 'python', 'test/e2e.py')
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
