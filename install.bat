@echo off
echo ============================================
echo   Exhibitor Scraper — First-time setup
echo ============================================
echo.

:: Check Python
python --version >nul 2>&1
if errorlevel 1 (
    echo ERROR: Python not found.
    echo Please install Python 3.10+ from https://python.org
    pause
    exit /b 1
)

echo [1/3] Installing Python packages...
pip install -r requirements.txt
if errorlevel 1 ( echo pip install failed. & pause & exit /b 1 )

echo.
echo [2/3] Installing Playwright browsers (Chromium)...
playwright install chromium
if errorlevel 1 ( echo Playwright install failed. & pause & exit /b 1 )

echo.
echo [3/3] Done!
echo.
echo  To run the scraper:
echo    1. Fill in events.csv  (Event Name and URL columns)
echo    2. Double-click  run.bat
echo.
pause
