@echo off
setlocal
cd /d "%~dp0" || exit /b 1
set "PYTHONUTF8=1"
if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" -B native\win_tools.py
) else (
  py -3 -B native\win_tools.py
)
set "result=%errorlevel%"
pause
exit /b %result%
