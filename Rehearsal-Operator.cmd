@echo off
cd /d "%~dp0"
node scripts\access.mjs --rehearsal
if errorlevel 1 pause
