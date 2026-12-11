@echo off
title Gian's Foodhouse - Install Background Print Helper
set "STARTUP_DIR=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "TARGET_PS1=%~dp0gians-print-helper.ps1"
set "SHORTCUT_VBS=%STARTUP_DIR%\GiansPrintHelper.vbs"

echo Stopping any existing Print Helper process...
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*gians-print-helper.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"

echo Creating background auto-start launcher in Windows Startup folder...
(
  echo Set WshShell = CreateObject("WScript.Shell"^)
  echo WshShell.Run "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File """ ^& "%TARGET_PS1%" ^& """", 0, False
) > "%SHORTCUT_VBS%"

echo Starting Gian's Print Helper in the background and verifying connection...
wscript.exe "%SHORTCUT_VBS%"

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "for ($i=0; $i -lt 20; $i++) { try { $r = Invoke-RestMethod -Uri 'http://127.0.0.1:9123/health' -TimeoutSec 2; if ($r.ok) { Write-Host 'SUCCESS: Print Helper is running silently in the background on http://127.0.0.1:9123' -ForegroundColor Green; exit 0 } } catch {}; Start-Sleep -Milliseconds 500 }; Write-Host 'WARNING: Helper did not respond yet. Check windows-print-helper\helper.log' -ForegroundColor Red; exit 1"
pause
