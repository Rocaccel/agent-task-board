@echo off
:: Restart Task Board console server (Go): kill existing task-board-cli.exe, then start it.
:: Uses release/latest/task-board-cli.exe built by build-release.ps1
:: Usage: restart-server.bat
powershell -ExecutionPolicy Bypass -Command "Get-Process task-board-cli -ErrorAction SilentlyContinue | Stop-Process -Force"
timeout /t 1 >nul
start /b "" release\latest\task-board-cli.exe serve --headless
exit
