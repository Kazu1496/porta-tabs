@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "wsl=%SystemRoot%\System32\wsl.exe"
if exist "%SystemRoot%\Sysnative\wsl.exe" set "wsl=%SystemRoot%\Sysnative\wsl.exe"
set "PORTA_ROOT=%~dp0."
if not exist "%PORTA_ROOT%\browser\workspace.py" goto missing
if not exist "%PORTA_ROOT%\tests\partitions\build-linux.sh" goto missing
if defined WSLENV (
  set "WSLENV=PORTA_ROOT/p:%WSLENV%"
) else (
  set "WSLENV=PORTA_ROOT/p"
)
set "probe=test -x ~/porta-chromium/156.0.8078.80/src/out/Porta/chrome"
set "found="
set "distro=Ubuntu-24.04"
call :findBuild
if defined found goto launch
set "distro=Ubuntu"
call :findBuild
if defined found goto launch
echo No existing Porta browser found. No installation or build was started.
echo Registered WSL distributions:
"%wsl%" --list --verbose
echo For a custom distribution, open the extracted folder in WSL and run:
echo bash tests/partitions/build-linux.sh --home
goto failed

:findBuild
set "account="
echo Checking %distro% ...
"%wsl%" -d "%distro%" --cd / --exec /bin/bash -c "%probe%" >nul 2>&1
if "%errorlevel%"=="0" goto available
set "account=-u porta"
"%wsl%" -d "%distro%" -u porta --cd / --exec /bin/bash -c "%probe%" >nul 2>&1
if not "%errorlevel%"=="0" exit /b 0
:available
set "found=1"
exit /b 0

:launch
echo Starting Porta in %distro% %account% ...
"%wsl%" -d "%distro%" %account% --cd / --exec /usr/bin/python3 -B -c "import os; os.chdir(os.environ['PORTA_ROOT']); os.execl('/bin/bash','bash','tests/partitions/build-linux.sh','--home')"
if "%errorlevel%"=="0" exit /b 0
goto failed

:missing
echo Extract the entire ZIP first. Keep Porta.cmd next to browser and tests.
:failed
pause
exit /b 1
