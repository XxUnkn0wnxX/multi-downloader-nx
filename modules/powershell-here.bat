@echo off
setlocal DisableDelayedExpansion
set "ANIDL_START_FOLDER=%~dp0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoExit -Command "Set-Location -LiteralPath $env:ANIDL_START_FOLDER"
