@echo off
setlocal
cd /d "%~dp0" || exit /b 1
if not exist ".venv\Scripts\python.exe" goto :error
".venv\Scripts\python.exe" -I -B -X utf8 check.py
if errorlevel 1 goto :error
echo Local self-check passed.
pause
exit /b 0
:error
echo Failed. Check Python 3.12 x64 with Tk and py launcher, then run Setup.cmd.
pause
exit /b 1
