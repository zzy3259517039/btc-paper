import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildJournalArtifacts } from './build_journal.mjs';

const WORK_DIR = path.dirname(fileURLToPath(import.meta.url));
const d30 = JSON.parse(fs.readFileSync(path.join(WORK_DIR, 'data/backtest_v3_result.json'), 'utf8'));
const d31 = JSON.parse(fs.readFileSync(path.join(WORK_DIR, 'data/backtest_v31_highwr_result.json'), 'utf8'));
const d40 = JSON.parse(fs.readFileSync(path.join(WORK_DIR, 'data/backtest_v4_result.json'), 'utf8'));
const d50Path = path.join(WORK_DIR, 'data/backtest_v5_result.json');
const d50 = fs.existsSync(d50Path) ? JSON.parse(fs.readFileSync(d50Path, 'utf8')) : null;
const d60Path = path.join(WORK_DIR, 'data/backtest_v6_result.json');
const d60 = fs.existsSync(d60Path) ? JSON.parse(fs.readFileSync(d60Path, 'utf8')) : null;
const d61Path = path.join(WORK_DIR, 'data/backtest_v61_result.json');
const d61 = fs.existsSync(d61Path) ? JSON.parse(fs.readFileSync(d61Path, 'utf8')) : null;
const d62Path = path.join(WORK_DIR, 'data/backtest_v62_result.json');
const d62 = fs.existsSync(d62Path) ? JSON.parse(fs.readFileSync(d62Path, 'utf8')) : null;
const d63Path = path.join(WORK_DIR, 'data/backtest_v63_result.json');
const d63 = fs.existsSync(d63Path) ? JSON.parse(fs.readFileSync(d63Path, 'utf8')) : null;
const d64Path = path.join(WORK_DIR, 'data/backtest_v64_result.json');
const d64 = fs.existsSync(d64Path) ? JSON.parse(fs.readFileSync(d64Path, 'utf8')) : null;
const d77Path = path.join(WORK_DIR, 'data/backtest_v77_result.json');
const d77 = fs.existsSync(d77Path) ? JSON.parse(fs.readFileSync(d77Path, 'utf8')) : null;
const d79Path = path.join(WORK_DIR, 'data/backtest_v79_result.json');
const d79 = fs.existsSync(d79Path) ? JSON.parse(fs.readFileSync(d79Path, 'utf8')) : null;
const d80Path = path.join(WORK_DIR, 'data/backtest_v80_result.json');
const d80 = fs.existsSync(d80Path) ? JSON.parse(fs.readFileSync(d80Path, 'utf8')) : null;
const d82Path = path.join(WORK_DIR, 'data/backtest_v82_result.json');
const d82 = fs.existsSync(d82Path) ? JSON.parse(fs.readFileSync(d82Path, 'utf8')) : null;
const d83Path = path.join(WORK_DIR, 'data/backtest_v83_result.json');
const d83 = fs.existsSync(d83Path) ? JSON.parse(fs.readFileSync(d83Path, 'utf8')) : null;
const livePath = path.join(WORK_DIR, 'data/paper_live_state.json');
const live = fs.existsSync(livePath) ? JSON.parse(fs.readFileSync(livePath, 'utf8')) : null;

