@echo off
setlocal
cd /d "%~dp0" || exit /b 1
chcp 65001 >nul
if not exist ".venv\Scripts\python.exe" (
  echo Run Start-StudyFlow.cmd first.
  if "%~1"=="" pause
  exit /b 1
)
".venv\Scripts\python.exe" -X utf8 scripts\local_demo.py clear %*
set "RESULT=%ERRORLEVEL%"
if "%~1"=="" pause
exit /b %RESULT%
