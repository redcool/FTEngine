@echo off
chcp 65001 >nul
title FTEngine 大世界架构 Phase A~D 实机演示 (127.0.0.1:4181)
cd /d "%~dp0"

set "PORT=4181"
set "URL_A=http://127.0.0.1:%PORT%/examples/scene-spatial-hff-demo.html"
set "URL_B=http://127.0.0.1:%PORT%/examples/ft-pbr-ktx2-demo.html"
set "URL_C=http://127.0.0.1:%PORT%/examples/world-scale-phase-c-demo.html"
set "URL_D=http://127.0.0.1:%PORT%/examples/world-scale-phase-d-demo.html"

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 18+ 并加入 PATH。
  pause
  exit /b 1
)

powershell -NoProfile -Command "try { $c = New-Object Net.Sockets.TcpClient('127.0.0.1', %PORT%); $c.Close(); exit 0 } catch { exit 1 }"
if %errorlevel% equ 0 (
  echo [信息] 本地服务已在端口 %PORT% 运行，正在打开大世界 Phase A~D 四个实机页面...
  start "" "%URL_A%"
  start "" "%URL_B%"
  start "" "%URL_C%"
  start "" "%URL_D%"
  timeout /t 2 /nobreak >nul
  exit /b 0
)

echo ========================================================
echo   正在启动 FTEngine 服务并打开：大世界架构 Phase A~D 四大实机页面
echo   Phase A: %URL_A%
echo   Phase B: %URL_B%
echo   Phase C: %URL_C%
echo   Phase D: %URL_D%
echo ========================================================
start "" cmd /c "timeout /t 1 /nobreak >nul & start "" "%URL_A%" & start "" "%URL_B%" & start "" "%URL_C%" & start "" "%URL_D%""
node examples\dev-server.mjs
if errorlevel 1 (
  echo [错误] 服务异常退出。
  pause
)
