@echo off
:: Start Task Board server (Go) with no console window.
:: Usage: start-server.bat
powershell -ExecutionPolicy Bypass -WindowStyle Hidden -Command "Get-Item task-board.exe | ForEach-Object { Start-Process -FilePath $_.FullName -ArgumentList 'serve' -WindowStyle Hidden }"
exit
