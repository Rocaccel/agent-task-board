@echo off
:: Restart Task Board server: kill existing node server.js, then start it
:: Usage: restart-server.bat

:: Find and kill any node process running server.js
taskkill /f /im node.exe >nul 2>&1

:: Start the server in a hidden window
powershell -ExecutionPolicy Bypass -WindowStyle Hidden -Command "node server.js"
exit