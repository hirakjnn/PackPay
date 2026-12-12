@echo off
cd /d "%~dp0"
node scripts\access.mjs
if errorlevel 1 pause
