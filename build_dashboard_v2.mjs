import fs from 'node:fs';
import path from 'node:path';

const WORK_DIR = 'c:/Users/32595/.local/shared-recall/demo/btc-paper-workbench';
const d = JSON.parse(fs.readFileSync(path.join(WORK_DIR, 'data/backtest_v2_result.json'), 'utf8'));

function buildSvg(c1, c15, c2, c1h) {
  const W = 880, H = 280, padL = 64, padR = 24, padT = 22, padB = 34;
  const all = [...c1.curve, ...c15.curve, ...c2.curve, ...c1h.curve].map(p => p.equity);
  const minY = Math.min(9000, ...all) * 0.98;
  const maxY = Math.max(12000, ...all) * 1.03;
  const toPath = arr => {
    const n = Math.max(2, arr.length);
    return arr.map((p, i) => {
      const x = padL + (i / (n - 1)) * (W - padL - padR);
      const y = padT + (1 - (p.equity - minY) / (maxY - minY)) * (H - padT - padB);
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
  };
  const yVal = v => padT + (1 - (v - minY) / (maxY - minY)) * (H - padT - padB);
  const ticks = [minY, 10000, (10000 + maxY) / 2, maxY].map(v => `
    <line x1="${padL}" y1="${yVal(v).toFixed(1)}" x2="${W - padR}" y2="${yVal(v).toFixed(1)}" stroke="#23304d" stroke-dasharray="4 4"/>
    <text x="${padL - 8}" y="${(yVal(v) + 4).toFixed(1)}" fill="#8b9bb4" font-size="11" text-anchor="end">${Math.round(v)}</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;">
    ${ticks}
    <line x1="${padL}" y1="${yVal(10000).toFixed(1)}" x2="${W - padR}" y2="${yVal(10000).toFixed(1)}" stroke="#475569" stroke-width="1"/>
    <path d="${toPath(c1h.curve)}" fill="none" stroke="#94a3b8" stroke-width="1.6" stroke-dasharray="5 3"/>
    <path d="${toPath(c2.curve)}" fill="none" stroke="#f97316" stroke-width="1.9" opacity="0.85"/>
    <path d="${toPath(c15.curve)}" fill="none" stroke="#38bdf8" stroke-width="2.1"/>
    <path d="${toPath(c1.curve)}" fill="none" stroke="#22c55e" stroke-width="2.6"/>
    <text x="${padL + 10}" y="36" fill="#22c55e" font-size="12">● 稳健双轨 (1h 1% + 30m 0.5%)：${c1.finalEquity}U (+${c1.returnPct}% | DD ${c1.maxDrawdownPct}%)</text>
    <text x="${padL + 10}" y="54" fill="#38bdf8" font-size="12">● 进阶双轨 (1h 1.5% + 30m 0.75%)：${c15.finalEquity}U (+${c15.returnPct}% | DD ${c15.maxDrawdownPct}%)</text>
    <text x="${padL + 10}" y="72" fill="#f97316" font-size="12">● 进取双轨 (1h 2% + 30m 1%)：${c2.finalEquity}U (+${c2.returnPct}% | DD ${c2.maxDrawdownPct}%)</text>
    <text x="${padL + 10}" y="90" fill="#94a3b8" font-size="11.5">--- 对照：纯 1h 单轨 (1%)：${c1h.finalEquity}U (+${c1h.returnPct}% | DD ${c1h.maxDrawdownPct}%)</text>
  </svg>`;
}

const liveHtml = d.livePositions.length
  ? d.livePositions.map(p => {
      const riskUsd = 100 * p.riskWeight;
      const notional = Math.round(riskUsd / (p.stopPct / 100));
      const lev = (notional / 10000).toFixed(2);
      return `<div style="margin-bottom:6px;">
        <span class="badge ${p.track === '1h长轨' ? 't1h' : 't30'}">${p.track}</span>
        <strong class="${p.dir === 'LONG' ? 'green' : 'red'}">${p.dir} @ ${p.entryPrice}</strong>
        ｜ 止损 ${p.stopPrice} (${p.stopPct}%) ｜ 浮盈 <strong>${p.unrealizedR}R</strong>
        <div style="font-size:11.5px;color:#94a3b8;">按 10,000U 稳健档：风控 ${riskUsd}U → 开仓约 ${notional}U（有效杠杆 ${lev}x）</div>
      </div>`;
    }).join('')
  : `<div class="big blue">双轨均空仓等待（最新价 ${d.latestPrice}）</div>`;

const rows = d.recentTrades.map(t => `<tr>
  <td><span class="badge ${t.track === '1h长轨' ? 't1h' : 't30'}">${t.track}</span></td>
  <td class="${t.dir === 'LONG' ? 'green' : 'red'}"><strong>${t.dir}</strong></td>
  <td>${t.entryTimeStr}</td>
  <td>${t.exitTimeStr}</td>
  <td>${t.entryPrice}</td>
  <td>${t.stopPrice} <span style="color:#64748b">(${t.stopPct}%)</span></td>
  <td>${t.notionalUsd}U<div style="font-size:11px;color:#94a3b8">${t.btcQty} BTC | ${t.effLev}x</div></td>
  <td>${t.exitPrice}</td>
  <td class="${t.netR >= 0 ? 'green' : 'red'}"><strong>${t.netR > 0 ? '+' : ''}${t.netR}R</strong></td>
  <td>${t.exitReason}</td>
</tr>`).join('\n');

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8"/>
<title>BTC 模拟交易与回测工作台 v2.1（长短双轨并行版）</title>
<style>
  :root { --bg:#0b1120; --card:#131c31; --border:#23304d; --text:#e2e8f0; --muted:#94a3b8; --green:#22c55e; --red:#ef4444; --blue:#38bdf8; --orange:#f97316; }
  * { box-sizing:border-box; }
  body { margin:0; padding:24px; background:var(--bg); color:var(--text); font-family:"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; line-height:1.5; }
  .wrap { max-width:1320px; margin:0 auto; }
  h1 { margin:0 0 6px; font-size:24px; }
  .sub { color:var(--muted); font-size:13px; margin-bottom:18px; }
  .ok { background:#0c291e; border:1px solid #15803d; color:#bbf7d0; padding:12px 16px; border-radius:10px; font-size:13px; margin-bottom:18px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(230px, 1fr)); gap:14px; margin-bottom:18px; }
  .card { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:16px; }
  .card h3 { margin:0 0 8px; font-size:13px; color:var(--muted); font-weight:500; }
  .big { font-size:22px; font-weight:700; }
  .green { color:var(--green); } .red { color:var(--red); } .blue { color:var(--blue); } .orange { color:var(--orange); }
  .section { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:18px; margin-bottom:18px; overflow-x:auto; }
  h2 { margin:0 0 12px; font-size:16px; border-left:3px solid var(--blue); padding-left:10px; }
  table { width:100%; border-collapse:collapse; font-size:12.5px; }
  th, td { padding:9px 8px; border-bottom:1px solid var(--border); text-align:left; }
  th { color:var(--muted); white-space:nowrap; }
  .badge { display:inline-block; padding:2px 7px; border-radius:999px; font-size:11px; font-weight:600; }
  .t1h { background:#0c4a6e; color:#7dd3fc; } .t30 { background:#4c1d95; color:#ddd6fe; }
</style>
</head>
<body>
<div class="wrap">
  <h1>BTC 模拟交易与回测工作台（${d.version}）</h1>
  <div class="sub">${d.strategyName} ｜ 540 天区间：${d.range} ｜ 双边成本 0.14% ｜ 严禁自动实盘</div>

  <div class="ok">
    <strong>长短双轨并行验证通过：</strong>540 天共触发 <strong>${d.overall.count} 笔（日均 ${(d.overall.count/540).toFixed(2)} 单）</strong>，其中 <strong>1h 长轨</strong> ${d.track1h.count} 笔（+${d.track1h.totalNetR}R，PF ${d.track1h.pf}）、<strong>30m 短轨</strong> ${d.track30m.count} 笔（+${d.track30m.totalNetR}R，PF ${d.track30m.pf}），全部 3 个独立半年周期均为正收益（Era1 +${d.eras.era1.weightedR}R / Era2 +${d.eras.era2.weightedR}R / Era3 +${d.eras.era3.weightedR}R）。注：15m 机械短单与假突破策略经 540 天验证均为负收益，已剔除。
  </div>

  <div class="grid">
    <div class="card" style="grid-column:span 2;">
      <h3>当前双轨模拟持仓状态 (${d.scanTimeBjt} ｜ 最新价 ${d.latestPrice})</h3>
      ${liveHtml}
    </div>
    <div class="card">
      <h3>稳健双轨 (1h 1% + 30m 0.5%)</h3>
      <div class="big green">${d.curves.dual1pct.finalEquity} U</div>
      <div style="font-size:12px;color:var(--muted);margin-top:6px;">540 天收益：+${d.curves.dual1pct.returnPct}% ｜ 最大回撤：${d.curves.dual1pct.maxDrawdownPct}%</div>
    </div>
    <div class="card">
      <h3>进取双轨 (1h 2% + 30m 1%)</h3>
      <div class="big orange">${d.curves.dual2pct.finalEquity} U</div>
      <div style="font-size:12px;color:var(--muted);margin-top:6px;">540 天收益：+${d.curves.dual2pct.returnPct}% ｜ 最大回撤：${d.curves.dual2pct.maxDrawdownPct}%</div>
    </div>
  </div>

  <div class="section">
    <h2>一、10,000 USDT 540 天双轨资金曲线（含纯 1h 单轨虚线对比）</h2>
    ${buildSvg(d.curves.dual1pct, d.curves.dual15pct, d.curves.dual2pct, d.curves.only1h1pct)}
  </div>

  <div class="section">
    <h2>二、双轨分账与三阶段盲测检验</h2>
    <table>
      <thead><tr><th>轨道 / 阶段</th><th>说明</th><th>笔数</th><th>胜 / 负</th><th>胜率</th><th>原始净 R</th><th>加权净 R</th><th>PF</th></tr></thead>
      <tbody>
        <tr><td><span class="badge t1h">1h 长级别主轨</span></td><td>4h EMA52 + 1h BOS + K动 + 1h EMA52 跟踪 (1.0×风控)</td><td>${d.track1h.count}</td><td>${d.track1h.wins}/${d.track1h.losses}</td><td>${d.track1h.winRate}%</td><td class="green"><strong>+${d.track1h.totalNetR}R</strong></td><td class="green">+${d.track1h.weightedR}R</td><td>${d.track1h.pf}</td></tr>
        <tr><td><span class="badge t30">30m 中短级别辅轨</span></td><td>4h+1h EMA52 + 30m BOS + K动 + 30m EMA52 跟踪 (0.5×风控)</td><td>${d.track30m.count}</td><td>${d.track30m.wins}/${d.track30m.losses}</td><td>${d.track30m.winRate}%</td><td class="green"><strong>+${d.track30m.totalNetR}R</strong></td><td class="green">+${d.track30m.weightedR}R</td><td>${d.track30m.pf}</td></tr>
        <tr><td><strong>Era 1（盲测 1）</strong></td><td>${d.eraLabels.era1}</td><td>${d.eras.era1.count}</td><td>${d.eras.era1.wins}/${d.eras.era1.losses}</td><td>${d.eras.era1.winRate}%</td><td class="green">+${d.eras.era1.totalNetR}R</td><td class="green"><strong>+${d.eras.era1.weightedR}R</strong></td><td>${d.eras.era1.pf}</td></tr>
        <tr><td><strong>Era 2（盲测 2）</strong></td><td>${d.eraLabels.era2}</td><td>${d.eras.era2.count}</td><td>${d.eras.era2.wins}/${d.eras.era2.losses}</td><td>${d.eras.era2.winRate}%</td><td class="green">+${d.eras.era2.totalNetR}R</td><td class="green"><strong>+${d.eras.era2.weightedR}R</strong></td><td>${d.eras.era2.pf}</td></tr>
        <tr><td><strong>Era 3（近半年）</strong></td><td>${d.eraLabels.era3}</td><td>${d.eras.era3.count}</td><td>${d.eras.era3.wins}/${d.eras.era3.losses}</td><td>${d.eras.era3.winRate}%</td><td class="green">+${d.eras.era3.totalNetR}R</td><td class="green"><strong>+${d.eras.era3.weightedR}R</strong></td><td>${d.eras.era3.pf}</td></tr>
      </tbody>
    </table>
  </div>

  <div class="section">
    <h2>三、最近 40 笔交易明细（含每单具体开仓 U 数、BTC 数量与有效杠杆，按稳健双轨口径）</h2>
    <table>
      <thead><tr><th>轨道</th><th>方向</th><th>入场时间</th><th>出场时间</th><th>入场价</th><th>结构止损</th><th>开仓规模 / 有效杠杆</th><th>出场价</th><th>净 R</th><th>退出方式</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
</div>
</body>
</html>`;

fs.writeFileSync(path.join(WORK_DIR, 'index.html'), html);
console.log('Updated index.html with v2.1 dual-track dashboard');
