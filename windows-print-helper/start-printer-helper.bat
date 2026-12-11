@echo off
title Gian's Foodhouse - Local Print Helper
echo Starting Gian's Foodhouse Windows Local Print Helper on http://127.0.0.1:9123 ...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0gians-print-helper.ps1"
pause
