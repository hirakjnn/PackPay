@echo off
setlocal
cd /d "%~dp0"
set "PACKPAY_MODE=rehearsal"
node server.mjs
set "result=%ERRORLEVEL%"
if not "%result%"=="0" pause
exit /b %result%
