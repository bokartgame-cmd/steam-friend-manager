@echo off
cd /d "%~dp0data"
title Steam Friend Adder
if exist "%~dp0data\node\node.exe" set "PATH=%~dp0data\node;%PATH%"
where node >nul 2>nul
if errorlevel 1 (
    echo Node.js not found. Run setup.bat first.
    pause
    exit /b 1
)
chcp 65001 >nul
node add_friends.js
echo.
pause
