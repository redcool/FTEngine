@echo off
chcp 65001 >nul
title FTEngine 全景展示台与 100K 压测 [解除 60Hz VSync 锁 · 真上屏无上限 FPS]
cd /d "%~dp0"

if not defined PORT set "PORT=4181"
set "TARGET_URL=http://127.0.0.1:%PORT%/examples/showcase.html?feature=bench-100k-3mode&uncapped=1"
set "ISOLATED_PROFILE=%TEMP%\ftengine-uncapped-%RANDOM%%RANDOM%"

where node >nul 2>nul
if errorlevel 1 goto :no_node

set "BROWSER_BIN="
if exist "C:\Program Files\Google\Chrome\Application\chrome.exe" set "BROWSER_BIN=C:\Program Files\Google\Chrome\Application\chrome.exe"
if not defined BROWSER_BIN if exist "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe" set "BROWSER_BIN=C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
if not defined BROWSER_BIN if exist "%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe" set "BROWSER_BIN=%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER_BIN if exist "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" set "BROWSER_BIN=C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
if not defined BROWSER_BIN if exist "C:\Program Files\Microsoft\Edge\Application\msedge.exe" set "BROWSER_BIN=C:\Program Files\Microsoft\Edge\Application\msedge.exe"
if not defined BROWSER_BIN goto :no_browser

powershell -NoProfile -Command "$p=%PORT%; $pkg=(Get-Content -Raw 'package.json'|ConvertFrom-Json).version; $mt=[long][Math]::Round(((Get-Item 'examples\dev-server.mjs').LastWriteTimeUtc-[datetime]'1970-01-01T00:00:00Z').TotalMilliseconds); $ok=$false; try { $h=Invoke-RestMethod -Uri ('http://127.0.0.1:'+$p+'/__ft_health') -TimeoutSec 2; if ($h.ok -and $h.dynamicCommonMount -and $h.engineVersion -eq $pkg -and [Math]::Abs([double]$h.devServerMtimeMs - $mt) -le 2000) { $ok=$true } } catch { $ok=$false }; if ($ok) { exit 0 }; $conn=Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($conn) { $proc=Get-CimInstance Win32_Process -Filter ('ProcessId='+$conn.OwningProcess) -ErrorAction SilentlyContinue; if ($proc -and $proc.Name -ieq 'node.exe' -and $proc.CommandLine -like '*dev-server.mjs*') { Write-Host ('[信息] 检测到陈旧 dev-server (PID='+$proc.ProcessId+')，正在精准重启...'); Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 500 } }; exit 1"
if %errorlevel% equ 0 goto :server_ready
echo [信息] 正在后台启动最新 FTEngine 本地服务 127.0.0.1:%PORT% ...
start "FTEngine DevServer %PORT%" /min node examples\dev-server.mjs --port %PORT%
powershell -NoProfile -Command "$p=%PORT%; for ($i=0; $i -lt 30; $i++) { try { $h=Invoke-RestMethod -Uri ('http://127.0.0.1:'+$p+'/__ft_health') -TimeoutSec 1; if ($h.ok) { exit 0 } } catch { Start-Sleep -Milliseconds 200 } }; exit 1"
:server_ready

echo ========================================================
echo   FTEngine 全景展示台与 100K 压测 [全新隔离无锁 Chrome 窗口]
echo   浏览器: %BROWSER_BIN%
echo   隔离配置: %ISOLATED_PROFILE%
echo   地址: %TARGET_URL%
echo   提示: 请在新弹出的独立无锁窗口中查看 200~350+ 真上屏 FPS
echo ========================================================
if "%FT_BAT_DRY_RUN%"=="1" exit /b 0
start "" "%BROWSER_BIN%" --user-data-dir="%ISOLATED_PROFILE%" --new-window --disable-frame-rate-limit --disable-gpu-vsync --enable-webgl --ignore-gpu-blocklist --no-first-run --no-default-browser-check "%TARGET_URL%"
timeout /t 2 /nobreak >nul
exit /b 0

:no_node
echo [错误] 未检测到 Node.js，请先安装 Node.js 18+ 并加入 PATH。
pause
exit /b 1

:no_browser
echo [错误] 未找到本机 Chrome 或 Edge，无法附加解除 60Hz VSync 锁参数。
pause
exit /b 1
