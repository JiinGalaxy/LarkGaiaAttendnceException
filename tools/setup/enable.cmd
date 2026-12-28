@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
"%~dp0Updater\runtime\python.exe" -B -E -s "%~dp0Updater\tools\aeoms_local_update.py" enable
set "result=%errorlevel%"
if not "%result%"=="0" echo 请先完整解压到本地文件夹，保留 Extension 和 Updater，再重试。
pause
exit /b %result%
