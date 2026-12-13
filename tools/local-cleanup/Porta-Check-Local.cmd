@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0"
echo Porta local dependency check - READ ONLY
echo No installation, deletion, build or PowerShell policy changes.
echo.
set "PORTA_AUDIT_REPO="
echo Paste the Windows Porta repository folder WITHOUT surrounding quotes.
echo It must contain Porta-Build.cmd, compose.yaml and package.json.
set /p "PORTA_AUDIT_REPO=Repository folder: "
set "PORTA_AUDIT_REPO=%PORTA_AUDIT_REPO:"=%"
echo.
for %%T in (node npm python py git docker) do (
  where %%T >nul 2>nul
  if errorlevel 1 (echo Windows tool %%T: not found on PATH) else (echo Windows tool %%T: present)
)
echo.
echo Docker Desktop Linux engine: querying local named pipe only.
where docker >nul 2>nul
if errorlevel 1 goto afterDocker
set "DOCKER_CONTEXT="
set "DOCKER_HOST="
set "DOCKER_TLS_VERIFY="
set "DOCKER_CERT_PATH="
docker --host npipe:////./pipe/dockerDesktopLinuxEngine volume ls --filter label=com.docker.compose.volume=chromium --format "Chromium volume present (name hidden)" 2>nul
if errorlevel 1 echo Docker volume query unavailable; continuing.
echo If no volume row appeared and no error appeared, no matching Compose Chromium volume was found.
:afterDocker
echo.
where wsl >nul 2>nul
if errorlevel 1 goto noWsl
if not defined PORTA_AUDIT_REPO goto noRepo
wsl.exe --distribution Ubuntu-24.04 --cd "%~dp0." --exec python3 -B Porta-local-check.py --windows-repo "%PORTA_AUDIT_REPO%"
if errorlevel 1 echo WSL check unavailable. Existing Ubuntu-24.04 and Python 3 are required; nothing was installed.
goto done
:noWsl
echo WSL command unavailable. Windows checks completed; WSL checks skipped.
goto done
:noRepo
echo No repository selected. WSL repository check skipped.
:done
echo.
echo Check complete. No files were changed by this diagnostic.
echo See Porta-local-audit.md for limits and the separate opt-in retirement tool.
pause
