@echo off
:: Restart Task Board server (Go): kill existing task-board.exe, then start it.
:: Uses release/latest/task-board.exe built by build-release.ps1
:: Usage: restart-server.bat
powershell -ExecutionPolicy Bypass -Command "Get-Process task-board -ErrorAction SilentlyContinue | Stop-Process -Force"
timeout /t 1 >nul
start /b "" release\latest\task-board.exe serve
exit
