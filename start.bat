@echo off
chcp 65001 >nul
title SuWangTong - Dorm Network Repair Ticket System
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Please install Node.js 16+ first: https://nodejs.org
  pause
  exit /b 1
)

echo ============================================
echo   SuWangTong - Campus Dorm Network
echo   Fault Repair Ticket System (Node + MySQL)
echo ============================================
netstat -ano | findstr ":3306 " | findstr "LISTENING" >nul 2>nul
if errorlevel 1 (
  if exist "C:\wamp64\bin\mysql\mysql8.4.7\bin\mysqld.exe" (
    echo [OK] Starting local MySQL 8.4.7 database...
    start "" /B "C:\wamp64\bin\mysql\mysql8.4.7\bin\mysqld.exe" --defaults-file="C:\wamp64\bin\mysql\mysql8.4.7\my.ini"
    timeout /t 2 /nobreak >nul
  )
)
echo [OK] Starting server (default 8080, auto-skips busy ports)...
echo [OK] Browser opens the actual address automatically.
echo [OK] Default admin account: admin / admin123
echo.

set OPEN_BROWSER=1
node server\server.js

echo.
echo [INFO] Server stopped.
pause