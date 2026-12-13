@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "wslExe=%SystemRoot%\System32\wsl.exe"
if exist "%SystemRoot%\Sysnative\wsl.exe" set "wslExe=%SystemRoot%\Sysnative\wsl.exe"
pushd "%~dp0" || goto missing
if not exist "browser\workspace.py" goto missing
if not exist "tests\partitions\build-linux.sh" goto missing
set "binary=porta-chromium/156.0.8078.80/src/out/Porta/chrome"

rem Probe the known WSL build first, without a shell or a Windows path argument.
echo Checking Ubuntu-24.04 / porta ...
"%wslExe%" -d Ubuntu-24.04 -u porta --exec /usr/bin/stat -c %%n /home/porta/%binary%
if not "%errorlevel%"=="0" goto other
echo Starting Porta in Ubuntu-24.04 / porta ...
"%wslExe%" -d Ubuntu-24.04 -u porta --exec /bin/bash tests/partitions/build-linux.sh --home
goto result

:other
set "target="
call :probe Ubuntu-24.04
if defined target goto start
call :probe Ubuntu
if defined target goto start
call :probe Ubuntu -u porta
if defined target goto start
echo Could not confirm a Porta build. See the WSL messages above.
echo No installation or build was started.
"%wslExe%" --list --verbose
goto failed

:probe
echo Checking %* ...
"%wslExe%" -d %* --exec /bin/bash -c "test -x ~/%binary%"
if "%errorlevel%"=="0" set "target=%*"
exit /b 0

:start
echo Starting Porta in %target% ...
"%wslExe%" -d %target% --exec /bin/bash tests/partitions/build-linux.sh --home

:result
set "result=%errorlevel%"
if "%result%"=="0" (
  popd
  exit /b 0
)
echo Porta stopped during launch. Exit code %result%.
echo Check the error above. The build was not replaced.
goto failed

:missing
echo Extract the entire ZIP first. Keep this launcher next to browser and tests.
:failed
pause
exit /b 1
