@echo off
chcp 65001 >nul
echo ============================================================
echo   Gallery Frame — Windows 相片批次打包工具 (for iPad Air 3)
echo ============================================================
echo.

if "%~1"=="" (
  echo [使用方式]
  echo   直接把「照片資料夾」或「Google 相簿下載的 .zip」拖曳到這個檔案圖示上即可！
  echo.
  echo   或手動輸入路徑：
  set /p SOURCE_PATH=請貼上照片資料夾或 ZIP 路徑後按 Enter：
) else (
  set SOURCE_PATH=%~1
)

if "%SOURCE_PATH%"=="" (
  echo 未輸入路徑，已取消。
  pause
  exit /b 1
)

python "%~dp0pack_photos.py" "%SOURCE_PATH%"
echo.
pause
