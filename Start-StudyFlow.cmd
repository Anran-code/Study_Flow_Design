@echo off
setlocal
cd /d "%~dp0" || exit /b 1
chcp 65001 >nul
set "PY=.venv\Scripts\python.exe"
if not exist "%PY%" python -m venv .venv
if not exist "%PY%" goto fail
"%PY%" -c "import fastapi,uvicorn,psycopg,ortools,psutil" >nul 2>&1
if errorlevel 1 (
  "%PY%" -m pip install -r backend\requirements-planning.lock.txt psutil==7.2.2
  if errorlevel 1 goto fail
)
"%PY%" -X utf8 scripts\local_demo.py start %*
if errorlevel 1 goto fail
exit /b 0
:fail
echo Start failed. See docs/Windows-demo.md
if "%~1"=="" pause
exit /b 1
