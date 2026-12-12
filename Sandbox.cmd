@echo off
setlocal
cd /d "%~dp0"
node scripts\sandbox.mjs
set "result=%ERRORLEVEL%"
if not "%result%"=="0" pause
exit /b %result%
