@echo off
chcp 65001 >nul
if /i "%~1"=="--console" goto console
rem 默认后台启动：无窗口；要看实时日志用 --console 或看 launcher.log
start "" wscript.exe "%~dp0launcher\start-hidden.vbs"
exit /b

:console
title Infinite Canvas Launcher
cd /d D:\InfiniteCanvas
call "D:\InfiniteCanvas\start-local.bat"
