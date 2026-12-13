@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动数字孪生驾驶舱...
start "" http://127.0.0.1:7788/index.html
node serve.mjs
pause
