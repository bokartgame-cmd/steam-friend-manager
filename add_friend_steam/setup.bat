@echo off
setlocal
set "ROOT=%~dp0"
set "DATA=%~dp0data"
cd /d "%DATA%"
title Steam Friend Adder - setup

set "NODE_VER=v22.11.0"
set "NODE_DIR=%DATA%\node"

echo.
echo  ============================================
echo    Steam Friend Adder - setup
echo  ============================================
echo.

where node >nul 2>nul
if %errorlevel%==0 goto have_node
if exist "%NODE_DIR%\node.exe" goto have_node

echo  [1/3] Downloading Node.js %NODE_VER% - about 30 MB...
powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; $ProgressPreference='SilentlyContinue'; Invoke-WebRequest 'https://nodejs.org/dist/%NODE_VER%/node-%NODE_VER%-win-x64.zip' -OutFile 'node.zip'"
if not exist node.zip goto fail_download

echo        Unpacking...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -Path 'node.zip' -DestinationPath '.' -Force"
del node.zip
if not exist "node-%NODE_VER%-win-x64" goto fail_download
ren "node-%NODE_VER%-win-x64" node
goto deps

:have_node
echo  [1/3] Node.js is already available.

:deps
if exist "%NODE_DIR%\node.exe" set "PATH=%NODE_DIR%;%PATH%"
echo  [2/3] Installing dependencies...
call npm install --no-audit --no-fund
if errorlevel 1 goto fail_npm

if not exist "%ROOT%friends.txt" type nul > "%ROOT%friends.txt"
echo  [3/3] Done.

cls
chcp 65001 >nul
node help.js
echo.
pause
exit /b 0

:fail_download
echo.
echo  [ERROR] Could not download Node.js. Check your internet and run again,
echo  or install Node.js manually from https://nodejs.org and run this file again.
if exist node.zip del node.zip
pause
exit /b 1

:fail_npm
echo.
echo  [ERROR] Could not install dependencies. Check your internet and run again.
pause
exit /b 1
