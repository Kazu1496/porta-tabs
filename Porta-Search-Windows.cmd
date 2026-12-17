@echo off
setlocal
cd /d "%~dp0" || exit /b 1
echo Porta Native - Windows search compatibility v3 (no build)
py -3 -X utf8 -B native\build.py run
set "result=%errorlevel%"
if not "%result%"=="0" pause
exit /b %result%
