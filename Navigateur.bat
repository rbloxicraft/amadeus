@echo off
cd /d "%~dp0backend" || exit /b 1
if not exist "venv\Scripts\pythonw.exe" (
  echo Lance d'abord scripts\install.bat.
  pause
  exit /b 1
)
start "" "venv\Scripts\pythonw.exe" -m app.launcher browser
