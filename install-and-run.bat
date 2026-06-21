@echo off
cd /d "%~dp0"
title O-AI

node --version >nul 2>&1
if errorlevel 1 (
  echo Node.js not found. Install from nodejs.org then restart PC.
  pause & exit /b 1
)

echo.
echo  O-AI is starting...
echo.
node launch.js
pause
