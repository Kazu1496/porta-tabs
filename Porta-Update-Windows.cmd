@echo off
setlocal
cd /d "%~dp0" || exit /b 1
echo Porta - Update the existing Windows build, test AC07 and open on success
set "launcher=py -3"
if exist ".venv\Scripts\python.exe" set "launcher=.venv\Scripts\python.exe"
%launcher% -X utf8 -B tests\acceptance\run.py --native --update --open-on-success
set "result=%errorlevel%"
if "%result%"=="0" exit /b 0
echo See the messages above and native\README.md
pause
exit /b %result%
