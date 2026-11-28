@echo off
:: Restart Task Board server: kill existing node server.js, then start it
:: Usage: restart-server.bat

:: Use PowerShell to find and kill only node processes running server.js
powershell -ExecutionPolicy Bypass -Command "Get-WmiObject Win32_Process -Filter \"name='node.exe'\" | Where-Object { $_.CommandLine -like '*server.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"

:: Start the server in a hidden window
powershell -ExecutionPolicy Bypass -WindowStyle Hidden -Command "node server.js"
exit