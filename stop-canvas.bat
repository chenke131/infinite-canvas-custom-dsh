@echo off
chcp 65001 >nul
title Stop Infinite Canvas
echo.
echo   Stopping canvas (3000) + gateway (8190) ...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$p = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and (($_.CommandLine -like '*launcher*start.mjs*') -or ($_.CommandLine -like '*comfyui-gateway*server.js*')) }; if($p){ $p | ForEach-Object { Write-Host ('    kill PID ' + $_.ProcessId); Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } } else { Write-Host '    nothing running' }"
echo.
echo   Done. ComfyUI on port 8188 is NOT touched.
echo.
timeout /t 3 >nul
