@echo off
setlocal
cd /d "%~dp0" || exit /b 1
set "PYTHONUTF8=1"
echo Porta Native - Windows x64
echo 1. Check system
echo 2. Build and test
echo 3. Test existing build
echo 4. Open Porta
echo 5. Test real 1Password passkeys in a separate profile
echo 6. Package and retest
echo 7. Exit
choice /c 1234567 /n /m "Select [1-7]: "
if errorlevel 7 exit /b 0
if errorlevel 6 (set "action=package") else if errorlevel 5 (set "action=passkey") else if errorlevel 4 (set "action=run") else if errorlevel 3 (set "action=test") else if errorlevel 2 (set "action=build") else if errorlevel 1 (set "action=doctor") else exit /b 1
if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" -B native\build.py %action%
) else (
  py -3 -B native\build.py %action%
)
set "result=%errorlevel%"
if not "%result%"=="0" echo See native\README.md
if /i not "%action%-%result%"=="run-0" pause
exit /b %result%
