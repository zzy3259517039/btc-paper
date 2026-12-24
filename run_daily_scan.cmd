@echo off
chcp 65001 >nul
cd /d "c:\Users\32595\.local\shared-recall\demo\btc-paper-workbench"
echo [1/4] 正在拉取币安 BTCUSDT 永续最新多周期 K 线...
node fetch_540d.mjs
if errorlevel 1 exit /b 1
echo [2/4] 正在运行 v3.0 高收益三轨引擎...
node engine_v3.mjs
if errorlevel 1 exit /b 1
echo [3/4] 正在运行 v3.1 高胜率舒适三轨引擎...
node engine_v31_highwr.mjs
if errorlevel 1 exit /b 1
echo [4/4] 正在更新双版本对比工作台网页...
node build_dashboard_v3.mjs
if errorlevel 1 exit /b 1
echo 完成！正在打开工作台...
start "" "c:\Users\32595\.local\shared-recall\demo\btc-paper-workbench\index.html"
