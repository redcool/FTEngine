@echo off
chcp 65001 >nul
title FTEngine FTEditor 编辑器与剧情引擎 Demo (127.0.0.1:4181)
cd /d "%~dp0"

set "PORT=4181"
set "URL_ED=http://127.0.0.1:%PORT%/examples/ft-editor-demo.html"
set "URL_ST=http://127.0.0.1:%PORT%/examples/ft-story-editor-demo.html"

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 18+ 并加入 PATH。
  pause
  exit /b 1
)

powershell -NoProfile -Command "try { $c = New-Object Net.Sockets.TcpClient('127.0.0.1', %PORT%); $c.Close(); exit 0 } catch { exit 1 }"
if %errorlevel% equ 0 (
  echo [信息] 本地服务已在端口 %PORT% 运行，正在打开 FTEditor 与剧情编辑器 Demo...
  start "" "%URL_ED%"
  start "" "%URL_ST%"
  timeout /t 2 /nobreak >nul
  exit /b 0
)

echo ========================================================
echo   正在启动 FTEngine 服务并打开：FTEditor 编辑器 + Story 剧情编辑器
echo   Editor: %URL_ED%
echo   Story : %URL_ST%
echo ========================================================
start "" cmd /c "timeout /t 1 /nobreak >nul & start "" "%URL_ED%" & start "" "%URL_ST%""
node examples\dev-server.mjs
if errorlevel 1 (
  echo [错误] 服务异常退出。
  pause
)
