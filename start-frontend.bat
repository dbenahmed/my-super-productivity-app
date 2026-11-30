@echo off
cd /d "%~dp0"
pnpm run startFrontend
if errorlevel 1 pause
