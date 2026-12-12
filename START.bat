@echo off
cd /d "%~dp0"
title Profile Routing Board - local server

where python >nul 2>nul
if errorlevel 1 goto NOPY
python server.py
goto END

:NOPY
where py >nul 2>nul
if errorlevel 1 goto NOPY2
py server.py
goto END

:NOPY2
echo Python was not found on PATH. Install Python 3 or run index.html directly.
pause

:END
