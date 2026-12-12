@echo off
setlocal
cd /d "%~dp0"
node scripts\agent.mjs
set "result=%ERRORLEVEL%"
if not "%result%"=="0" pause
exit /b %result%
