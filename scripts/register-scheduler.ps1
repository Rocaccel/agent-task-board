<#
.SYNOPSIS
    Registers the Task Board console server as a Windows Scheduled Task.

.DESCRIPTION
    Creates (or updates) a scheduled task that starts the console server
    release\latest\task-board-cli.exe at user logon, without a console window.
    The windowed task-board.exe must NOT be used here: it would open a window
    at every login.

    The repository path is derived from the script location, so no personal
    absolute path is stored in the repository.

    Requires administrator rights to register a scheduled task.

.PARAMETER TaskName
    Name of the scheduled task. Default: "Task Board Server".
    Use -Force behaviour: re-registration overwrites an existing task silently.

.PARAMETER DelaySeconds
    Delay after logon before the server starts. Default: 30 seconds.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\register-scheduler.ps1

.EXAMPLE
    # Unregister (remove) the scheduled task when it is no longer needed:
    Unregister-ScheduledTask -TaskName "Task Board Server" -Confirm:$false

.NOTES
    Runs on Windows with PowerShell 5.1+ and the ScheduledTasks module.
    Run the script from an elevated PowerShell prompt.
#>

param(
    [string]$TaskName = "Task Board Server",
    [int]$DelaySeconds = 30
)

$ErrorActionPreference = "Stop"

# Require administrator rights.
$isAdmin = ([Security.Principal.WindowsPrincipal] `
    [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(`
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Error "Administrator rights are required to register a scheduled task. Run PowerShell as administrator."
    exit 1
}

# Repository root: parent folder of the scripts directory.
$repoRoot = Split-Path -Parent $PSScriptRoot
$cliExe = Join-Path $repoRoot "release\latest\task-board-cli.exe"

if (-not (Test-Path $cliExe)) {
    Write-Error "Console binary not found: $cliExe. Run scripts\build-release.ps1 first."
    exit 1
}

# Action: run the console binary with no visible window. Task Scheduler
# launches a console app with a visible window under InteractiveToken, so we
# run it through conhost.exe --headless (a single process, no PowerShell
# wrapper). The server keeps running with a hidden console for its lifetime.
$action = New-ScheduledTaskAction -Execute "conhost.exe" `
    -Argument "--headless $cliExe"

# Trigger: at user logon, small delay so the desktop is ready.
$trigger = New-ScheduledTaskTrigger -AtLogOn -Delay (New-TimeSpan -Seconds $DelaySeconds)

# Principal: current user, interactive token, least privilege.
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" `
    -LogonType InteractiveToken -RunLevel LeastPrivilege

# Settings: allow start on demand, run if network available, no battery constraints.
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartOnDemand `
    -StartWhenAvailable `
    -DontStartIfOnBatteries:$false `
    -DontStopIfGoingOnBatteries:$false `
    -ExecutionTimeLimit (New-TimeSpan -Hours 0) `
    -Priority 7 `
    -Hidden:$false

# Register the task. -Force overwrites an existing task with the same name.
$task = New-ScheduledTask -Action $action -Trigger $trigger `
    -Principal $principal -Settings $settings `
    -Description "Task Board console server — starts at logon, no window."

Register-ScheduledTask -TaskName $TaskName -InputObject $task -Force -ErrorAction Stop

Write-Host "Scheduled task '$TaskName' registered."
Write-Host "  Action: $cliExe"
Write-Host "  Trigger: at logon (+${DelaySeconds}s)"
Write-Host "  This launches the console server (task-board-cli.exe) from release/latest."