function buildSvg(c10, c15, c20, c15s, isV77 = false) {
  const W = 880, H = 290, padL = 68, padR = 24, padT = 22, padB = 34;
  const all = [...c10.curve, ...c15.curve, ...c20.curve, ...c15s.curve].map(p => p.equity);
  const minY = Math.min(9000, ...all) * 0.96;
  const maxY = Math.max(15000, ...all) * 1.04;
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
    <path d="${toPath(c15s.curve)}" fill="none" stroke="#94a3b8" stroke-width="1.6" stroke-dasharray="5 3"/>
    <path d="${toPath(c20.curve)}" fill="none" stroke="#f97316" stroke-width="1.9" opacity="0.88"/>
    <path d="${toPath(c15.curve)}" fill="none" stroke="#38bdf8" stroke-width="2.6"/>
    <path d="${toPath(c10.curve)}" fill="none" stroke="#22c55e" stroke-width="2.1"/>
    <text x="${padL + 10}" y="36" fill="#22c55e" font-size="12">● ${isV77 ? '稳健档 (1.20% 基础风险)' : '稳健三轨 (1.0% / 1.0% / 0.6%)'}：${c10.finalEquity}U (+${c10.returnPct}% | DD ${c10.maxDrawdownPct}%)</text>
    <text x="${padL + 10}" y="54" fill="#38bdf8" font-size="12">● ${isV77 ? '旗舰主档 (1.45% · 净≤3.5x/总≤4.5x)' : '推荐进阶三轨 (1.5% / 1.5% / 0.9%，并发 ≤ 3.9%)'}：${c15.finalEquity}U (+${c15.returnPct}% | DD ${c15.maxDrawdownPct}%)</text>
    <text x="${padL + 10}" y="72" fill="#f97316" font-size="12">● ${isV77 ? '进取档 (1.50% 基础风险)' : '进取三轨 (2.0% / 2.0% / 1.2%)'}：${c20.finalEquity}U (+${c20.returnPct}% | DD ${c20.maxDrawdownPct}%)</text>
    <text x="${padL + 10}" y="90" fill="#94a3b8" font-size="11.5">--- 压力测试：${isV77 ? '旗舰主档 1.45%' : '进阶三轨'} @0.20% 高成本：${c15s.finalEquity}U (+${c15s.returnPct}% | DD ${c15s.maxDrawdownPct}%)</text>
  </svg>`;
}

const badgeCls = t => (t || '').includes('滚仓') ? 'tpyr' : (t === '4h周高低突破轨' ? 'twhl' : (t === '4h非对称ATR轨' ? 'tatr' : (t === '2h回踩BPB轨' ? 'tbpb' : (t === '4h宏观CTA' ? 'tcta' : (t === '4h震荡轨' ? 't4h' : (t === '2h波段轨' ? 't2h' : (t === '1h主轨' ? 't1h' : 't30')))))));

function renderPanel(d, id, bannerHtml, maxLText) {
  const isV77 = id === 'panel-v77' || id === 'panel-v79' || id === 'panel-v80' || id === 'panel-v82' || id === 'panel-v83';
  const liveHtml = d.livePositions.length
    ? d.livePositions.map(p => {
        const riskUsd = Math.round(150 * p.riskWeight);
        const notional = Math.round(riskUsd / (p.stopPct / 100));
        const lev = (notional / 10000).toFixed(2);
        return `<div style="margin-bottom:6px;">
          <span class="badge ${badgeCls(p.track)}">${p.track}</span>
          <strong class="${p.dir === 'LONG' ? 'green' : 'red'}">${p.dir} @ ${p.entryPrice}</strong>
          ｜ 止损 ${p.stopPrice} (${p.stopPct}%) ｜ 浮盈 <strong>${p.unrealizedR}R</strong>${p.partialTaken ? ' <span class="badge t2h">已0.8R平半</span>' : ''}
          <div style="font-size:11.5px;color:#94a3b8;">按 10,000U 推荐进阶档：风控 ${riskUsd}U → 开仓约 ${notional}U（有效杠杆 ${lev}x）</div>
        </div>`;
      }).join('')
    : `<div class="big blue">三轨均空仓等待（最新价 ${d.latestPrice}）</div>`;

  const rows = d.recentTrades.map(t => `<tr>
    <td><span class="badge ${badgeCls(t.track)}">${t.track}</span></td>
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

  return `<div id="${id}" class="panel">
    <div class="ok">${bannerHtml}</div>
    <div class="grid">
      <div class="card" style="grid-column:span 2;">
        <h3>当前三轨模拟持仓状态 (${d.scanTimeBjt} ｜ 最新价 ${d.latestPrice})</h3>
        ${liveHtml}
      </div>
      <div class="card">
        <h3>胜率 / 最大连亏 / PF</h3>
        <div class="big gold">${d.overall.winRate}% <span style="font-size:14px;color:var(--muted);font-weight:500;">/ 连亏≤${maxLText}笔</span></div>
        <div style="font-size:12px;color:var(--muted);margin-top:6px;">加权净 R：+${d.overall.weightedR}R ｜ PF ${d.overall.pf}</div>
        <div style="font-size:11.5px;color:#94a3b8;margin-top:2px;">0.20% 高成本压力测试：+${d.overall.stressWeightedR}R</div>
      </div>
      <div class="card">
        <h3>${id === 'panel-v83' ? '八轨新擂主 v8.3-D1CloseBias (1.45% · 540天17.15x / 5年76.74x · 插针26.5%)' : id === 'panel-v82' ? '八轨旗舰 v8.2-WeeklyHL (1.45% · 540天16.7x / 5年73.0x · 插针26.8%)' : id === 'panel-v80' ? '六轨旗舰 v8.0-BPB (1.45% · +YTC BPB 2H · 5年61.8x/插针29.7%)' : id === 'panel-v79' ? '旗舰冠军 v7.9 (1.45% · EMA20窟窿锁利 · 净≤3.5x/总≤4.5x)' : isV77 ? '旗舰稳健档 J7 (1.45% · 净≤3.5x/总≤4.5x)' : '推荐进阶三轨 (1.5%/1.5%/0.9%)'}</h3>
        <div class="big blue">${d.curves.c15.finalEquity} U</div>
        <div style="font-size:12px;color:var(--muted);margin-top:6px;">540 天收益：+${d.curves.c15.returnPct}% ｜ 最大回撤：${d.curves.c15.maxDrawdownPct}%</div>
        <div style="font-size:11.5px;color:#94a3b8;margin-top:2px;">${isV77 ? `30m插针DD ${d.curves.c15.maxDrawdownWickPct}% ｜ 1.50%进取档 ${d.curves.c20.finalEquity} U` : `并发极值止损 3.9% ≤ 5% ｜ 进取档 ${d.curves.c20.finalEquity} U`}</div>
      </div>
    </div>

    <div class="section">
      <h2>一、10,000 USDT 540 天${(id === 'panel-v83' || id === 'panel-v82') ? '八轨六引擎+滚仓' : id === 'panel-v80' ? '六轨四引擎+滚仓' : isV77 ? '五轨三引擎+滚仓' : '三轨'}资金曲线（含 0.20% 高成本压力测试虚线）</h2>
      ${buildSvg(d.curves.c10, d.curves.c15, d.curves.c20, d.curves.c15Stress, isV77)}
    </div>

    <div class="section">
      <h2>二、三轨分账与三阶段独立盲测检验</h2>
      <table>
        <thead><tr><th>轨道 / 阶段</th><th>规则摘要</th><th>笔数</th><th>胜 / 负</th><th>胜率</th><th>加权净 R (0.14%)</th><th>高成本压力 (0.20%)</th><th>PF</th></tr></thead>
        <tbody>
          <tr><td><span class="badge t2h">2h 大波段轨</span></td><td>4h EMA52 + 2h BOS + K动 + 2h EMA52 跟踪 (1.0×)</td><td>${d.track2h.count}</td><td>${d.track2h.wins}/${d.track2h.losses}</td><td>${d.track2h.winRate}%</td><td class="green"><strong>+${d.track2h.weightedR}R</strong></td><td class="green">+${d.track2h.stressWeightedR}R</td><td>${d.track2h.pf}</td></tr>
          <tr><td><span class="badge t1h">1h 主波段轨</span></td><td>4h EMA52 + 1h BOS + 零轴过滤 + 1h EMA60 跟踪 (1.0×)</td><td>${d.track1h.count}</td><td>${d.track1h.wins}/${d.track1h.losses}</td><td>${d.track1h.winRate}%</td><td class="green"><strong>+${d.track1h.weightedR}R</strong></td><td class="green">+${d.track1h.stressWeightedR}R</td><td>${d.track1h.pf}</td></tr>
          <tr><td><span class="badge t30">30m 中短轨</span></td><td>4h+1h EMA52 + 30m BOS + 零轴过滤 + 30m EMA60 跟踪 (0.6×)</td><td>${d.track30m.count}</td><td>${d.track30m.wins}/${d.track30m.losses}</td><td>${d.track30m.winRate}%</td><td class="green"><strong>+${d.track30m.weightedR}R</strong></td><td class="green">+${d.track30m.stressWeightedR}R</td><td>${d.track30m.pf}</td></tr>
          ${d.track4hHub ? `<tr><td><span class="badge t4h">4h 缠论震荡轨</span></td><td>4h 均线缠绕(≤1.5ATR) + 20根箱体扫损收回 + 0.5ATR防二探 + 2R止盈 (0.8×, 7×24)</td><td>${d.track4hHub.count}</td><td>${d.track4hHub.wins}/${d.track4hHub.losses}</td><td>${d.track4hHub.winRate}%</td><td class="green"><strong>+${d.track4hHub.weightedR}R</strong></td><td class="green">+${d.track4hHub.stressWeightedR}R</td><td>${d.track4hHub.pf}</td></tr>` : ''}
          ${d.track4hCta ? `<tr><td><span class="badge tcta">4h 宏观CTA轨</span></td><td>4h Donchian 80根突破 + 3ATR止损 + ≥2R切20根锁利 + 放量加权 + ≥1.5R滚仓 (0.8×, 7×24)</td><td>${d.track4hCta.count}</td><td>${d.track4hCta.wins}/${d.track4hCta.losses}</td><td>${d.track4hCta.winRate}%</td><td class="green"><strong>+${d.track4hCta.weightedR}R</strong></td><td class="green">+${d.track4hCta.stressWeightedR}R</td><td>${d.track4hCta.pf}</td></tr>` : ''}
          ${d.track2hBpb ? `<tr><td><span class="badge tbpb">2h 回踩BPB轨</span></td><td>YTC 突破→回踩不破箱体→二次突破(2h空仓且净杠杆≤0.5x补位, 0.35×, 5年独立PF 1.99)</td><td>${d.track2hBpb.count}</td><td>${d.track2hBpb.wins}/${d.track2hBpb.losses}</td><td>${d.track2hBpb.winRate}%</td><td class="${d.track2hBpb.weightedR >= 0 ? 'green' : 'red'}"><strong>${d.track2hBpb.weightedR >= 0 ? '+' : ''}${d.track2hBpb.weightedR}R</strong></td><td class="${d.track2hBpb.stressWeightedR >= 0 ? 'green' : 'red'}">${d.track2hBpb.stressWeightedR >= 0 ? '+' : ''}${d.track2hBpb.stressWeightedR}R</td><td>${d.track2hBpb.pf}</td></tr>` : ''}
          ${d.track4hAtr ? `<tr><td><span class="badge tatr">4h 非对称ATR轨</span></td><td>SMA200+4.0/-2.5 ATR 突破 + 3ATR止损 + 次棒BE@1.5R + 60棒定时平仓(CTA空仓且净杠杆≤0.5x补位, 0.40×)</td><td>${d.track4hAtr.count}</td><td>${d.track4hAtr.wins}/${d.track4hAtr.losses}</td><td>${d.track4hAtr.winRate}%</td><td class="${d.track4hAtr.weightedR >= 0 ? 'green' : 'red'}"><strong>${d.track4hAtr.weightedR >= 0 ? '+' : ''}${d.track4hAtr.weightedR}R</strong></td><td class="${d.track4hAtr.stressWeightedR >= 0 ? 'green' : 'red'}">${d.track4hAtr.stressWeightedR >= 0 ? '+' : ''}${d.track4hAtr.stressWeightedR}R</td><td>${d.track4hAtr.pf}</td></tr>` : ''}
          ${d.track4hWhl ? `<tr><td><span class="badge twhl">4h 周高低突破轨</span></td><td>上周 UTC 高低点突破 + SMA200顺势 + 2.5ATR止损 + 次棒BE@1.5R + 42棒定时平仓(CTA&amp;ATR空仓补位, 0.30×)</td><td>${d.track4hWhl.count}</td><td>${d.track4hWhl.wins}/${d.track4hWhl.losses}</td><td>${d.track4hWhl.winRate}%</td><td class="${d.track4hWhl.weightedR >= 0 ? 'green' : 'red'}"><strong>${d.track4hWhl.weightedR >= 0 ? '+' : ''}${d.track4hWhl.weightedR}R</strong></td><td class="${d.track4hWhl.stressWeightedR >= 0 ? 'green' : 'red'}">${d.track4hWhl.stressWeightedR >= 0 ? '+' : ''}${d.track4hWhl.stressWeightedR}R</td><td>${d.track4hWhl.pf}</td></tr>` : ''}
          ${d.trackPyramid ? `<tr><td><span class="badge tpyr">金字塔滚仓子单</span></td><td>肥宅/比特皇浮盈滚仓(+0.5x，子单独立止损在母单成本，不动母单止损)</td><td>${d.trackPyramid.count}</td><td>${d.trackPyramid.wins}/${d.trackPyramid.losses}</td><td>${d.trackPyramid.winRate}%</td><td class="green"><strong>+${d.trackPyramid.weightedR}R</strong></td><td class="green">+${d.trackPyramid.stressWeightedR}R</td><td>${d.trackPyramid.pf}</td></tr>` : ''}
          <tr><td><strong>Era 1（盲测 1）</strong></td><td>${d.eraLabels.era1}</td><td>${d.eras.era1.count}</td><td>${d.eras.era1.wins}/${d.eras.era1.losses}</td><td>${d.eras.era1.winRate}%</td><td class="green"><strong>+${d.eras.era1.weightedR}R</strong></td><td class="green">+${d.eras.era1.stressWeightedR}R</td><td>${d.eras.era1.pf}</td></tr>
          <tr><td><strong>Era 2（盲测 2）</strong></td><td>${d.eraLabels.era2}</td><td>${d.eras.era2.count}</td><td>${d.eras.era2.wins}/${d.eras.era2.losses}</td><td>${d.eras.era2.winRate}%</td><td class="green"><strong>+${d.eras.era2.weightedR}R</strong></td><td class="green">+${d.eras.era2.stressWeightedR}R</td><td>${d.eras.era2.pf}</td></tr>
          <tr><td><strong>Era 3（近半年）</strong></td><td>${d.eraLabels.era3}</td><td>${d.eras.era3.count}</td><td>${d.eras.era3.wins}/${d.eras.era3.losses}</td><td>${d.eras.era3.winRate}%</td><td class="green"><strong>+${d.eras.era3.weightedR}R</strong></td><td class="green">+${d.eras.era3.stressWeightedR}R</td><td>${d.eras.era3.pf}</td></tr>
        </tbody>
      </table>
    </div>

    <div class="section">
      <h2>三、最近 40 笔交易明细（按推荐进阶三轨 1.5%/1.5%/0.9% 口径）</h2>
      <table>
        <thead><tr><th>轨道</th><th>方向</th><th>入场时间</th><th>出场时间</th><th>入场价</th><th>结构止损</th><th>开仓规模 / 有效杠杆</th><th>出场价</th><th>净 R</th><th>退出方式</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </div>`;
}

