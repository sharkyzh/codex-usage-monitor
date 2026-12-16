@echo off
setlocal
where.exe node.exe >nul 2>&1
if errorlevel 1 (
  echo Please install Node.js 22.16 or later and reopen this installer.
  if /i not "%~1"=="--no-pause" pause
  exit /b 1
)
where.exe codex >nul 2>&1
if errorlevel 1 (
  echo Please install Codex CLI and add it to PATH.
  if /i not "%~1"=="--no-pause" pause
  exit /b 1
)
node "%~dp0install.mjs"
set "result=%errorlevel%"
if /i not "%~1"=="--no-pause" pause
exit /b %result%
