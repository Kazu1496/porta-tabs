@echo off
setlocal
if defined PORTA_WSL_DISTRO (
  wsl.exe --distribution "%PORTA_WSL_DISTRO%" --cd "%~dp0." --exec /bin/bash tests/partitions/build-linux.sh --menu
) else (
  wsl.exe --cd "%~dp0." --exec /bin/bash tests/partitions/build-linux.sh --menu
)
set "result=%ERRORLEVEL%"
if not "%result%"=="0" echo Check the message above. See tests\partitions\WSL.md
pause
exit /b %result%
