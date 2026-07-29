@echo off
REM ============================================================
REM  O-AI - Build the Windows installer
REM  Double-click this file on a WINDOWS PC.
REM  Produces: dist\O-AI-Setup-1.0.0.exe
REM ============================================================
title O-AI - Windows Installer Build
color 0B

echo.
echo  ============================================
echo    O-AI  -  Building Windows Installer
echo  ============================================
echo.

cd /d "%~dp0"

REM --- Check Node.js is present -------------------------------
where node >nul 2>nul
if errorlevel 1 (
  color 0C
  echo  [X] Node.js is not installed.
  echo.
  echo      Install it from https://nodejs.org  ^(LTS version^)
  echo      then run this file again.
  echo.
  pause
  exit /b 1
)

for /f "tokens=*" %%v in ('node -v') do set NODEVER=%%v
echo  [OK] Node.js %NODEVER% found
echo.

REM --- Install dependencies if missing -------------------------
if not exist "node_modules\" (
  echo  [..] Installing dependencies. This takes a few minutes the first time.
  echo.
  call npm install
  if errorlevel 1 (
    color 0C
    echo.
    echo  [X] npm install failed. Scroll up to see the error.
    pause
    exit /b 1
  )
  echo.
  echo  [OK] Dependencies installed
  echo.
) else (
  echo  [OK] Dependencies already present
  echo.
)

REM --- Build the installer -------------------------------------
echo  [..] Building the installer. This takes 3-10 minutes.
echo       Electron gets downloaded on the first run, so be patient.
echo.

call npm run dist:win
if errorlevel 1 (
  color 0C
  echo.
  echo  [X] Build failed. Scroll up for the reason.
  echo.
  pause
  exit /b 1
)

color 0A
echo.
echo  ============================================
echo    DONE
echo  ============================================
echo.
echo   Your installer is here:
echo     %CD%\dist\O-AI-Setup-1.0.0.exe
echo.
echo   Share that ONE file - it installs O-AI on any Windows PC.
echo.

REM --- Open the dist folder so the file is right there ---------
if exist "dist\" start "" "dist"

pause
