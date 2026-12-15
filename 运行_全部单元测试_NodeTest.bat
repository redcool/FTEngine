@echo off
chcp 65001 >nul
title FTEngine 全库单元测试 (node --test)
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 18+ 并加入 PATH。
  pause
  exit /b 1
)

echo ========================================================
echo   FTEngine 全库 Node 单元测试开始执行...
echo ========================================================
echo.
powershell -NoProfile -Command "$files = Get-ChildItem -Recurse -File -Include *.test.mjs | Where-Object { $_.FullName -notmatch '\\tmp\\|\\\.trash\\|\\node_modules\\|\\.git\\' } | Sort-Object FullName | ForEach-Object { $_.FullName }; Write-Host ('共发现测试套件: ' + $files.Count + ' 套'); node --import ../FTCommonTools/static-dev-server/FtWorkspaceLoader.mjs --test $files; exit $LASTEXITCODE"
set "TEST_EXIT=%errorlevel%"
echo.
echo ========================================================
if %TEST_EXIT% equ 0 (
  echo   [PASS] FTEngine 全部单元测试通过！
) else (
  echo   [FAIL] 存在未通过的测试用例 (退出码: %TEST_EXIT%)
)
echo ========================================================
pause
exit /b %TEST_EXIT%
