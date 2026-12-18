@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0..\.." || exit /b 1
if not exist "browser\workspace.py" goto missing
if not exist "tests\partitions\build-linux.sh" goto missing
set "wslExe=%SystemRoot%\System32\wsl.exe"
if exist "%SystemRoot%\Sysnative\wsl.exe" set "wslExe=%SystemRoot%\Sysnative\wsl.exe"
set "work=porta-chromium/156.0.8078.80"
set "binary=%work%/src/out/Porta/chrome"
echo Porta - Linux on WSL
echo 1. Open existing build
echo 2. Update, test and open (Ubuntu-24.04 / porta)
echo 3. Retest and open (Ubuntu-24.04 / porta)
echo 4. Test frame only (Ubuntu-24.04 / porta)
echo 5. Open using Wayland
echo 6. Linux build menu
echo 7. Exit
choice /c 1234567 /n /m "Select [1-7]: "
if errorlevel 8 goto failed
if errorlevel 7 goto done
if errorlevel 6 goto menu
if errorlevel 5 goto wayland
if errorlevel 4 goto frame
if errorlevel 3 goto retest
if errorlevel 2 goto update
if errorlevel 1 goto home
goto done

:menu
if defined PORTA_WSL_DISTRO (
  "%wslExe%" --distribution "%PORTA_WSL_DISTRO%" --exec /bin/bash tests/partitions/build-linux.sh --menu
) else (
  "%wslExe%" --exec /bin/bash tests/partitions/build-linux.sh --menu
)
if errorlevel 1 goto failed
pause
goto done

:frame
if not exist "browser\frame_test.py" goto missing
"%wslExe%" -d Ubuntu-24.04 -u porta --exec /usr/bin/xvfb-run -a /usr/bin/env PORTA_LIVE_TABS=1 /usr/bin/python3 -Bu browser/frame_test.py "/home/porta/%binary%" || goto failed
pause
goto done

:retest
if not exist "tests\partitions\tab_key.py" goto missing
set "testOnly=--test-only"
goto verify

:update
if not exist "tests\partitions\porta-shell.patch" goto missing
set "testOnly="

:verify
if not exist "browser\frame_test.py" goto missing
"%wslExe%" -d Ubuntu-24.04 -u porta --exec /usr/bin/test -x "/home/porta/%binary%" || goto unbuilt
"%wslExe%" -d Ubuntu-24.04 -u porta --exec /usr/bin/test -f "/home/porta/%work%/.synced" || goto unbuilt
"%wslExe%" -d Ubuntu-24.04 -u porta --exec /bin/bash tests/partitions/build-linux.sh %testOnly% || goto failed
goto launch

:wayland
set "PORTA_WSLG_WAYLAND=1"
if defined WSLENV (
  set "WSLENV=PORTA_WSLG_WAYLAND/u:%WSLENV%"
) else (
  set "WSLENV=PORTA_WSLG_WAYLAND/u"
)

:home
echo Checking Ubuntu-24.04 / porta ...
"%wslExe%" -d Ubuntu-24.04 -u porta --exec /usr/bin/stat -c %%n /home/porta/%binary%
if not "%errorlevel%"=="0" goto other

:launch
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
"%wslExe%" --list --verbose
goto unbuilt

:probe
echo Checking %* ...
"%wslExe%" -d %* --exec /bin/bash -c "test -x ~/%binary%"
if "%errorlevel%"=="0" set "target=%*"
exit /b 0

:start
"%wslExe%" -d %target% --exec /bin/bash tests/partitions/build-linux.sh --home
:result
if not "%errorlevel%"=="0" goto failed
:done
popd
exit /b 0

:unbuilt
echo Existing WSL build not found. No build started.
goto failed
:missing
echo Extract the entire Porta ZIP into a new folder first.
:failed
echo See the messages above and tests\partitions\WSL.md
popd
pause
exit /b 1
