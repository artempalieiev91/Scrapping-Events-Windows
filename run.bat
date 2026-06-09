@echo off
echo ============================================
echo   Exhibitor Scraper
echo ============================================
echo.
echo Input:   events.csv
echo Output:  output\  folder
echo.

python scraper.py %*

echo.
if errorlevel 1 (
    echo Something went wrong. See error above.
) else (
    echo Done! Open the  output\  folder to find your CSV files.
    explorer output
)
pause
