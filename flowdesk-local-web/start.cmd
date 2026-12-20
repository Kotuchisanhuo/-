@echo off
setlocal
cd /d "%~dp0"
rem Anything typed after start.cmd goes to the server, for example: start.cmd -Recovery
powershell.exe -NoProfile -File "%~dp0server.ps1" %*
if errorlevel 1 (
  echo.
  echo FlowDesk could not start. See the message above.
  pause
)
