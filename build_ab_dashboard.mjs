import fs from 'node:fs';
import path from 'node:path';

const WORK_DIR = 'c:/Users/32595/.local/shared-recall/demo/btc-paper-workbench';
const ab = JSON.parse(fs.readFileSync(path.join(WORK_DIR, 'data/ab_180d_result.json'), 'utf8'));

const rows = ab.results.map(r => {
  const c = r.overall.totalNetR >= 0 ? 'green' : 'red';
  const cIS = r.inSample90d.totalNetR >= 0 ? 'green' : 'red';
  const cOOS = r.outOfSample90d.totalNetR >= 0 ? 'green' : 'red';
  return `<tr>
    <td><strong>${r.label}</strong><div style="font-size:11px;color:#94a3b8">${r.name}</div></td>
    <td>${r.overall.count} 笔<div style="font-size:11px;color:#94a3b8">有单 ${r.activeDays}/${r.totalDays} 天</div></td>
    <td>${r.overall.winRate}%</td>
    <td class="${c}"><strong>${r.overall.totalNetR > 0 ? '+' : ''}${r.overall.totalNetR}R</strong></td>
    <td class="${c}">${r.overall.avgNetR}R</td>
    <td>${r.overall.pf}</td>
    <td class="${cIS}">${r.inSample90d.count}笔 / ${r.inSample90d.totalNetR}R</td>
    <td class="${cOOS}">${r.outOfSample90d.count}笔 / ${r.outOfSample90d.totalNetR}R</td>
    <td>${r.curve1pct.finalEquity}U<div style="font-size:11px;color:#94a3b8">${r.curve1pct.returnPct}% | DD ${r.curve1pct.maxDDPct}%</div></td>
    <td>${r.curve5pct.finalEquity}U<div style="font-size:11px;color:#ef4444">${r.curve5pct.returnPct}% | DD ${r.curve5pct.maxDDPct}%</div></td>
  </tr>`;
}).join('\n');

const v5 = ab.results.find(x => x.name === 'V5_Combo_All');
const subRows = Object.entries(v5.byModel).map(([m, s]) => {
  const isRetest = m.includes('Retest');
  const cls = s.totalNetR >= 0 ? 'green' : 'red';
  return `<tr style="${isRetest ? 'background:#0f291e;' : ''}">
    <td><strong>${m}</strong> ${isRetest ? '<span class="badge pos">回踩挂单</span>' : '<span class="badge neg">破位追进</span>'}</td>
    <td>${s.count}</td>
    <td>${s.wins} / ${s.losses}</td>
    <td>${s.winRate}%</td>
    <td class="${cls}"><strong>${s.totalNetR > 0 ? '+' : ''}${s.totalNetR}R</strong></td>
    <td class="${cls}">${s.avgNetR}R</td>
    <td>${s.pf}</td>
  </tr>`;
}).join('\n');

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8"/>
<title>BTC 180 天对照实验报告（v1.0 vs 4 项改动）</title>
<style>
  :root { --bg:#0b1120; --card:#131c31; --border:#23304d; --text:#e2e8f0; --muted:#94a3b8; --green:#22c55e; --red:#ef4444; --blue:#38bdf8; }
  body { margin:0; padding:24px; background:var(--bg); color:var(--text); font-family:"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; line-height:1.5; }
  .wrap { max-width:1320px; margin:0 auto; }
  h1 { margin:0 0 6px; font-size:23px; }
  .sub { color:var(--muted); font-size:13px; margin-bottom:18px; }
  .alert { background:#2a1215; border:1px solid #b91c1c; color:#fecaca; padding:14px 16px; border-radius:10px; margin-bottom:18px; font-size:13.5px; }
  .good { background:#0c291e; border:1px solid #15803d; color:#bbf7d0; padding:14px 16px; border-radius:10px; margin-bottom:18px; font-size:13.5px; }
  .section { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:18px; margin-bottom:18px; overflow-x:auto; }
  h2 { margin:0 0 12px; font-size:16px; border-left:3px solid var(--blue); padding-left:10px; }
  table { width:100%; border-collapse:collapse; font-size:12.5px; }
  th, td { padding:9px 8px; border-bottom:1px solid var(--border); text-align:left; }
  th { color:var(--muted); white-space:nowrap; }
  .green { color:var(--green); } .red { color:var(--red); }
  .badge { padding:2px 7px; border-radius:999px; font-size:11px; margin-left:6px; }
  .pos { background:#14532d; color:#86efac; } .neg { background:#450a0a; color:#fca5a5; }
</style>
</head>
<body>
<div class="wrap">
  <h1>BTC 180 天零未来函数对照实验报告（v1.0 原版 vs 4 项改动）</h1>
  <div class="sub">区间：${ab.range}（共 ${ab.bars5m} 根 5m K 线，切分点：${ab.splitPoint}）｜ 成本：双边 0.14% ｜ 严禁自动实盘</div>

  <div class="alert">
    <strong>核心警醒（为什么不能靠 32 天 5 笔就下结论）：</strong>拉长到 180 天后，v1.0 原版（46 笔）总净 R 为 <strong>-20.14R</strong>（胜率 30.4%，前/后 90 天均亏损）；如果按 5% 单笔止损，10,000U 会腰斩到 <strong>3,373.8U（最大回撤 73.8%）</strong>。而直接去掉 5m 背离以增加机会（改动①，214 笔），净 R 恶化到 <strong>-72.30R</strong>，5% 档直接亏剩 <strong>178.9U（-98.2%）</strong>！
  </div>

  <div class="good">
    <strong>唯一正期望线索（突破回踩 vs 破位追进）：</strong>在全组合拆分里，所有「5m 实体破位当根追进」的分支全部大亏（共 207 笔，胜率 ~32%）；但所有「<strong>破位后不追、等回踩破位位二次入场（Retest）</strong>」的分支合计 <strong>33 笔，胜率 57.6%，净收益 +6.25R</strong>（含 0.14% 成本）。当前仍未达 50–100 笔门槛，列为【待验证交易假设】，下一步应专门把“全量突破回踩入场”独立拉出来做 180 天专项回测。
  </div>

  <div class="section">
    <h2>一、7 组对照方案 180 天同台 PK（含前 90 天 IS / 后 90 天 OOS）</h2>
    <table>
      <thead><tr><th>方案</th><th>总笔数</th><th>胜率</th><th>总净 R</th><th>笔均 R</th><th>PF</th><th>前 90 天 (IS)</th><th>后 90 天 (OOS)</th><th>1% 稳健 (10000U)</th><th>5% 激进 (10000U)</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>

  <div class="section">
    <h2>二、核心拆解：为什么「破位追进」全亏，而「突破回踩」全正？（取自全组合分模型账本）</h2>
    <table>
      <thead><tr><th>子模型</th><th>笔数</th><th>胜 / 负</th><th>胜率</th><th>总净 R</th><th>笔均净 R</th><th>盈亏比因子</th></tr></thead>
      <tbody>${subRows}</tbody>
    </table>
  </div>
</div>
</body>
</html>`;

fs.writeFileSync(path.join(WORK_DIR, 'ab_180d.html'), html);
console.log('Generated ab_180d.html');
