@echo off
setlocal
cd /d "%~dp0"
node scripts\agent-demo.mjs
set "result=%ERRORLEVEL%"
echo.
pause
exit /b %result%
