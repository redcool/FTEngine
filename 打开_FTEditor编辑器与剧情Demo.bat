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
if %errorlevel% neq 0 (
  echo [信息] 正在后台启动 FTEngine 本地服务 (127.0.0.1:%PORT%)...
  start "FTEngine DevServer (%PORT%)" /min node examples\dev-server.mjs
  powershell -NoProfile -Command "for ($i=0; $i -lt 30; $i++) { try { $c = New-Object Net.Sockets.TcpClient('127.0.0.1', %PORT%); $c.Close(); exit 0 } catch { Start-Sleep -Milliseconds 200 } }; exit 1"
)

echo ========================================================
echo   FTEngine FTEditor 编辑器与剧情引擎 Demo (127.0.0.1:4181)
echo ========================================================
start "" "%URL_ED%"
start "" "%URL_ST%"
timeout /t 2 /nobreak >nul
exit /b 0
