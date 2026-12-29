@echo off
setlocal
cd /d "%~dp0"
"tmx\.venv\Scripts\python.exe" -I -B -X utf8 "app\control.py" check
if errorlevel 1 echo Check the state folder and README.md.
pause
