@echo off
:: Start Task Board console server (Go) with no console window.
:: Uses release/latest/task-board-cli.exe built by build-release.ps1
:: Usage: start-server.bat
powershell -ExecutionPolicy Bypass -WindowStyle Hidden -Command "Get-Item release\latest\task-board-cli.exe | ForEach-Object { Start-Process -FilePath $_.FullName -ArgumentList 'serve','--headless' -WindowStyle Hidden }"
exit
