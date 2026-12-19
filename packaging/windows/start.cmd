@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if not defined PORT set "PORT=4399"
set "HOST=127.0.0.1"

if exist "%~dp0runtime\node.exe" (
  set "NODE_EXE=%~dp0runtime\node.exe"
) else (
  where node >nul 2>nul
  if errorlevel 1 (
    echo 未找到内置 Node 运行时，也没有检测到系统 Node.js。请重新解压完整的 Windows 本地包，或安装 Node.js 22 后再试。
    pause
    exit /b 1
  )
  set "NODE_EXE=node"
)

if not exist "%~dp0storage\mozhou.db" (
  echo 首次启动：正在初始化演示数据，请稍候...
  "%NODE_EXE%" "%~dp0scripts\seed.mjs"
)

echo.
echo   墨舟 Mozhou 正在启动：http://127.0.0.1:%PORT%/
echo   请保持此窗口开启；按 Ctrl+C 可停止服务。
echo.

if not defined MOZHOU_NO_BROWSER (
  start "" /b powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "for($i=0;$i -lt 40;$i++){try{$r=Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:%PORT%/api/health' -TimeoutSec 1;if($r.StatusCode -eq 200){break}}catch{};Start-Sleep -Milliseconds 300};Start-Process 'http://127.0.0.1:%PORT%/'"
)

"%NODE_EXE%" "%~dp0server.mjs"

if errorlevel 1 (
  echo.
  echo 墨舟已退出。请检查 %PORT% 端口是否被占用，或查看上方错误信息。
  pause
)
endlocal
