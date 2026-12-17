@echo off
setlocal EnableExtensions DisableDelayedExpansion
rem Only this launch opts in to WSLg's native Wayland display.
set "PORTA_WSLG_WAYLAND=1"
if defined WSLENV (
  set "WSLENV=PORTA_WSLG_WAYLAND/u:%WSLENV%"
) else (
  set "WSLENV=PORTA_WSLG_WAYLAND/u"
)
call "%~dp0Porta.cmd"
exit /b %errorlevel%
