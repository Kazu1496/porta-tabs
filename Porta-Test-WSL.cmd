@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0" || goto failed
if not exist "browser\frame_test.py" goto failed
set "wslExe=%SystemRoot%\System32\wsl.exe"
if exist "%SystemRoot%\Sysnative\wsl.exe" set "wslExe=%SystemRoot%\Sysnative\wsl.exe"
set "binary=/home/porta/porta-chromium/156.0.8078.80/src/out/Porta/chrome"
echo Checking the existing Porta frame and sessions in a temporary profile. No build or install.
"%wslExe%" -d Ubuntu-24.04 -u porta --exec /usr/bin/xvfb-run -a /usr/bin/env PORTA_LIVE_TABS=1 /usr/bin/python3 -Bu browser/frame_test.py "%binary%" || goto failed
popd
pause
exit /b 0
:failed
echo Check the [Porta frame] lines above and tests\partitions\WSL.md
pause
exit /b 1
