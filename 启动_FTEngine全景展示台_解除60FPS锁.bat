@echo off
chcp 65001 >nul
title FTEngine 全景展示台与 100K 压测 [解除 60Hz VSync 锁 · 真上屏无上限 FPS]
cd /d "%~dp0"

set "PORT=4181"
set "TARGET_URL=http://127.0.0.1:%PORT%/examples/showcase.html?feature=bench-100k-3mode"
set "ISOLATED_PROFILE=%TEMP%\ftengine-uncapped-%RANDOM%%RANDOM%"

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 18+ 并加入 PATH。
  pause
  exit /b 1
)

set "BROWSER_BIN="
if exist "C:\Program Files\Google\Chrome\Application\chrome.exe" set "BROWSER_BIN=C:\Program Files\Google\Chrome\Application\chrome.exe"
if not defined BROWSER_BIN if exist "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" set "BROWSER_BIN=C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
if not defined BROWSER_BIN if exist "C:\Program Files\Microsoft\Edge\Application\msedge.exe" set "BROWSER_BIN=C:\Program Files\Microsoft\Edge\Application\msedge.exe"

if not defined BROWSER_BIN (
  echo [错误] 未找到本机 Chrome 或 Edge，无法附加解除 60Hz VSync 锁参数。
  pause
  exit /b 1
)

powershell -NoProfile -Command "try { $c = New-Object Net.Sockets.TcpClient('127.0.0.1', %PORT%); $c.Close(); exit 0 } catch { exit 1 }"
if %errorlevel% equ 0 (
  echo [信息] 服务已在端口 %PORT% 运行，正以全新隔离进程解除 60Hz VSync 锁直入 100K 实测（绝不干扰日常 Chrome）...
  start "" "%BROWSER_BIN%" --user-data-dir="%ISOLATED_PROFILE%" --disable-frame-rate-limit --disable-gpu-vsync --enable-webgl --ignore-gpu-blocklist --no-first-run --no-default-browser-check "%TARGET_URL%"
  timeout /t 2 /nobreak >nul
  exit /b 0
)

echo ========================================================
echo   FTEngine 全景展示台与 100K 压测 [全新隔离进程 · 解除 60Hz 锁]
echo   浏览器: %BROWSER_BIN%
echo   隔离配置: %ISOLATED_PROFILE% (绝不干扰日常 Chrome)
echo   地址: %TARGET_URL%
echo ========================================================
start "" cmd /c "timeout /t 1 /nobreak >nul & start "" "%BROWSER_BIN%" --user-data-dir="%ISOLATED_PROFILE%" --disable-frame-rate-limit --disable-gpu-vsync --enable-webgl --ignore-gpu-blocklist --no-first-run --no-default-browser-check "%TARGET_URL%""
node examples\dev-server.mjs
if errorlevel 1 (
  echo [错误] 服务异常退出。
  pause
)
