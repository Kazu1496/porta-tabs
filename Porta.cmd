@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0" || exit /b 1
if not exist "native\menu.py" (
  echo Extract the entire Porta ZIP into a new folder first.
  popd
  pause
  exit /b 1
)
if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" -X utf8 -B native\menu.py
) else (
  py -3 -X utf8 -B native\menu.py
)
set "result=%errorlevel%"
popd
if not "%result%"=="0" (
  echo See the messages above and native\README.md
  pause
)
exit /b %result%