const b30Text = `<strong>v3.0 高收益趋势版（原版保留）：</strong>纯顺势长尾打法，540 天 <strong>${d30.overall.count} 笔</strong>，加权净 <strong>+${d30.overall.weightedR}R</strong>（PF ${d30.overall.pf}），进阶档 <strong>${d30.curves.c15.finalEquity} U (+${d30.curves.c15.returnPct}%)</strong>。特点：收益高，但胜率 ${d30.overall.winRate}%、需扛住连续止损。`;
const b31Text = `<strong>v3.1 高胜率舒适版（防追高 ≤2.5ATR + 0.8R 先落袋 50%）：</strong>专为降低心态压力设计，胜率跃升至 <strong>${d31.overall.winRate}%</strong>、最大连亏腰斩至 <strong>${d31.overall.maxConsecLoss} 笔</strong>、进阶档回撤骤降至 <strong>${d31.curves.c15.maxDrawdownPct}%</strong>（收益 +${d31.curves.c15.returnPct}%），且全部 3 个半年盲测与 0.20% 高成本测试均稳健为正！`;
const b40Text = `<strong>v4.0 四法深度融合版（K动+Brooks+缠论+SMC 4h溢价折价区）：</strong>540 天砍掉 45% 追高杀跌垃圾单（仅 <strong>${d40.overall.count} 笔</strong>），<strong>PF 跃升至 ${d40.overall.pf}</strong>、最大连亏腰斩至 <strong>${d40.overall.maxConsecLoss} 笔</strong>、加权净 <strong>+${d40.overall.weightedR}R</strong>（@0.20% 高成本仍有 +${d40.overall.stressWeightedR}R），进阶档 <strong>${d40.curves.c15.finalEquity} U (+${d40.curves.c15.returnPct}%)</strong> 而最大回撤暴降至 <strong>${d40.curves.c15.maxDrawdownPct}%</strong>！`;
const b50Text = d50 ? `<strong>v5.0 趋势锁利+防黑天鹅版（4h EMA24/52趋势排列 + 30m顺日线 + ≥2.5R切EMA24锁利 + 防黑天鹅：单日亏4%熔断24h &amp; 三轨总杠杆硬帽≤2.0x）：</strong>540 天精选 <strong>${d50.overall.count} 笔</strong>，胜率 <strong>${d50.overall.winRate}%</strong>，<strong>PF 突破 ${d50.overall.pf}</strong>，0.20% 高压测试高达 <strong>${d50.curves.c15Stress.finalEquity} U</strong>，进阶档 <strong>${d50.curves.c15.finalEquity} U (+${d50.curves.c15.returnPct}%)</strong> 且最大回撤暴降至 <strong>${d50.curves.c15.maxDrawdownPct}%</strong>（总杠杆锁死 ≤2.0x，彻底杜绝黑天鹅爆仓）！` : '';
const b60Text = d60 ? `<strong>🔥 v6.0 终极融合版（v5.0 基底 + 米坨子K动双确认分级 1.3x/1.0x/0.65x + Brooks PA信号K实体饱满度 1.1x/0.9x + SMC扫流动性Sweep→BOS加权 1.2x/0.95x + 防黑天鹅双盾）：</strong>540 天精选 <strong>${d60.overall.count} 笔</strong>，胜率 <strong>${d60.overall.winRate}%</strong>，<strong>PF 跃升至 ${d60.overall.pf}</strong>，0.20% 高压测试高达 <strong>${d60.curves.c15Stress.finalEquity} U</strong>，进阶档 <strong>${d60.curves.c15.finalEquity} U (+${d60.curves.c15.returnPct}%)</strong> 且最大回撤再降至 <strong>${d60.curves.c15.maxDrawdownPct}%</strong>（1.0%/1.5%/2.0% 全三档通杀 v5.0）！` : '';
const b61Text = d61 ? `<strong>💎 v6.1 趋势进化版（v6.0 基底 + 趋势浪子精华①：离EMA52 &gt;3.5ATR 防追高否决 + 精华②：浮盈≥1.2R 反向放量饱满实体砸穿EMA24 小转大急刹锁利）：</strong>540 天精选 <strong>${d61.overall.count} 笔</strong>，胜率 <strong>${d61.overall.winRate}%</strong>，<strong>PF 再破新高至 ${d61.overall.pf}</strong>，0.20% 高压测试跃升至 <strong>${d61.curves.c15Stress.finalEquity} U</strong>，进阶档 <strong>${d61.curves.c15.finalEquity} U (+${d61.curves.c15.returnPct}%)</strong> 且最大回撤再降至 <strong>${d61.curves.c15.maxDrawdownPct}%</strong>（收益/胜率/PF/回撤/高压全维通杀 v6.0）！` : '';
const b62Text = d62 ? `<strong>🏆 v6.2 机构流波版（v6.1 基底 + 加密永续周末流动性悖论 UTC周六/日禁开新仓 + Concretum CTA 逆波动率连续缩放 0.75x~1.25x）：</strong>540 天精选 <strong>${d62.overall.count} 笔</strong>，胜率跃升至 <strong>${d62.overall.winRate}%</strong>，<strong>PF 飙破 ${d62.overall.pf}</strong>，0.20% 高压测试高达 <strong>${d62.curves.c15Stress.finalEquity} U</strong>，进阶档逼近 5 倍达 <strong>${d62.curves.c15.finalEquity} U (+${d62.curves.c15.returnPct}%)</strong> 且最大回撤创历史新低 <strong>${d62.curves.c15.maxDrawdownPct}%</strong>（5年完整牛熊亦同步暴增至 +174%、回撤狂降 21%）！` : '';
const b63Text = d63 ? `<strong>🚀 v6.3 双引擎全天候版（v6.2 趋势3轨 + 4h缠论中枢震荡扫损回归轨 7×24 权重0.8）：</strong>540 天共 <strong>${d63.overall.count} 笔</strong>，胜率 <strong>${d63.overall.winRate}%</strong>，PF <strong>${d63.overall.pf}</strong>，进阶档突破 5 倍达 <strong>${d63.curves.c15.finalEquity} U (+${d63.curves.c15.returnPct}%)</strong>（0.20% 压力测试 <strong>${d63.curves.c15Stress.finalEquity} U</strong>），且 5 年完整牛熊净值跃升至近 4 倍（+296%）、5 年最大回撤由 46.0% 狂降至 <strong>32.9%</strong>！` : '';
const b64Text = d64 ? `<strong>🎯 v6.4 精控双引擎版（v6.3 基底 + 趋势三轨止损硬帽 ≤2.5%，过滤宽止损追高单）：</strong>540 天精选 <strong>${d64.overall.count} 笔</strong>，胜率跃升至 <strong>${d64.overall.winRate}%</strong>，PF <strong>${d64.overall.pf}</strong>，进阶档再破新高 <strong>${d64.curves.c15.finalEquity} U (+${d64.curves.c15.returnPct}%)</strong>、回撤再降至 <strong>${d64.curves.c15.maxDrawdownPct}%</strong>（0.20% 压力测试破 5 万达 <strong>${d64.curves.c15Stress.finalEquity} U</strong>）；5 年严审飙至 <strong>+530.1%</strong>（30m MTM 回撤 30.8%，2022–2025 四年翻正至 +39.9%）！` : '';
const b77Text = d77 ? `<strong>👑 v7.7 全天候机构量化旗舰版 (J7 · 1.45% 单笔风险 · 净≤3.5x/总≤4.5x · 5轨三引擎 + Parkinson极值波动 + BB-KC/ER14/TSMOM/NR7/GH90/Minervini缩量 + 4h SFP双门禁 + 连亏≥3降速)：</strong>540 天共 <strong>${d77.overall.count} 笔</strong>（含 ${d77.trackPyramid ? d77.trackPyramid.count : 0} 笔滚仓），<strong>PF ${d77.overall.pf}</strong>，旗舰 1.45% 档高达 <strong>${d77.curves.c15.finalEquity} U (+${d77.curves.c15.returnPct}%)</strong>，平仓 DD 压降至 <strong>${d77.curves.c15.maxDrawdownPct}%</strong>（0.20% 压力测试 <strong>${d77.curves.c15Stress.finalEquity} U</strong>）；5 年严审高达 <strong>+4,853%（49.53 倍）</strong>，50 组滚动 365 天历史性达成 <strong>50/50 (100% 全正，最差 +2%)</strong>，最低保证金率 26% 零强平！` : '';
const b79Text = d79 ? `<strong>🏆 v7.9 全天候机构量化总冠军 (1.45% 单笔风险 · v7.8 全栈 + 趋势3轨「EMA20 均线窟窿」主动锁利退出 · 零杠杆膨胀)：</strong>540 天共 <strong>${d79.overall.count} 笔</strong>（胜率 ${d79.overall.winRate}% · 含 ${d79.trackPyramid ? d79.trackPyramid.count : 0} 笔滚仓），<strong>PF ${d79.overall.pf}</strong>，旗舰 1.45% 档高达 <strong>${d79.curves.c15.finalEquity} U (+${d79.curves.c15.returnPct}%)</strong>，平仓 DD <strong>${d79.curves.c15.maxDrawdownPct}%</strong>（0.20% 压力测试 <strong>${d79.curves.c15Stress.finalEquity} U</strong>）；5 年完整牛熊逼近 59 倍达 <strong>+5,786%（58.86 倍）</strong>、平仓 DD 压降至 <strong>25.7%</strong>，砍掉 25% 浮盈倒亏单，连续 5 年全面超越 v7.8 且 50 组滚动 365 天保持 <strong>50/50 (100% 全正，最差 +5%)</strong>！` : '';
const b80Text = d80 ? `<strong>⚡ v8.0-BPB 六轨全天候旗舰版 (1.45% 单笔风险 · v7.9 五轨 + 第 6 轨 YTC BPB 2H 空窗顺势回调补位 · 5年首破61.8倍 / 30m插针DD首破30%)：</strong>540 天共 <strong>${d80.overall.count} 笔</strong>（胜率 ${d80.overall.winRate}%），<strong>PF ${d80.overall.pf}</strong>，旗舰 1.45% 档 <strong>${d80.curves.c15.finalEquity} U (+${d80.curves.c15.returnPct}%)</strong>，平仓 DD <strong>${d80.curves.c15.maxDrawdownPct}%</strong>（0.20% 压力 <strong>${d80.curves.c15Stress.finalEquity} U</strong>）；5 年完整牛熊首次突破 60 倍达 <strong>+6,080%（61.80 倍）</strong>、平仓 DD 降至 <strong>24.6%</strong>、30m 插针 DD 首次跌破 30% 至 <strong>29.7%</strong>，2022–2025 四年跃升至 <strong>+487%</strong>，50 组滚动 365 天 <strong>50/50 (100% 全正，最差 +7%)</strong>！` : '';
const b82Text = d82 ? `<strong>🌟 v8.2-WeeklyHL 八轨全天候总擂主 (1.45% 单笔风险 · v8.0 六轨 + 第7轨 4H非对称ATR + 第8轨 4H周高低突破 · 严苛次棒BE · 连续26轮守擂不败)：</strong>540 天共 <strong>${d82.overall.count} 笔</strong>（胜率 ${d82.overall.winRate}%），<strong>PF ${d82.overall.pf}</strong>，旗舰 1.45% 档飙至 <strong>${d82.curves.c15.finalEquity} U (+${d82.curves.c15.returnPct}% / 16.70x)</strong>，平仓 DD 压降至 <strong>${d82.curves.c15.maxDrawdownPct}%</strong>、30m 插针 DD <strong>${d82.curves.c15.maxDrawdownWickPct}%</strong>（0.20% 压力 <strong>${d82.curves.c15Stress.finalEquity} U</strong>）；5 年完整牛熊狂飙至 <strong>+7,201%（73.01 倍）</strong>、平仓 DD <strong>21.1%</strong>、30m 插针 DD 压至 <strong>26.8%</strong>，5 年全正（2022:+26% | 2023:+121% | 2024:+70% | 2025:+31% | 2026:+1,051%），50 组滚动 365 天 <strong>50/50 (100% 全正，最差 +4%)</strong>！` : '';
const auditPath=path.join(WORK_DIR,'data/backtest_v83_audit.json')
const audit=fs.existsSync(auditPath)?JSON.parse(fs.readFileSync(auditPath,'utf8')):null
const b83Text = d83 ? `<strong>🔱 v8.3-D1CloseBias 八轨总擂主 (1.45% · v8.2 八轨 + 趋势3轨 1D 收盘破前日高低偏向 0.75x 纯刹车 · 11/11 宽高原)：</strong>540 天共 <strong>${d83.overall.count} 笔</strong>（胜率 ${d83.overall.winRate}%），<strong>PF ${d83.overall.pf}</strong>，1.45% 档 <strong>${d83.curves.c15.finalEquity} U (+${d83.curves.c15.returnPct}% / 17.15x)</strong>，5 年 <strong>+7,574%（76.74x）</strong>；与第 13 版严审修正版 <strong>v8.3-Audit</strong> 同台前瞻对照！` : '';
const compare={audit185:'🔥 现役第13版 1.85%+legacySize+精确部分减仓',stress185:'成本压力 1.85%+精确部分减仓',fullTrim185:'旧版 1.85%+整单强平',fullTrimStress185:'成本压力 旧版整单强平',legacySize:'标准风险 1.45%+legacySize',audit:'默认基准 1.45%',stress:'成本压力 1.45%',risk06:'保守对照 0.60%',stress06:'成本压力 0.60%'}
const review=audit?.['5y']?.groups
const replay=review?'<details><summary>五年复盘 · 浮盈达到 1R 后发生了什么？</summary><p>仅统计已平仓交易，按30分钟收盘扣费观察，不推断盘中最高浮盈。R 为每笔初始止损距离对应的金额。</p><table><tr><th>轨道</th><th>已平仓</th><th>曾达 1R</th><th>最终净亏损</th></tr>'+Object.entries(review).map(([k,g])=>'<tr><td>'+k+'</td><td>'+g.closed+'</td><td>'+g.reached1R+'</td><td>'+g.lostAfter1R+'</td></tr>').join('')+'</table><p>复盘顺序：主级别与最大有效次级别 → 动能预警 → 预标摆动位、收盘破位及跟进 → 第一障碍与退出。现有自动轨道没有实现完整的手工背离模型，B类单独研究。</p></details>':''
const auditView=audit?'<section id="panel-v83Audit" class="panel section"><h2>🛡️ 第 13 版 · v8.3-Audit 严审进取版（1.85% + legacySize + 精确部分减仓 · 次棒开盘 · 同棒先止损 · 实市值杠杆≤4.5x）</h2><p>BTCUSDT 永续 · 模拟研究 · 现役配置 <strong>1.85% + legacySize 滚仓 + 精确部分减仓（不开保本）</strong> · 540D <strong>+1,672% (17.72x)</strong> / DD <strong>24.86%</strong> ｜ 5Y <strong>+8,329% (84.29x)</strong> / DD <strong>27.54%</strong>（高压含资金费 540D +1,228% / 5Y +3,656%）</p><table><tr><th>样本</th><th>对照方案</th><th>净值 U</th><th>收益</th><th>浮动回撤</th><th>最差365天</th><th>平仓</th></tr>'+audit.rows.filter(x=>compare[x.name]&&(x.period==='5y'||['audit185','stress185','audit','stress'].includes(x.name))).map(x=>'<tr><td>'+x.period+'</td><td>'+compare[x.name]+'</td><td>'+x.nav+'</td><td>'+x.ret+'%</td><td>'+x.dd+'%</td><td>'+x.worst365+'%</td><td>'+x.n+'</td></tr>').join('')+'</table><p>标准单边 7bp，未计资金费。压力单边 10bp，每8小时双向假设支出 1bp。收盘超限在次棒开盘优先减滚仓子单。已作为独立第 13 账户接入实时前瞻实战。</p>'+replay+'</section>':''


