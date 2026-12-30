@echo off
title Dorm Tour - local server
cd /d "%~dp0"
cls
echo.
echo   ============================================
echo     Yun You Su She  /  Dorm Tour
echo   ============================================
echo.
echo   Starting local preview server ...
echo.

where python >nul 2>nul
if %errorlevel%==0 (
  start "dorm-tour-server" /min python -m http.server 8899 --bind 127.0.0.1
  goto openit
)
where py >nul 2>nul
if %errorlevel%==0 (
  start "dorm-tour-server" /min py -m http.server 8899 --bind 127.0.0.1
  goto openit
)
where node >nul 2>nul
if %errorlevel%==0 (
  start "dorm-tour-server" /min node server.js
  goto openit
)

echo   Python 3 or Node.js not found.
echo   Please install Python 3 from https://www.python.org/downloads/
echo   (remember to tick "Add Python to PATH"), then run this file again.
echo.
pause
exit /b

:openit
timeout /t 2 >nul
start "" "http://127.0.0.1:8899/index.html"
cls
echo.
echo   ============================================
echo     Running:  http://127.0.0.1:8899/index.html
echo   ============================================
echo.
echo   The page should open in your browser now.
echo   If not, copy the address above into Chrome / Edge.
echo.
echo   Keep this window open while using the app.
echo   Close it when you are done (the server stops).
echo.
pause
