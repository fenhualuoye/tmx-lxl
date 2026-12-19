@echo off
setlocal
cd /d "%~dp0" || exit /b 1
py -3.12 -I -c "import tkinter, struct, sys; sys.exit(struct.calcsize('P') != 8)"
if errorlevel 1 goto :error
py -3.12 -I -m venv .venv
if errorlevel 1 goto :error
".venv\Scripts\python.exe" -I -m pip install --only-binary=:all: -r requirements.txt
if errorlevel 1 goto :error
".venv\Scripts\python.exe" -I -B -X utf8 check.py
if errorlevel 1 goto :error
echo Setup complete. Open Start.cmd to launch.
pause
exit /b 0
:error
echo Failed. Check Python 3.12 x64 with Tk and py launcher, then run Setup.cmd.
pause
exit /b 1