function buildLiveChallengeHtml(lv) {
  if (!lv) return '';
  const remMs = Math.max(0, lv.endTime - lv.lastScanTime);
  const remD = Math.floor(remMs / 86400000);
  const remH = Math.floor((remMs % 86400000) / 3600000);
  const slugId = (verKey, status, track, entryTimeStr) => `${verKey}-${status}-${track}-${(entryTimeStr || '').replace(/[^0-9]/g, '')}`;
  const trackOrder = t => t === '30m短轨' ? 1 : (t === '1h主轨' ? 2 : (t === '2h波段轨' ? 3 : 4));
  const seqMap = new Map();
  const buildSeqFor = (s, verKey) => {
    if (!s) return;
    const all = [
      ...(s.trades || []).map(t => ({ id: slugId(verKey, 'closed', t.track, t.entryTimeStr), entryTimeStr: t.entryTimeStr, track: t.track })),
      ...(s.openPositions || []).map(p => ({ id: slugId(verKey, 'open', p.track, p.entryTimeStr), entryTimeStr: p.entryTimeStr, track: p.track }))
    ];
    all.sort((a, b) => (a.entryTimeStr || '').localeCompare(b.entryTimeStr || '') || (trackOrder(a.track) - trackOrder(b.track)));
    all.forEach((x, i) => seqMap.set(x.id, i + 1));
  };
  const s40 = lv.summary.v40, s50 = lv.summary.v50, s60 = lv.summary.v60, s61 = lv.summary.v61, s62 = lv.summary.v62, s63 = lv.summary.v63, s64 = lv.summary.v64, s77 = lv.summary.v77, s79 = lv.summary.v79, s80 = lv.summary.v80, s82 = lv.summary.v82, s83 = lv.summary.v83, s83Audit = lv.summary.v83Audit;
  buildSeqFor(s40, 'v40'); buildSeqFor(s50, 'v50'); buildSeqFor(s60, 'v60'); buildSeqFor(s61, 'v61'); buildSeqFor(s62, 'v62'); buildSeqFor(s63, 'v63'); buildSeqFor(s64, 'v64'); buildSeqFor(s77, 'v77'); buildSeqFor(s79, 'v79'); buildSeqFor(s80, 'v80'); buildSeqFor(s82, 'v82'); buildSeqFor(s83, 'v83'); buildSeqFor(s83Audit, 'v83Audit');

  const renderPosList = (list, verKey) => list.length ? list.map(p => {
    const tp08 = Number((p.dir === 'LONG' ? p.entry + 0.8 * p.initRisk : p.entry - 0.8 * p.initRisk).toFixed(1));
    const trailStr = p.liveTrail ? `${p.liveTrail.trailLineName} ${p.liveTrail.trailLineVal}${p.liveTrail.lockedProfit ? '(已锁盈)' : ''}` : 'EMA跟踪';
    const pid = slugId(verKey, 'open', p.track, p.entryTimeStr);
    const seqNo = seqMap.get(pid) || '?';
    return `
    <div style="margin-top:6px;padding:7px 9px;background:#0f172a;border-radius:8px;font-size:12px;">
      <div>
        <span class="seq-tag">#${seqNo}</span>
        <span class="badge ${badgeCls(p.track)}">${p.track}</span>
        <strong class="${p.dir === 'LONG' ? 'green' : 'red'}">${p.dir} @ ${p.entry}</strong>
        ｜ 浮盈 <strong id="pos-pnl-${verKey}-${p.track}" class="${p.unrealizedUsd >= 0 ? 'green' : 'red'}">${p.unrealizedUsd >= 0 ? '+' : ''}${p.unrealizedUsd}U (${p.unrealizedR}R)</strong>
        ${p.partialTaken ? '<span class="badge t2h">已0.8R平半</span>' : ''}
        <a href="journal.html#${pid}" style="float:right;color:#38bdf8;text-decoration:none;font-weight:600;">看逻辑→</a>
      </div>
      <div style="margin-top:4px;color:#94a3b8;font-size:11.5px;">
        🛡️ 硬止损 <strong class="red">${p.stop}</strong> (${p.stopPct}%) ｜ 📈 动态止盈 <strong style="color:#fde047;">${trailStr}</strong>${verKey === 'v31' ? ` ｜ 🎯 0.8R半仓 ${p.partialTaken ? p.partialPx + '(已平)' : tp08}` : ''} ｜ 仓位 ${p.notionalUsd}U (${p.effLev}x)
      </div>
    </div>`;
  }).join('') : `<div style="margin-top:6px;font-size:12px;color:#94a3b8;">当前空仓等待实时收盘信号（严守已收盘 K 线触发，不提前抢跑）</div>`;

  const allClosed = [
    ...(s40 ? s40.trades.map(t => ({ ...t, ver: 'v4.0四法融合', verKey: 'v40' })) : []),
    ...(s50 ? s50.trades.map(t => ({ ...t, ver: 'v5.0趋势锁利', verKey: 'v50' })) : []),
    ...(s60 ? s60.trades.map(t => ({ ...t, ver: 'v6.0终极融合', verKey: 'v60' })) : []),
    ...(s61 ? s61.trades.map(t => ({ ...t, ver: 'v6.1趋势进化', verKey: 'v61' })) : []),
    ...(s62 ? s62.trades.map(t => ({ ...t, ver: 'v6.2机构流波', verKey: 'v62' })) : []),
    ...(s63 ? s63.trades.map(t => ({ ...t, ver: 'v6.3双引擎版', verKey: 'v63' })) : []),
    ...(s64 ? s64.trades.map(t => ({ ...t, ver: 'v6.4精控双引擎', verKey: 'v64' })) : []),
    ...(s77 ? s77.trades.map(t => ({ ...t, ver: 'v7.7机构旗舰CTA', verKey: 'v77' })) : []),
    ...(s79 ? s79.trades.map(t => ({ ...t, ver: 'v7.9机构冠军', verKey: 'v79' })) : []),
    ...(s80 ? s80.trades.map(t => ({ ...t, ver: 'v8.0-BPB六轨', verKey: 'v80' })) : []),
    ...(s82 ? s82.trades.map(t => ({ ...t, ver: 'v8.2-WeeklyHL八轨', verKey: 'v82' })) : []),
    ...(s83 ? s83.trades.map(t => ({ ...t, ver: 'v8.3-D1CloseBias八轨', verKey: 'v83' })) : []),
    ...(s83Audit ? s83Audit.trades.map(t => ({ ...t, ver: 'v8.3-Audit修正版', verKey: 'v83Audit' })) : [])
  ].sort((a, b) => (b.exitTimeStr || '').localeCompare(a.exitTimeStr || ''));

  const formatDur = (sStr, eStr) => {
    const s = Date.parse((sStr || '').replace(' ', 'T') + ':00+08:00');
    const e = Date.parse((eStr || '').replace(' ', 'T') + ':00+08:00');
    if (Number.isNaN(s) || Number.isNaN(e) || e < s) return '-';
    const mins = Math.round((e - s) / 60000);
    const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
    return `${d ? d + '天' : ''}${h ? h + '小时' : ''}${m || (!d && !h) ? m + '分' : ''}`;
  };
  const closedHtml = allClosed.length
    ? `<table style="margin-top:12px;"><thead><tr><th>编号</th><th>版本</th><th>轨道</th><th>方向</th><th>入场时间</th><th>出场时间</th><th>持仓时长</th><th>入场→出场</th><th>仓位/杠杆</th><th>净 R</th><th>盈亏 (USDT)</th><th>退出方式</th><th>做单逻辑</th></tr></thead><tbody>` +
      allClosed.map(t => {
        const tid = slugId(t.verKey, 'closed', t.track, t.entryTimeStr);
        const seqNo = seqMap.get(tid) || '?';
        return `<tr><td><span class="seq-tag">#${seqNo}</span></td><td>${t.ver}</td><td><span class="badge ${badgeCls(t.track)}">${t.track}</span></td><td class="${t.dir === 'LONG' ? 'green' : 'red'}"><strong>${t.dir}</strong></td><td>${t.entryTimeStr}</td><td>${t.exitTimeStr}</td><td>${formatDur(t.entryTimeStr, t.exitTimeStr)}</td><td>${t.entryPrice} → ${t.exitPrice}</td><td>${t.notionalUsd}U (${t.effLev}x)</td><td class="${t.netR >= 0 ? 'green' : 'red'}"><strong>${t.netR > 0 ? '+' : ''}${t.netR}R</strong></td><td class="${t.pnlUsd >= 0 ? 'green' : 'red'}"><strong>${t.pnlUsd >= 0 ? '+' : ''}${t.pnlUsd}U</strong></td><td>${t.exitReason}</td><td><a href="journal.html#${tid}" style="color:#38bdf8;text-decoration:none;font-weight:600;white-space:nowrap;">📖 查看详情→</a></td></tr>`;
      }).join('') + `</tbody></table>`
    : `<div style="margin-top:10px;font-size:12.5px;color:#94a3b8;">前瞻挑战运行中，尚无已平仓记录（每 30 分钟自动按币安真实已收盘 K 线推进并永久记账，零事后修改）。</div>`;

  return `<div class="section" style="border:1.5px solid #0284c7;background:linear-gradient(180deg,#10203a 0%,#131c31 100%);">
    <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
      <h2 style="margin:0;border-left-color:#f97316;">🔥 30 天实时前瞻模拟实战战报（v4.0 ~ v8.3-Audit 十三账户各 10,000U 同步运行中 · 严禁实盘下单）</h2>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <a href="journal.html" style="display:inline-block;text-decoration:none;background:#ca8a04;color:#fff;padding:6px 13px;border-radius:8px;font-size:12.5px;font-weight:700;">📖 打开逐笔做单逻辑复盘页 →</a>
        <div style="font-size:12.5px;color:#cbd5e1;">
          周期：<strong>${lv.startTimeStr} ~ ${lv.endTimeStr}</strong>（剩余 <strong>${remD}天 ${remH}小时</strong>）｜ 巡检第 <strong>#${lv.scanCount}</strong> 次 (${lv.lastScanStr})
        </div>
      </div>
    </div>
    <div style="font-size:12.5px;color:#94a3b8;margin-bottom:12px;">
      BTCUSDT 实时价：<strong id="live-btc-price" style="color:#fde047;font-size:15px;">${lv.livePrice}</strong>
      <span id="live-tick-status" style="font-size:11.5px;color:#4ade80;margin-left:4px;">(连接实时行情中...)</span> ｜
      4h 背景：<strong>${lv.marketSnapshot.h4Bias}</strong> (EMA52=${lv.marketSnapshot.h4Ema52}) ｜
      1h 背景：<strong>${lv.marketSnapshot.h1Bias}</strong> (EMA52=${lv.marketSnapshot.h1Ema52}) ｜
      风控档位：${lv.riskProfile}
    </div>
    <div class="grid" style="margin-bottom:8px;">
      ${s40 ? `<div class="card" style="border-color:#eab308;">
        <h3>⚡ v4.0 四法融合版 · 30天实战 (10,000U起)</h3>
        <div id="acc-eq-v40" class="big ${s40.returnPct >= 0 ? 'green' : 'red'}">${s40.totalEquity} U <span style="font-size:14px;">(${s40.returnPct >= 0 ? '+' : ''}${s40.returnPct}%)</span></div>
        <div style="font-size:12px;color:#94a3b8;margin-top:4px;">已实现：${s40.realizedEquity}U ｜ 浮盈：<span id="acc-fl-v40">${s40.floatingUsd >= 0 ? '+' : ''}${s40.floatingUsd}U</span> ｜ 已平：${s40.closedCount}笔 (胜率 ${s40.winRate}%)</div>
        ${renderPosList(s40.openPositions, 'v40')}
      </div>` : ''}
      ${s50 ? `<div class="card" style="border-color:#a855f7;">
        <h3>👑 v5.0 趋势级别+锁利版 · 30天实战 (10,000U起)</h3>
        <div id="acc-eq-v50" class="big ${s50.returnPct >= 0 ? 'green' : 'red'}">${s50.totalEquity} U <span style="font-size:14px;">(${s50.returnPct >= 0 ? '+' : ''}${s50.returnPct}%)</span></div>
        <div style="font-size:12px;color:#94a3b8;margin-top:4px;">已实现：${s50.realizedEquity}U ｜ 浮盈：<span id="acc-fl-v50">${s50.floatingUsd >= 0 ? '+' : ''}${s50.floatingUsd}U</span> ｜ 已平：${s50.closedCount}笔 (胜率 ${s50.winRate}%)</div>
        ${renderPosList(s50.openPositions, 'v50')}
      </div>` : ''}
      ${s60 ? `<div class="card" style="border-color:#f43f5e;">
        <h3>🔥 v6.0 终极融合版 (K动+PA+SMC) · 实时PK (10,000U起)</h3>
        <div id="acc-eq-v60" class="big ${s60.returnPct >= 0 ? 'green' : 'red'}">${s60.totalEquity} U <span style="font-size:14px;">(${s60.returnPct >= 0 ? '+' : ''}${s60.returnPct}%)</span></div>
        <div style="font-size:12px;color:#94a3b8;margin-top:4px;">已实现：${s60.realizedEquity}U ｜ 浮盈：<span id="acc-fl-v60">${s60.floatingUsd >= 0 ? '+' : ''}${s60.floatingUsd}U</span> ｜ 已平：${s60.closedCount}笔 (胜率 ${s60.winRate}%)</div>
        ${renderPosList(s60.openPositions, 'v60')}
      </div>` : ''}
      ${s61 ? `<div class="card" style="border-color:#06b6d4;">
        <h3>💎 v6.1 趋势进化版 (防追高+小转大) · 实时PK (10,000U起)</h3>
        <div id="acc-eq-v61" class="big ${s61.returnPct >= 0 ? 'green' : 'red'}">${s61.totalEquity} U <span style="font-size:14px;">(${s61.returnPct >= 0 ? '+' : ''}${s61.returnPct}%)</span></div>
        <div style="font-size:12px;color:#94a3b8;margin-top:4px;">已实现：${s61.realizedEquity}U ｜ 浮盈：<span id="acc-fl-v61">${s61.floatingUsd >= 0 ? '+' : ''}${s61.floatingUsd}U</span> ｜ 已平：${s61.closedCount}笔 (胜率 ${s61.winRate}%)</div>
        ${renderPosList(s61.openPositions, 'v61')}
      </div>` : ''}
      ${s62 ? `<div class="card" style="border-color:#10b981;">
        <h3>🏆 v6.2 机构流波版 (周末屏蔽+逆波动) · 实时PK (10,000U起)</h3>
        <div id="acc-eq-v62" class="big ${s62.returnPct >= 0 ? 'green' : 'red'}">${s62.totalEquity} U <span style="font-size:14px;">(${s62.returnPct >= 0 ? '+' : ''}${s62.returnPct}%)</span></div>
        <div style="font-size:12px;color:#94a3b8;margin-top:4px;">已实现：${s62.realizedEquity}U ｜ 浮盈：<span id="acc-fl-v62">${s62.floatingUsd >= 0 ? '+' : ''}${s62.floatingUsd}U</span> ｜ 已平：${s62.closedCount}笔 (胜率 ${s62.winRate}%)</div>
        ${renderPosList(s62.openPositions, 'v62')}
      </div>` : ''}
      ${s63 ? `<div class="card" style="border-color:#f97316;">
        <h3>🚀 v6.3 双引擎全天候 (趋势+4h震荡) · 实时PK (10,000U起)</h3>
        <div id="acc-eq-v63" class="big ${s63.returnPct >= 0 ? 'green' : 'red'}">${s63.totalEquity} U <span style="font-size:14px;">(${s63.returnPct >= 0 ? '+' : ''}${s63.returnPct}%)</span></div>
        <div style="font-size:12px;color:#94a3b8;margin-top:4px;">已实现：${s63.realizedEquity}U ｜ 浮盈：<span id="acc-fl-v63">${s63.floatingUsd >= 0 ? '+' : ''}${s63.floatingUsd}U</span> ｜ 已平：${s63.closedCount}笔 (胜率 ${s63.winRate}%)</div>
        ${renderPosList(s63.openPositions, 'v63')}
      </div>` : ''}
      ${s83Audit ? `<div class="card" style="border-color:#a855f7;box-shadow:0 0 0 2px rgba(168,85,247,0.75);">
        <h3>🛡️ 第13版 v8.3-Audit 严审进取版 (1.85%+legacySize+精确部分减仓 · 540D 17.7x / 5Y 84.3x) · 实时PK (10,000U起)</h3>
        <div id="acc-eq-v83Audit" class="big ${s83Audit.returnPct >= 0 ? 'green' : 'red'}">${s83Audit.totalEquity} U <span style="font-size:14px;">(${s83Audit.returnPct >= 0 ? '+' : ''}${s83Audit.returnPct}%)</span></div>
        <div style="font-size:12px;color:#94a3b8;margin-top:4px;">已实现：${s83Audit.realizedEquity}U ｜ 浮盈：<span id="acc-fl-v83Audit">${s83Audit.floatingUsd >= 0 ? '+' : ''}${s83Audit.floatingUsd}U</span> ｜ 已平：${s83Audit.closedCount}笔 (胜率 ${s83Audit.winRate}%)</div>
        ${renderPosList(s83Audit.openPositions, 'v83Audit')}
      </div>` : ''}
      ${s83 ? `<div class="card" style="border-color:#10b981;box-shadow:0 0 0 2px rgba(16,185,129,0.65);">
        <h3>🔱 第12版 v8.3-D1CloseBias 八轨总擂主 (540D 17.15x / 5Y 76.74x) · 实时PK (10,000U起)</h3>
        <div id="acc-eq-v83" class="big ${s83.returnPct >= 0 ? 'green' : 'red'}">${s83.totalEquity} U <span style="font-size:14px;">(${s83.returnPct >= 0 ? '+' : ''}${s83.returnPct}%)</span></div>
        <div style="font-size:12px;color:#94a3b8;margin-top:4px;">已实现：${s83.realizedEquity}U ｜ 浮盈：<span id="acc-fl-v83">${s83.floatingUsd >= 0 ? '+' : ''}${s83.floatingUsd}U</span> ｜ 已平：${s83.closedCount}笔 (胜率 ${s83.winRate}%)</div>
        ${renderPosList(s83.openPositions, 'v83')}
      </div>` : ''}
      ${s82 ? `<div class="card" style="border-color:#22d3ee;box-shadow:0 0 0 1.8px rgba(34,211,238,0.55);">
        <h3>🌟 v8.2-WeeklyHL 八轨总擂主 (540天16.7x / 5年73.0x · 插针26.8%) · 实时PK (10,000U起)</h3>
        <div id="acc-eq-v82" class="big ${s82.returnPct >= 0 ? 'green' : 'red'}">${s82.totalEquity} U <span style="font-size:14px;">(${s82.returnPct >= 0 ? '+' : ''}${s82.returnPct}%)</span></div>
        <div style="font-size:12px;color:#94a3b8;margin-top:4px;">已实现：${s82.realizedEquity}U ｜ 浮盈：<span id="acc-fl-v82">${s82.floatingUsd >= 0 ? '+' : ''}${s82.floatingUsd}U</span> ｜ 已平：${s82.closedCount}笔 (胜率 ${s82.winRate}%)</div>
        ${renderPosList(s82.openPositions, 'v82')}
      </div>` : ''}
      ${s80 ? `<div class="card" style="border-color:#ec4899;box-shadow:0 0 0 1.5px rgba(236,72,153,0.45);">
        <h3>⚡ v8.0-BPB 六轨旗舰 (+YTC BPB·5年61.8x/插针29.7%) · 实时PK (10,000U起)</h3>
        <div id="acc-eq-v80" class="big ${s80.returnPct >= 0 ? 'green' : 'red'}">${s80.totalEquity} U <span style="font-size:14px;">(${s80.returnPct >= 0 ? '+' : ''}${s80.returnPct}%)</span></div>
        <div style="font-size:12px;color:#94a3b8;margin-top:4px;">已实现：${s80.realizedEquity}U ｜ 浮盈：<span id="acc-fl-v80">${s80.floatingUsd >= 0 ? '+' : ''}${s80.floatingUsd}U</span> ｜ 已平：${s80.closedCount}笔 (胜率 ${s80.winRate}%)</div>
        ${renderPosList(s80.openPositions, 'v80')}
      </div>` : ''}
      ${s79 ? `<div class="card" style="border-color:#f59e0b;box-shadow:0 0 0 1.5px rgba(245,158,11,0.45);">
        <h3>🏆 v7.9 全天候机构冠军 (EMA20窟窿·1.45%·50/50全正) · 实时PK (10,000U起)</h3>
        <div id="acc-eq-v79" class="big ${s79.returnPct >= 0 ? 'green' : 'red'}">${s79.totalEquity} U <span style="font-size:14px;">(${s79.returnPct >= 0 ? '+' : ''}${s79.returnPct}%)</span></div>
        <div style="font-size:12px;color:#94a3b8;margin-top:4px;">已实现：${s79.realizedEquity}U ｜ 浮盈：<span id="acc-fl-v79">${s79.floatingUsd >= 0 ? '+' : ''}${s79.floatingUsd}U</span> ｜ 已平：${s79.closedCount}笔 (胜率 ${s79.winRate}%)</div>
        ${renderPosList(s79.openPositions, 'v79')}
      </div>` : ''}
      ${s77 ? `<div class="card" style="border-color:#facc15;box-shadow:0 0 0 1px rgba(250,204,21,0.35);">
        <h3>👑 v7.7 全天候机构旗舰 (1.45%·50/50全正) · 实时PK (10,000U起)</h3>
        <div id="acc-eq-v77" class="big ${s77.returnPct >= 0 ? 'green' : 'red'}">${s77.totalEquity} U <span style="font-size:14px;">(${s77.returnPct >= 0 ? '+' : ''}${s77.returnPct}%)</span></div>
        <div style="font-size:12px;color:#94a3b8;margin-top:4px;">已实现：${s77.realizedEquity}U ｜ 浮盈：<span id="acc-fl-v77">${s77.floatingUsd >= 0 ? '+' : ''}${s77.floatingUsd}U</span> ｜ 已平：${s77.closedCount}笔 (胜率 ${s77.winRate}%)</div>
        ${renderPosList(s77.openPositions, 'v77')}
      </div>` : ''}
      ${s64 ? `<div class="card" style="border-color:#38bdf8;">
        <h3>🎯 v6.4 精控双引擎 (止损≤2.5%+4h震荡) · 实时PK (10,000U起)</h3>
        <div id="acc-eq-v64" class="big ${s64.returnPct >= 0 ? 'green' : 'red'}">${s64.totalEquity} U <span style="font-size:14px;">(${s64.returnPct >= 0 ? '+' : ''}${s64.returnPct}%)</span></div>
        <div style="font-size:12px;color:#94a3b8;margin-top:4px;">已实现：${s64.realizedEquity}U ｜ 浮盈：<span id="acc-fl-v64">${s64.floatingUsd >= 0 ? '+' : ''}${s64.floatingUsd}U</span> ｜ 已平：${s64.closedCount}笔 (胜率 ${s64.winRate}%)</div>
        ${renderPosList(s64.openPositions, 'v64')}
      </div>` : ''}
    </div>
    <script>
      window.__LIVE_ACC__ = ${JSON.stringify({
        v40: s40 ? { realized: s40.realizedEquity, pos: s40.openPositions.map(p => ({ track: p.track, dir: p.dir, entry: p.entry, initRisk: p.initRisk, riskUsd: p.riskUsd, partial: !!p.partialTaken })) } : null,
        v50: s50 ? { realized: s50.realizedEquity, pos: s50.openPositions.map(p => ({ track: p.track, dir: p.dir, entry: p.entry, initRisk: p.initRisk, riskUsd: p.riskUsd, partial: !!p.partialTaken })) } : null,
        v60: s60 ? { realized: s60.realizedEquity, pos: s60.openPositions.map(p => ({ track: p.track, dir: p.dir, entry: p.entry, initRisk: p.initRisk, riskUsd: p.riskUsd, partial: !!p.partialTaken })) } : null,
        v61: s61 ? { realized: s61.realizedEquity, pos: s61.openPositions.map(p => ({ track: p.track, dir: p.dir, entry: p.entry, initRisk: p.initRisk, riskUsd: p.riskUsd, partial: !!p.partialTaken })) } : null,
        v62: s62 ? { realized: s62.realizedEquity, pos: s62.openPositions.map(p => ({ track: p.track, dir: p.dir, entry: p.entry, initRisk: p.initRisk, riskUsd: p.riskUsd, partial: !!p.partialTaken })) } : null,
        v63: s63 ? { realized: s63.realizedEquity, pos: s63.openPositions.map(p => ({ track: p.track, dir: p.dir, entry: p.entry, initRisk: p.initRisk, riskUsd: p.riskUsd, partial: !!p.partialTaken })) } : null,
        v64: s64 ? { realized: s64.realizedEquity, pos: s64.openPositions.map(p => ({ track: p.track, dir: p.dir, entry: p.entry, initRisk: p.initRisk, riskUsd: p.riskUsd, partial: !!p.partialTaken })) } : null,
        v77: s77 ? { realized: s77.realizedEquity, pos: s77.openPositions.map(p => ({ track: p.track, dir: p.dir, entry: p.entry, initRisk: p.initRisk, riskUsd: p.riskUsd, partial: !!p.partialTaken })) } : null,
        v79: s79 ? { realized: s79.realizedEquity, pos: s79.openPositions.map(p => ({ track: p.track, dir: p.dir, entry: p.entry, initRisk: p.initRisk, riskUsd: p.riskUsd, partial: !!p.partialTaken })) } : null,
        v80: s80 ? { realized: s80.realizedEquity, pos: s80.openPositions.map(p => ({ track: p.track, dir: p.dir, entry: p.entry, initRisk: p.initRisk, riskUsd: p.riskUsd, partial: !!p.partialTaken })) } : null,
        v82: s82 ? { realized: s82.realizedEquity, pos: s82.openPositions.map(p => ({ track: p.track, dir: p.dir, entry: p.entry, initRisk: p.initRisk, riskUsd: p.riskUsd, partial: !!p.partialTaken })) } : null,
        v83: s83 ? { realized: s83.realizedEquity, pos: s83.openPositions.map(p => ({ track: p.track, dir: p.dir, entry: p.entry, initRisk: p.initRisk, riskUsd: p.riskUsd, partial: !!p.partialTaken })) } : null,
        v83Audit: s83Audit ? { realized: s83Audit.realizedEquity, pos: s83Audit.openPositions.map(p => ({ track: p.track, dir: p.dir, entry: p.entry, initRisk: p.initRisk, riskUsd: p.riskUsd, partial: !!p.partialTaken })) } : null
      })};
    </script>
    ${closedHtml}
  </div>`;
}

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>BTC 模拟交易工作台（十三版本对照 + 30天前瞻实战）</title>
<style>
  :root { --bg:#0b1120; --card:#131c31; --border:#23304d; --text:#e2e8f0; --muted:#94a3b8; --green:#22c55e; --red:#ef4444; --blue:#38bdf8; --orange:#f97316; --gold:#eab308; }
  * { box-sizing:border-box; }
  body { margin:0; padding:24px; background:var(--bg); color:var(--text); font-family:"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; line-height:1.5; }
  .wrap { max-width:1320px; margin:0 auto; }
  .top { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:12px; margin-bottom:14px; }
  h1 { margin:0; font-size:23px; }
  .sub { color:var(--muted); font-size:13px; margin-bottom:16px; }
  .tabs { display:flex; gap:10px; background:#0f172a; padding:5px; border-radius:12px; border:1px solid var(--border); }
  .tab { border:none; background:transparent; color:var(--muted); padding:9px 16px; border-radius:8px; font-size:13.5px; font-weight:600; cursor:pointer; transition:all .15s; }
  .tab:hover { color:#fff; }
  .tab.active-30 { background:#0284c7; color:#fff; }
  .tab.active-31 { background:#16a34a; color:#fff; }
  .tab.active-40 { background:#ca8a04; color:#fff; }
  .tab.active-50 { background:#9333ea; color:#fff; }
  .tab.active-60 { background:#e11d48; color:#fff; }
  .tab.active-61 { background:#0891b2; color:#fff; }
  .tab.active-62 { background:#059669; color:#fff; }
  .tab.active-63 { background:#ea580c; color:#fff; }
  .tab.active-64 { background:#2563eb; color:#fff; }
  .tab.active-77 { background:#ca8a04; color:#fff; }
  .tab.active-79 { background:#d97706; color:#fff; }
  .tab.active-80 { background:#db2777; color:#fff; }
  .tab.active-82 { background:#0891b2; color:#fff; }
  .tab.active-83 { background:#059669; color:#fff; }
  .panel { display:none; }
  .panel.show { display:block; }
  .ok { background:#0c291e; border:1px solid #15803d; color:#bbf7d0; padding:12px 16px; border-radius:10px; font-size:13px; margin-bottom:18px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:14px; margin-bottom:18px; }
  .card { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:16px; }
  .card h3 { margin:0 0 8px; font-size:13px; color:var(--muted); font-weight:500; }
  .big { font-size:22px; font-weight:700; }
  .green { color:var(--green); } .red { color:var(--red); } .blue { color:var(--blue); } .orange { color:var(--orange); } .gold { color:var(--gold); }
  .section { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:18px; margin-bottom:18px; overflow-x:auto; }
  h2 { margin:0 0 12px; font-size:16px; border-left:3px solid var(--blue); padding-left:10px; }
  table { width:100%; border-collapse:collapse; font-size:12.5px; }
  th, td { padding:9px 8px; border-bottom:1px solid var(--border); text-align:left; }
  th { color:var(--muted); white-space:nowrap; }
  .seq-tag { display:inline-block; background:#f59e0b; color:#0b1120; padding:1px 6px; border-radius:5px; font-size:11px; font-weight:800; margin-right:4px; }
  .badge { display:inline-block; padding:2px 7px; border-radius:999px; font-size:11px; font-weight:600; }
  .t4h { background:#7c2d12; color:#fdba74; } .tcta { background:#14532d; color:#86efac; } .tbpb { background:#831843; color:#fbcfe8; } .tatr { background:#1e3a8a; color:#93c5fd; } .twhl { background:#134e4a; color:#5eead4; } .tpyr { background:#831843; color:#f9a8d4; } .t2h { background:#713f12; color:#fde047; } .t1h { background:#0c4a6e; color:#7dd3fc; } .t30 { background:#4c1d95; color:#ddd6fe; }
  @media (max-width:680px) {
    body { padding:12px; }
    h1 { font-size:18px; }
    .tabs { width:100%; overflow-x:auto; flex-wrap:nowrap; }
    .tab { padding:7px 11px; font-size:12px; white-space:nowrap; }
    .section { padding:13px; }
    .big { font-size:19px; }
    table { font-size:11.5px; }
    th, td { padding:6px 5px; }
  }
</style>
</head>
<body>
<div class="wrap">
  <div class="top">
    <h1>BTC 模拟交易与回测工作台（十三版本对照 + 30天前瞻实战）</h1>
    <div class="tabs">
      ${audit ? `<button id="btn83Audit" class="tab active-83" onclick="switchTab('v83Audit')">🛡️ v8.3-Audit 进取版 (+1672% / 5年84.3x)</button>` : ''}
      ${d83 ? `<button id="btn83" class="tab${audit ? '' : ' active-83'}" onclick="switchTab('v83')">🔱 v8.3-D1CloseBias 八轨 (+${Math.round(d83.curves.c15.returnPct)}% / 5年76.7x)</button>` : ''}
      ${d82 ? `<button id="btn82" class="tab${d83 ? '' : ' active-82'}" onclick="switchTab('v82')">🌟 v8.2-WeeklyHL 八轨 (+${Math.round(d82.curves.c15.returnPct)}% / 5年73.0x)</button>` : ''}
      ${d80 ? `<button id="btn80" class="tab${d82 ? '' : ' active-80'}" onclick="switchTab('v80')">⚡ v8.0-BPB 六轨 (+${Math.round(d80.curves.c15.returnPct)}% / 5年61.8x)</button>` : ''}
      ${d79 ? `<button id="btn79" class="tab${d80 ? '' : ' active-79'}" onclick="switchTab('v79')">🏆 v7.9 机构冠军 (+${Math.round(d79.curves.c15.returnPct)}% / DD ${d79.curves.c15.maxDrawdownPct}%)</button>` : ''}
      ${d77 ? `<button id="btn77" class="tab${d79 ? '' : ' active-77'}" onclick="switchTab('v77')">👑 v7.7 机构旗舰 (+${Math.round(d77.curves.c15.returnPct)}% / DD ${d77.curves.c15.maxDrawdownPct}%)</button>` : ''}
      ${d64 ? `<button id="btn64" class="tab${d77 ? '' : ' active-64'}" onclick="switchTab('v64')">🎯 v6.4 精控双引擎 (PF ${d64.overall.pf} / DD ${d64.curves.c15.maxDrawdownPct}%)</button>` : ''}
      ${d63 ? `<button id="btn63" class="tab${d64 ? '' : ' active-63'}" onclick="switchTab('v63')">🚀 v6.3 双引擎全天候 (PF ${d63.overall.pf} / DD ${d63.curves.c15.maxDrawdownPct}%)</button>` : ''}
      ${d62 ? `<button id="btn62" class="tab${(d64 || d63) ? '' : ' active-62'}" onclick="switchTab('v62')">🏆 v6.2 机构流波 (PF ${d62.overall.pf} / DD ${d62.curves.c15.maxDrawdownPct}%)</button>` : ''}
      ${d61 ? `<button id="btn61" class="tab${(d64 || d63 || d62) ? '' : ' active-61'}" onclick="switchTab('v61')">💎 v6.1 趋势进化 (PF ${d61.overall.pf} / DD ${d61.curves.c15.maxDrawdownPct}%)</button>` : ''}
      ${d60 ? `<button id="btn60" class="tab${(d64 || d63 || d62 || d61) ? '' : ' active-60'}" onclick="switchTab('v60')">🔥 v6.0 终极融合 (PF ${d60.overall.pf} / DD ${d60.curves.c15.maxDrawdownPct}%)</button>` : ''}
      ${d50 ? `<button id="btn50" class="tab${(d64 || d63 || d62 || d61 || d60) ? '' : ' active-50'}" onclick="switchTab('v50')">👑 v5.0 趋势锁利 (PF ${d50.overall.pf} / DD ${d50.curves.c15.maxDrawdownPct}%)</button>` : ''}
      <button id="btn40" class="tab${(d64 || d63 || d62 || d61 || d60 || d50) ? '' : ' active-40'}" onclick="switchTab('v40')">⚡ v4.0 四法融合 (PF ${d40.overall.pf} / DD ${d40.curves.c15.maxDrawdownPct}%)</button>
    </div>
  </div>
  <div class="sub">540 天历史回测区间：${d40.range} ｜ 币安 BTCUSDT 永续合约 ｜ 双边成本 0.14%（含 0.20% 压力测试）｜ 严禁自动实盘</div>

  ${buildLiveChallengeHtml(live)}

  ${auditView}
  ${d83 ? renderPanel(d83, 'panel-v83', b83Text, String(d83.overall.maxConsecLoss)) : ''}
  ${d82 ? renderPanel(d82, 'panel-v82', b82Text, String(d82.overall.maxConsecLoss)) : ''}
  ${d80 ? renderPanel(d80, 'panel-v80', b80Text, String(d80.overall.maxConsecLoss)) : ''}
  ${d79 ? renderPanel(d79, 'panel-v79', b79Text, String(d79.overall.maxConsecLoss)) : ''}
  ${d77 ? renderPanel(d77, 'panel-v77', b77Text, String(d77.overall.maxConsecLoss)) : ''}
  ${d64 ? renderPanel(d64, 'panel-v64', b64Text, String(d64.overall.maxConsecLoss)) : ''}
  ${d63 ? renderPanel(d63, 'panel-v63', b63Text, String(d63.overall.maxConsecLoss)) : ''}
  ${d62 ? renderPanel(d62, 'panel-v62', b62Text, String(d62.overall.maxConsecLoss)) : ''}
  ${d61 ? renderPanel(d61, 'panel-v61', b61Text, String(d61.overall.maxConsecLoss)) : ''}
  ${d60 ? renderPanel(d60, 'panel-v60', b60Text, String(d60.overall.maxConsecLoss)) : ''}
  ${d50 ? renderPanel(d50, 'panel-v50', b50Text, String(d50.overall.maxConsecLoss)) : ''}
  ${renderPanel(d40, 'panel-v40', b40Text, String(d40.overall.maxConsecLoss))}
</div>
<script>
  function switchTab(id) {
    if (document.getElementById('panel-v83Audit')) document.getElementById('panel-v83Audit').classList.toggle('show', id === 'v83Audit');
    if (document.getElementById('panel-v83')) document.getElementById('panel-v83').classList.toggle('show', id === 'v83');
    if (document.getElementById('panel-v82')) document.getElementById('panel-v82').classList.toggle('show', id === 'v82');
    if (document.getElementById('panel-v80')) document.getElementById('panel-v80').classList.toggle('show', id === 'v80');
    if (document.getElementById('panel-v79')) document.getElementById('panel-v79').classList.toggle('show', id === 'v79');
    if (document.getElementById('panel-v77')) document.getElementById('panel-v77').classList.toggle('show', id === 'v77');
    if (document.getElementById('panel-v64')) document.getElementById('panel-v64').classList.toggle('show', id === 'v64');
    if (document.getElementById('panel-v63')) document.getElementById('panel-v63').classList.toggle('show', id === 'v63');
    if (document.getElementById('panel-v62')) document.getElementById('panel-v62').classList.toggle('show', id === 'v62');
    if (document.getElementById('panel-v61')) document.getElementById('panel-v61').classList.toggle('show', id === 'v61');
    if (document.getElementById('panel-v60')) document.getElementById('panel-v60').classList.toggle('show', id === 'v60');
    if (document.getElementById('panel-v50')) document.getElementById('panel-v50').classList.toggle('show', id === 'v50');
    document.getElementById('panel-v40').classList.toggle('show', id === 'v40');
    if (document.getElementById('btn83Audit')) document.getElementById('btn83Audit').className = 'tab' + (id === 'v83Audit' ? ' active-83' : '');
    if (document.getElementById('btn83')) document.getElementById('btn83').className = 'tab' + (id === 'v83' ? ' active-83' : '');
    if (document.getElementById('btn82')) document.getElementById('btn82').className = 'tab' + (id === 'v82' ? ' active-82' : '');
    if (document.getElementById('btn80')) document.getElementById('btn80').className = 'tab' + (id === 'v80' ? ' active-80' : '');
    if (document.getElementById('btn79')) document.getElementById('btn79').className = 'tab' + (id === 'v79' ? ' active-79' : '');
    if (document.getElementById('btn77')) document.getElementById('btn77').className = 'tab' + (id === 'v77' ? ' active-77' : '');
    if (document.getElementById('btn64')) document.getElementById('btn64').className = 'tab' + (id === 'v64' ? ' active-64' : '');
    if (document.getElementById('btn63')) document.getElementById('btn63').className = 'tab' + (id === 'v63' ? ' active-63' : '');
    if (document.getElementById('btn62')) document.getElementById('btn62').className = 'tab' + (id === 'v62' ? ' active-62' : '');
    if (document.getElementById('btn61')) document.getElementById('btn61').className = 'tab' + (id === 'v61' ? ' active-61' : '');
    if (document.getElementById('btn60')) document.getElementById('btn60').className = 'tab' + (id === 'v60' ? ' active-60' : '');
    if (document.getElementById('btn50')) document.getElementById('btn50').className = 'tab' + (id === 'v50' ? ' active-50' : '');
    document.getElementById('btn40').className = 'tab' + (id === 'v40' ? ' active-40' : '');
  }
  switchTab(${audit ? "'v83Audit'" : d83 ? "'v83'" : d82 ? "'v82'" : d80 ? "'v80'" : d79 ? "'v79'" : d77 ? "'v77'" : d64 ? "'v64'" : d63 ? "'v63'" : d62 ? "'v62'" : d61 ? "'v61'" : d60 ? "'v60'" : d50 ? "'v50'" : "'v40'"});

  async function fetchLiveTick() {
    let px = null, src = '';
    try {
      const r = await fetch('https://data-api.binance.vision/api/v3/ticker/price?symbol=BTCUSDT');
      if (r.ok) { const j = await r.json(); px = parseFloat(j.price); src = 'Binance'; }
    } catch (_) {}
    if (!px) {
      try {
        const r = await fetch('https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT');
        if (r.ok) { const j = await r.json(); px = parseFloat(j.data[0].last); src = 'OKX'; }
      } catch (_) {}
    }
    if (!px || !window.__LIVE_ACC__) return;
    const elPx = document.getElementById('live-btc-price');
    const elSt = document.getElementById('live-tick-status');
    if (elPx) elPx.textContent = px.toFixed(1);
    if (elSt) {
      const t = new Date().toTimeString().slice(0, 8);
      elSt.textContent = '🟢 实时跳动 (' + src + ' ' + t + ')';
    }
    for (const [k, acc] of Object.entries(window.__LIVE_ACC__)) {
      if (!acc) continue;
      let fl = 0;
      for (const p of acc.pos) {
        const rem = p.partial ? 0.5 : 1.0;
        const gross = p.dir === 'LONG' ? (px - p.entry) : (p.entry - px);
        const rNet = (gross - (p.entry + px) * 0.0007) / p.initRisk;
        const uUsd = Number((p.riskUsd * rem * rNet).toFixed(2));
        fl += uUsd;
        const pe = document.getElementById('pos-pnl-' + k + '-' + p.track);
        if (pe) {
          pe.className = uUsd >= 0 ? 'green' : 'red';
          pe.textContent = (uUsd >= 0 ? '+' : '') + uUsd + 'U (' + rNet.toFixed(2) + 'R)';
        }
      }
      const tot = Number((acc.realized + fl).toFixed(2));
      const pct = Number((((tot - 10000) / 10000) * 100).toFixed(2));
      const eqEl = document.getElementById('acc-eq-' + k);
      const flEl = document.getElementById('acc-fl-' + k);
      if (eqEl) {
        eqEl.className = 'big ' + (pct >= 0 ? 'green' : 'red');
        eqEl.innerHTML = tot.toFixed(2) + ' U <span style="font-size:14px;">(' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%)</span>';
      }
      if (flEl) flEl.textContent = (fl >= 0 ? '+' : '') + fl.toFixed(2) + 'U';
    }
  }
  fetchLiveTick();
  setInterval(fetchLiveTick, 5000);
</script>
</body>
</html>`;

fs.writeFileSync(path.join(WORK_DIR, 'index.html'), html);
if(!process.argv.includes('--dashboard-only')) buildJournalArtifacts(live);
console.log(process.argv.includes('--dashboard-only')?'Updated index.html':'Updated index.html, journal.html, and LIVE_TRADE_JOURNAL.md');
