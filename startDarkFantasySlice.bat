@echo off
chcp 65001 >nul
title FTEngine 暗黑奇幻老头环3分钟垂直切片 127.0.0.1:4181
cd /d "%~dp0"

if not defined PORT set "PORT=4181"
set "TARGET_URL=http://127.0.0.1:%PORT%/examples/v1110-souls-dark-fantasy-slice-demo.html"

where node >nul 2>nul
if errorlevel 1 goto :no_node

powershell -NoProfile -Command "$p=%PORT%; $pkg=(Get-Content -Raw 'package.json'|ConvertFrom-Json).version; $mt=[long][Math]::Round(((Get-Item 'examples\dev-server.mjs').LastWriteTimeUtc-[datetime]'1970-01-01T00:00:00Z').TotalMilliseconds); $ok=$false; try { $h=Invoke-RestMethod -Uri ('http://127.0.0.1:'+$p+'/__ft_health') -TimeoutSec 2; if ($h.ok -and $h.dynamicCommonMount -and $h.engineVersion -eq $pkg -and [Math]::Abs([double]$h.devServerMtimeMs - $mt) -le 2000) { $ok=$true } } catch { $ok=$false }; if ($ok) { exit 0 }; $conn=Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($conn) { $proc=Get-CimInstance Win32_Process -Filter ('ProcessId='+$conn.OwningProcess) -ErrorAction SilentlyContinue; if ($proc -and $proc.Name -ieq 'node.exe' -and $proc.CommandLine -like '*dev-server.mjs*') { Write-Host ('[信息] 检测到陈旧 dev-server (PID='+$proc.ProcessId+')，正在精准重启...'); Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 500 } }; exit 1"
if %errorlevel% equ 0 goto :server_ready
echo [信息] 正在后台启动最新 FTEngine 本地服务 127.0.0.1:%PORT% ...
start "FTEngine DevServer %PORT%" /min node examples\dev-server.mjs --port %PORT%
powershell -NoProfile -Command "$p=%PORT%; for ($i=0; $i -lt 30; $i++) { try { $h=Invoke-RestMethod -Uri ('http://127.0.0.1:'+$p+'/__ft_health') -TimeoutSec 1; if ($h.ok) { exit 0 } } catch { Start-Sleep -Milliseconds 200 } }; exit 1"
:server_ready

echo ========================================================
echo   FTEngine 暗黑奇幻老头环 3 分钟垂直切片 (v1110 · 独立入口)
echo ========================================================
if "%FT_BAT_DRY_RUN%"=="1" exit /b 0
start "" "%TARGET_URL%"
timeout /t 2 /nobreak >nul
exit /b 0

:no_node
echo [错误] 未检测到 Node.js，请先安装 Node.js 18+ 并加入 PATH。
pause
exit /b 1
