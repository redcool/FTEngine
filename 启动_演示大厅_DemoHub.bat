@echo off
chcp 65001 >nul
title FTEngine 本地演示服务与大厅 (127.0.0.1:4181)
cd /d "%~dp0"

set "PORT=4181"
set "TARGET_URL=http://127.0.0.1:%PORT%/examples/index.html"

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 18+ 并加入 PATH。
  pause
  exit /b 1
)

powershell -NoProfile -Command "try { $c = New-Object Net.Sockets.TcpClient('127.0.0.1', %PORT%); $c.Close(); exit 0 } catch { exit 1 }"
if %errorlevel% equ 0 (
  echo [信息] FTEngine 本地服务已在端口 %PORT% 运行，直接打开演示大厅...
  start "" "%TARGET_URL%"
  timeout /t 2 /nobreak >nul
  exit /b 0
)

echo ========================================================
echo   FTEngine 演示大厅正在启动 (端口 %PORT%)
echo   地址: %TARGET_URL%
echo   提示: 保持本窗口开启以浏览 Demo，按 Ctrl+C 或关闭窗口停止服务
echo ========================================================
start "" cmd /c "timeout /t 1 /nobreak >nul & start "" "%TARGET_URL%""
node examples\dev-server.mjs
if errorlevel 1 (
  echo [错误] 服务异常退出。
  pause
)
