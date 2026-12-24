@echo off
chcp 65001 >nul
cd /d "c:\Users\32595\.local\shared-recall\demo\btc-paper-workbench"
echo [1/2] 正在拉取币安 BTCUSDT 实时行情并推进 7 天双账户前瞻模拟盘...
node paper_live_7d.mjs
if errorlevel 1 exit /b 1
echo [2/2] 正在刷新本地工作台网页...
node build_dashboard_v3.mjs
if errorlevel 1 exit /b 1
echo 完成！
