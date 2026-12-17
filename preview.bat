@echo off
cd /d "%~dp0"
set "NO_PROXY=localhost,127.0.0.1"

set "PY_EXE="
if exist "C:\Users\user\AppData\Local\Python\pythoncore-3.14-64\python.exe" (
    set "PY_EXE=C:\Users\user\AppData\Local\Python\pythoncore-3.14-64\python.exe"
) else if exist "C:\Users\user\AppData\Local\Python\bin\python.exe" (
    set "PY_EXE=C:\Users\user\AppData\Local\Python\bin\python.exe"
) else (
    set "PY_EXE=python"
)

echo Starting Drone PID Sim Previewer with: %PY_EXE%
"%PY_EXE%" preview.py %*
pause
