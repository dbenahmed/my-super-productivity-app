@echo off
cd /d "%~dp0"
pnpm start
if errorlevel 1 pause
