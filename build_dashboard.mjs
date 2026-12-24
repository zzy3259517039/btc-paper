import fs from 'node:fs';
import path from 'node:path';

const WORK_DIR = path.resolve('c:/Users/32595/.local/shared-recall/demo/btc-paper-workbench');
const DATA_DIR = path.join(WORK_DIR, 'data');

const bt = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'backtest_result.json'), 'utf8'));
const ledger = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'paper_ledger.json'), 'utf8'));

function buildSvgChart(c1, c2, c5) {
  const W = 820, H = 260, padL = 62, padR = 24, padT = 24, padB = 34;
  const allVals = [...c1.curve, ...c2.curve, ...c5.curve].map(p => p.equity);
  const minV = Math.min(...allVals, 9500) * 0.99;
  const maxV = Math.max(...allVals, 10500) * 1.01;
  const n = Math.max(2, c1.curve.length);

  const x = (i) => padL + (i / (n - 1)) * (W - padL - padR);
  const y = (v) => padT + (1 - (v - minV) / (maxV - minV)) * (H - padT - padB);

  const toPath = (arr) => arr.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.equity).toFixed(1)}`).join(' ');
  const baseY = y(10000).toFixed(1);

  const gridLines = [minV, 10000, maxV].map(v => {
    const gy = y(v).toFixed(1);
    return `<line x1="${padL}" y1="${gy}" x2="${W - padR}" y2="${gy}" stroke="#273142" stroke-dasharray="4 4"/>
            <text x="${padL - 8}" y="${Number(gy) + 4}" fill="#8b9bb4" font-size="11" text-anchor="end">${v.toFixed(0)}</text>`;
  }).join('');

  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;">
    ${gridLines}
    <line x1="${padL}" y1="${baseY}" x2="${W - padR}" y2="${baseY}" stroke="#475569" stroke-width="1"/>
    <path d="${toPath(c5.curve)}" fill="none" stroke="#f97316" stroke-width="2.4"/>
    <path d="${toPath(c2.curve)}" fill="none" stroke="#38bdf8" stroke-width="2.2"/>
    <path d="${toPath(c1.curve)}" fill="none" stroke="#22c55e" stroke-width="2.6"/>
    <text x="${padL + 8}" y="${padT + 14}" fill="#22c55e" font-size="12">● 1% 稳健主曲线 (${c1.finalEquity} | ${c1.returnPct >= 0 ? '+' : ''}${c1.returnPct}% | DD ${c1.maxDrawdownPct}%)</text>
    <text x="${padL + 8}" y="${padT + 32}" fill="#38bdf8" font-size="12">● 2% 进阶曲线 (${c2.finalEquity} | ${c2.returnPct >= 0 ? '+' : ''}${c2.returnPct}% | DD ${c2.maxDrawdownPct}%)</text>
    <text x="${padL + 8}" y="${padT + 50}" fill="#f97316" font-size="12">● 5% 激进对比 (${c5.finalEquity} | ${c5.returnPct >= 0 ? '+' : ''}${c5.returnPct}% | DD ${c5.maxDrawdownPct}%)</text>
  </svg>`;
}

const ls = ledger.lastScan;
const snap = ls.snapshot;

const tradeRows = bt.trades.map(t => `
  <tr>
    <td>#${t.id}</td>
    <td><span class="badge ${t.model}">${t.model}</span></td>
    <td class="${t.dir === 'LONG' ? 'green' : 'red'}">${t.dir}</td>
    <td>${t.entryTimeStr}</td>
    <td>${t.exitTimeStr}</td>
    <td>${t.entryPrice}</td>
    <td>${t.stopPrice}</td>
    <td>${t.targetPrice}</td>
    <td>${t.exitPrice}</td>
    <td class="${t.netR >= 0 ? 'green' : 'red'}"><strong>${t.netR >= 0 ? '+' : ''}${t.netR}R</strong></td>
    <td>${t.mfeR}R / ${t.maeR}R</td>
    <td>${t.exitReason}</td>
    <td class="reason">${t.reason}</td>
  </tr>
`).join('');

