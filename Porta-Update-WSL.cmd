@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0" || goto failed
if not exist "tests\partitions\porta-shell.patch" goto failed
if not exist "browser\frame_test.py" goto failed
set "wslExe=%SystemRoot%\System32\wsl.exe"
if exist "%SystemRoot%\Sysnative\wsl.exe" set "wslExe=%SystemRoot%\Sysnative\wsl.exe"
set "work=/home/porta/porta-chromium/156.0.8078.80"
echo Checking existing Ubuntu-24.04 / porta build...
"%wslExe%" -d Ubuntu-24.04 -u porta --exec /usr/bin/test -x "%work%/src/out/Porta/chrome" || goto missing
"%wslExe%" -d Ubuntu-24.04 -u porta --exec /usr/bin/test -f "%work%/.synced" || goto missing
echo Updating the existing Chromium build and running Porta tests...
"%wslExe%" -d Ubuntu-24.04 -u porta --exec /bin/bash tests/partitions/build-linux.sh || goto failed
echo Tests passed. Starting Porta...
"%wslExe%" -d Ubuntu-24.04 -u porta --exec /bin/bash tests/partitions/build-linux.sh --home || goto failed
popd
exit /b 0
:missing
echo Existing synced build not found. No build started.
:failed
echo Check the error above and tests\partitions\WSL.md
pause
exit /b 1
