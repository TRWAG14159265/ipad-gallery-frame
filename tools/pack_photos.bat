@echo off
chcp 65001 >nul
python -X utf8 "%~dp0pack_photos.py" %*
echo.
pause
