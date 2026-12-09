@echo off
rem Installs packages only when package-lock.json changed, then starts NPC voices hidden.
rem Run by the job queue auto-updater (see autoupdate.json) after a pull.
cd /d "%~dp0..\.."
set NEED=0
if not exist node_modules\.package-lock.json set NEED=1
if "%NEED%"=="0" powershell -NoProfile -Command "if ((Get-Item package-lock.json).LastWriteTime -gt (Get-Item node_modules\.package-lock.json).LastWriteTime) { exit 1 }"
if errorlevel 1 set NEED=1
if "%NEED%"=="1" call npm ci --no-audit --no-fund
powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0start-windows.ps1"
