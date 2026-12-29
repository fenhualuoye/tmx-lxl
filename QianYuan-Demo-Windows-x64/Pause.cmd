@echo off
setlocal
cd /d "%~dp0"
"tmx\.venv\Scripts\python.exe" -I -B -X utf8 "app\pause_local.py"
pause