const scanRows = ledger.scanLogs.map(s => `
  <tr>
    <td>${s.timeBjt}</td>
    <td>${s.livePrice}</td>
    <td><span class="badge m${s.maturity}">${s.maturity} 级</span></td>
    <td>${s.action}</td>
    <td>${s.note}</td>
  </tr>
`).join('');

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>BTC 模拟交易与回测工作台 (v1.0)</title>
<style>
  :root { --bg:#0b1120; --card:#131c31; --border:#23304d; --text:#e2e8f0; --muted:#94a3b8; --green:#22c55e; --red:#ef4444; --blue:#38bdf8; --orange:#f97316; }
  * { box-sizing:border-box; }
  body { margin:0; padding:24px; background:var(--bg); color:var(--text); font-family:"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; line-height:1.5; }
  .wrap { max-width:1280px; margin:0 auto; }
  h1 { margin:0 0 6px; font-size:24px; }
  .sub { color:var(--muted); font-size:13px; margin-bottom:20px; }
  .warn { background:#2a1b0e; border:1px solid #9a3412; color:#fdba74; padding:12px 16px; border-radius:10px; font-size:13px; margin-bottom:20px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:14px; margin-bottom:20px; }
  .card { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:16px; }
  .card h3 { margin:0 0 8px; font-size:13px; color:var(--muted); font-weight:500; }
  .big { font-size:24px; font-weight:700; }
  .green { color:var(--green); } .red { color:var(--red); } .blue { color:var(--blue); } .orange { color:var(--orange); }
  .section { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:18px; margin-bottom:20px; }
  .section h2 { margin:0 0 14px; font-size:16px; border-left:3px solid var(--blue); padding-left:10px; }
  table { width:100%; border-collapse:collapse; font-size:12.5px; }
  th, td { padding:9px 8px; border-bottom:1px solid var(--border); text-align:left; vertical-align:top; }
  th { color:var(--muted); font-weight:600; white-space:nowrap; }
  .reason { max-width:300px; color:#cbd5e1; }
  .badge { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; }
  .Model_A { background:#14532d; color:#86efac; }
  .Model_EMA52 { background:#0c4a6e; color:#7dd3fc; }
  .Model_B { background:#7c2d12; color:#fdba74; }
  .m0 { background:#1e293b; color:#94a3b8; } .m1 { background:#422006; color:#fde047; } .m2 { background:#172554; color:#93c5fd; } .m3 { background:#14532d; color:#86efac; }
  .meta-row { display:flex; flex-wrap:wrap; gap:18px; font-size:13px; color:var(--muted); }
</style>
</head>
<body>
<div class="wrap">
  <h1>BTC 模拟交易与回测工作台（v1.0 零未来函数版）</h1>
  <div class="sub">数据源：${bt.venue} (${bt.symbol}) ｜ 成本口径：双边手续费+滑点 ${bt.costModel.roundTripPct} ｜ 规则：每日最多 2 单，无 3 级信号空仓等待 ｜ 更新时间：${bt.generatedAt} (北京时间)</div>

  <div class="warn">
    <strong>样本量与风控提示：</strong>当前 32 天严格 3 级回测仅触发 <strong>${bt.byModel.ALL.count} 笔</strong>（空仓观望日 ${bt.zeroTradeDays} 天 / 有交易日 ${bt.activeTradeDays} 天），<strong>远未达到 50–100 笔统计验证门槛</strong>，不可据此宣称已具稳定盈利优势。仅供模拟盘持续累积样本与检验规则纪律，绝不自动实盘下单。
  </div>

  <div class="grid">
    <div class="card">
      <h3>当前实时模拟盘状态 (${ls.timeBjt})</h3>
      <div class="big blue">${ls.livePrice} USDT</div>
      <div style="margin-top:6px;">成熟度：<span class="badge m${ls.maturity}">${ls.maturity} 级</span> ｜ ${ls.bias}</div>
      <div style="font-size:12px;color:var(--muted);margin-top:6px;">${ls.note}</div>
    </div>
    <div class="card">
      <h3>10,000U 模拟净值（1% 稳健主曲线）</h3>
      <div class="big ${bt.curves.risk1pct.returnPct >= 0 ? 'green' : 'red'}">${bt.curves.risk1pct.finalEquity} U</div>
      <div style="font-size:12px;color:var(--muted);margin-top:6px;">收益率：${bt.curves.risk1pct.returnPct >= 0 ? '+' : ''}${bt.curves.risk1pct.returnPct}% ｜ 最大回撤：${bt.curves.risk1pct.maxDrawdownPct}% ｜ 最长连亏：${bt.curves.risk1pct.maxLossStreak} 笔</div>
    </div>
    <div class="card">
      <h3>10,000U 模拟净值（5% 激进对比）</h3>
      <div class="big orange">${bt.curves.risk5pct.finalEquity} U</div>
      <div style="font-size:12px;color:var(--muted);margin-top:6px;">收益率：${bt.curves.risk5pct.returnPct >= 0 ? '+' : ''}${bt.curves.risk5pct.returnPct}% ｜ 最大回撤：<strong>${bt.curves.risk5pct.maxDrawdownPct}%</strong> ｜ 最长连亏：${bt.curves.risk5pct.maxLossStreak} 笔</div>
    </div>
    <div class="card">
      <h3>32 天回测总表现（扣 0.14% 成本）</h3>
      <div class="big">${bt.byModel.ALL.count} 笔 ｜ 胜率 ${bt.byModel.ALL.winRate}%</div>
      <div style="font-size:12px;color:var(--muted);margin-top:6px;">总净 R：${bt.byModel.ALL.totalNetR >= 0 ? '+' : ''}${bt.byModel.ALL.totalNetR}R ｜ 笔均：${bt.byModel.ALL.avgNetR}R ｜ 盈亏比因子：${bt.byModel.ALL.profitFactor}</div>
    </div>
  </div>

  <div class="section">
    <h2>一、双风险档位资金曲线对比（10,000 USDT 起步）</h2>
    ${buildSvgChart(bt.curves.risk1pct, bt.curves.risk2pct, bt.curves.risk5pct)}
  </div>

  <div class="section">
    <h2>二、三模型分账统计（严格隔离，不混账）</h2>
    <table>
      <thead><tr><th>模型</th><th>笔数</th><th>胜 / 负</th><th>胜率</th><th>总净 R</th><th>笔均净 R</th><th>平均 MFE / MAE</th><th>盈亏比因子</th></tr></thead>
      <tbody>
        <tr><td><span class="badge Model_A">Model_A（5m单间+15m背离+CHoCH）</span></td><td>${bt.byModel.Model_A.count}</td><td>${bt.byModel.Model_A.wins} / ${bt.byModel.Model_A.losses}</td><td>${bt.byModel.Model_A.winRate}%</td><td>${bt.byModel.Model_A.totalNetR}R</td><td>${bt.byModel.Model_A.avgNetR}R</td><td>${bt.byModel.Model_A.avgMfeR}R / ${bt.byModel.Model_A.avgMaeR}R</td><td>${bt.byModel.Model_A.profitFactor}</td></tr>
        <tr><td><span class="badge Model_EMA52">Model_EMA52（顺4h/1h反抽15m 52EMA）</span></td><td>${bt.byModel.Model_EMA52.count}</td><td>${bt.byModel.Model_EMA52.wins} / ${bt.byModel.Model_EMA52.losses}</td><td>${bt.byModel.Model_EMA52.winRate}%</td><td>${bt.byModel.Model_EMA52.totalNetR}R</td><td>${bt.byModel.Model_EMA52.avgNetR}R</td><td>${bt.byModel.Model_EMA52.avgMfeR}R / ${bt.byModel.Model_EMA52.avgMaeR}R</td><td>${bt.byModel.Model_EMA52.profitFactor}</td></tr>
        <tr><td><span class="badge Model_B">Model_B（B类逆势反弹独立实验）</span></td><td>${bt.byModel.Model_B.count}</td><td>${bt.byModel.Model_B.wins} / ${bt.byModel.Model_B.losses}</td><td>${bt.byModel.Model_B.winRate}%</td><td>${bt.byModel.Model_B.totalNetR}R</td><td>${bt.byModel.Model_B.avgNetR}R</td><td>${bt.byModel.Model_B.avgMfeR}R / ${bt.byModel.Model_B.avgMaeR}R</td><td>${bt.byModel.Model_B.profitFactor}</td></tr>
      </tbody>
    </table>
  </div>

  <div class="section">
    <h2>三、当前多周期快照（已收盘 K 线）</h2>
    <div class="meta-row">
      <div><strong>4h</strong>：收 ${snap['4h'].c} ｜ EMA52 ${snap['4h'].ema52} ｜ DIF ${snap['4h'].dif} / DEA ${snap['4h'].dea}</div>
      <div><strong>1h</strong>：收 ${snap['1h'].c} ｜ EMA52 ${snap['1h'].ema52} ｜ DIF ${snap['1h'].dif} / DEA ${snap['1h'].dea}</div>
      <div><strong>15m</strong>：收 ${snap['15m'].c} ｜ EMA52 ${snap['15m'].ema52} ｜ DIF ${snap['15m'].dif} / DEA ${snap['15m'].dea}</div>
      <div><strong>5m</strong>：收 ${snap['5m'].c} ｜ EMA52 ${snap['5m'].ema52} ｜ 摆动高 ${snap['5m'].swingH} / 摆动低 ${snap['5m'].swingL}</div>
    </div>
  </div>

  <div class="section">
    <h2>四、历史逐 K 线回测交易明细（${bt.periodStart} .. ${bt.periodEnd}）</h2>
    <div style="overflow-x:auto;">
      <table>
        <thead><tr><th>编号</th><th>模型</th><th>方向</th><th>入场时间</th><th>出场时间</th><th>入场价</th><th>结构止损</th><th>目标价</th><th>出场价</th><th>净 R</th><th>MFE/MAE</th><th>退出方式</th><th>入场逻辑与受保护摆动位</th></tr></thead>
        <tbody>${tradeRows || '<tr><td colspan="13">暂无交易</td></tr>'}</tbody>
      </table>
    </div>
  </div>

  <div class="section">
    <h2>五、每日模拟盘扫描日志（含空仓观望记录）</h2>
    <table>
      <thead><tr><th>扫描时间（北京时间）</th><th>实时价</th><th>成熟度</th><th>模拟动作</th><th>记录说明</th></tr></thead>
      <tbody>${scanRows}</tbody>
    </table>
  </div>
</div>
</body>
</html>`;

fs.writeFileSync(path.join(WORK_DIR, 'index.html'), html, 'utf8');
console.log('Generated index.html successfully.');
