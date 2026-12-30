@echo off
chcp 65001 >nul
title FTEngine 大世界架构 Phase A~D 实机演示 127.0.0.1:4181
cd /d "%~dp0..\.."

set "PORT=4181"
set "URL_A=http://127.0.0.1:%PORT%/examples/scene-spatial-hff-demo.html"
set "URL_B=http://127.0.0.1:%PORT%/examples/ft-pbr-ktx2-demo.html"
set "URL_C=http://127.0.0.1:%PORT%/examples/world-scale-phase-c-demo.html"
set "URL_D=http://127.0.0.1:%PORT%/examples/world-scale-phase-d-demo.html"

where node >nul 2>nul
if errorlevel 1 goto :no_node

powershell -NoProfile -Command "try { $c = New-Object Net.Sockets.TcpClient('127.0.0.1', %PORT%); $c.Close(); exit 0 } catch { exit 1 }"
if %errorlevel% equ 0 goto :server_ready
echo [信息] 正在后台启动 FTEngine 本地服务 127.0.0.1:%PORT% ...
start "FTEngine DevServer %PORT%" /min node examples\dev-server.mjs
powershell -NoProfile -Command "for ($i=0; $i -lt 30; $i++) { try { $c = New-Object Net.Sockets.TcpClient('127.0.0.1', %PORT%); $c.Close(); exit 0 } catch { Start-Sleep -Milliseconds 200 } }; exit 1"
:server_ready

echo ========================================================
echo   FTEngine 大世界架构 Phase A~D 实机演示 127.0.0.1:4181
echo ========================================================
if "%FT_BAT_DRY_RUN%"=="1" exit /b 0
start "" "%URL_A%"
start "" "%URL_B%"
start "" "%URL_C%"
start "" "%URL_D%"
timeout /t 2 /nobreak >nul
exit /b 0

:no_node
echo [错误] 未检测到 Node.js，请先安装 Node.js 18+ 并加入 PATH。
pause
exit /b 1
