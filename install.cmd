@echo off
setlocal
node "%~dp0install.mjs"
set "result=%errorlevel%"
if /i not "%~1"=="--no-pause" pause
exit /b %result%
