@echo off
setlocal
cd /d "%~dp0" || exit /b 1
echo Porta Native - AC07 acceptance tests on the existing Windows build (no rebuild)
if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" -X utf8 -B tests\acceptance\run.py --native
) else (
  py -3 -X utf8 -B tests\acceptance\run.py --native
)
set "result=%errorlevel%"
if not "%result%"=="0" echo Some checks did not finish successfully. See the output above.
pause
exit /b %result%
