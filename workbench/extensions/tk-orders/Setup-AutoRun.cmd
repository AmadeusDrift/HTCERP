@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion

echo ==================================================
echo   TK 订单采集 - 一键配置每日定时自动唤醒浏览器
echo ==================================================
echo.
choice /C EC /N /M "请选择装了 TK 采集插件的浏览器：[E] Edge   [C] Chrome : "
if errorlevel 255 exit /b 1
if errorlevel 2 (
  set "TK_EXE=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
  if not exist "!TK_EXE!" set "TK_EXE=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
  if not exist "!TK_EXE!" set "TK_EXE=%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"
) else (
  set "TK_EXE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
  if not exist "!TK_EXE!" set "TK_EXE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
)

if not exist "!TK_EXE!" (
  echo 未自动找到浏览器可执行文件，请手动输入完整路径（如 C:\Program Files\Google\Chrome\Application\chrome.exe）：
  set /p "TK_EXE=浏览器路径: "
)

echo.
set "TK_TIME=09:00"
set /p "TK_TIME=请输入每天自动启动时间（24小时制，默认 09:00，需与插件里的采集时间一致）: "
if "!TK_TIME!"=="" set "TK_TIME=09:00"

set "TK_PROFILE=Default"
set /p "TK_PROFILE=请输入浏览器配置文件目录名（直接回车默认 Default）: "
if "!TK_PROFILE!"=="" set "TK_PROFILE=Default"

echo.
echo 正在注册 Windows 计划任务（每天 !TK_TIME! 自动唤醒浏览器）...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\Schedule-Collector.ps1" -At "!TK_TIME!" -BrowserExe "!TK_EXE!" -Profile "!TK_PROFILE!"
if errorlevel 1 (
  echo.
  echo 注册失败，请确认时间格式为 HH:mm 且浏览器路径有效。
  pause
  exit /b 1
)
echo.
echo 完成！以后每天 !TK_TIME! 系统会自动唤醒浏览器，插件到点自动完成采集并回传 ERP。
pause
