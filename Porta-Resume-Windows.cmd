@echo off
setlocal
cd /d "%~dp0" || exit /b 1
echo Porta Native - Resume Windows x64 build (up to 2 jobs)
if not exist "native\node_tools.py" (
  echo Extract the entire Porta Native ZIP to a new folder before resuming.
  pause
  exit /b 1
)
py -3 -X utf8 -B native\build.py build --resume --jobs 2
set "result=%errorlevel%"
if not "%result%"=="0" echo See native\README.md
pause
exit /b %result%
