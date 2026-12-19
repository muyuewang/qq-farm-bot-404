@echo off
setlocal EnableExtensions

set "BOT_PORT=3007"

echo ============================================
echo   QQ Farm - Stop
echo ============================================
echo.

set "FOUND=0"
for /f "tokens=5" %%P in ('netstat -ano ^| findstr ":%BOT_PORT%" ^| findstr "LISTENING"') do (
    echo [INFO] Stopping PID %%P on port %BOT_PORT%...
    taskkill /PID %%P /F >nul 2>nul
    if errorlevel 1 (
        echo [WARN] Failed to kill PID %%P
    ) else (
        echo [OK]   PID %%P stopped
        set "FOUND=1"
    )
)

if "%FOUND%"=="0" (
    echo [INFO] No service running on port %BOT_PORT%
)

echo.
echo [DONE]
timeout /t 3 >nul
exit /b 0
