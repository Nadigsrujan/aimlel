@echo off
rem One command for Neural Cartographer: sets up what is missing, then starts the app.
rem   run.cmd             set up if needed, start, open the browser
rem   run.cmd --test      also run the backend and frontend tests first
rem   run.cmd --no-open   start without opening the browser
rem   run.cmd --help      all options
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  where uv >nul 2>nul
  if errorlevel 1 (
    echo Python environment missing and uv is not installed.
    echo Install uv from https://docs.astral.sh/uv/ or see docs\RUN_SERVER.md.
    pause
    exit /b 1
  )
  echo [run] Creating the Python 3.12 environment in .venv
  set "UV_PYTHON_INSTALL_DIR=%~dp0.runtime\python"
  uv python install 3.12 || goto :failed
  uv venv --python 3.12 .venv || goto :failed
)
".venv\Scripts\python.exe" "scripts\run_all.py" %*
if errorlevel 1 goto :failed
exit /b 0
:failed
echo [run] Something went wrong; the message above says what.
pause
exit /b 1
