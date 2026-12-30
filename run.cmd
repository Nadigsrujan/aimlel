@echo off
rem One command for Neural Cartographer: sets up what is missing, then starts the app.
rem   run.cmd             set up if needed, start, open the browser
rem   run.cmd --test      also run the backend and frontend tests first
rem   run.cmd --no-open   start without opening the browser
rem   run.cmd --help      all options
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  call :make_env
  if errorlevel 1 goto :failed
)
".venv\Scripts\python.exe" "scripts\run_all.py" %*
if errorlevel 1 goto :failed
exit /b 0
:failed
echo [run] Something went wrong; the message above says what.
pause
exit /b 1

:make_env
echo [run] Creating the Python 3.12 environment in .venv
where uv >nul 2>nul
if not errorlevel 1 (
  set "UV_PYTHON_INSTALL_DIR=%~dp0.runtime\python"
  uv python install 3.12 || exit /b 1
  uv venv --python 3.12 .venv || exit /b 1
  exit /b 0
)
py -3.12 -c "" >nul 2>nul
if not errorlevel 1 (
  py -3.12 -m venv .venv || exit /b 1
  exit /b 0
)
python -c "import sys; sys.exit(sys.version_info[:2] != (3, 12))" >nul 2>nul
if not errorlevel 1 (
  python -m venv .venv || exit /b 1
  exit /b 0
)
echo Python 3.12 was not found. Install it from https://www.python.org/downloads/release/python-31210/
echo and tick "Add python.exe to PATH", or install uv from https://docs.astral.sh/uv/. Then run this again.
exit /b 1
