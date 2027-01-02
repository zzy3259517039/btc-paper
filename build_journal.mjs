import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORK_DIR = path.dirname(fileURLToPath(import.meta.url));
const badgeCls = t => (t || '').includes('滚仓') ? 'tpyr' : (t === '4h周高低突破轨' ? 'twhl' : (t === '4h非对称ATR轨' ? 'tatr' : (t === '2h回踩BPB轨' ? 'tbpb' : (t === '4h宏观CTA' ? 'tcta' : (t === '4h震荡轨' ? 't4h' : (t === '2h波段轨' ? 't2h' : (t === '1h主轨' ? 't1h' : 't30')))))));

function slugId(verKey, status, track, entryTimeStr) {
  return `${verKey}-${status}-${track}-${(entryTimeStr || '').replace(/[^0-9]/g, '')}`;
}

function formatDuration(startStr, endStr) {
  if (!startStr || !endStr) return '-';
  const s = Date.parse(startStr.replace(' ', 'T') + ':00+08:00');
  const e = Date.parse(endStr.replace(' ', 'T') + ':00+08:00');
  if (Number.isNaN(s) || Number.isNaN(e) || e < s) return '-';
  const mins = Math.round((e - s) / 60000);
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  const parts = [];
  if (d > 0) parts.push(`${d}天`);
  if (h > 0) parts.push(`${h}小时`);
  if (m > 0 || parts.length === 0) parts.push(`${m}分钟`);
  return parts.join('');
}

export function buildJournalArtifacts(lv) {
  if (!lv || !lv.summary) return;
  const s40 = lv.summary.v40, s50 = lv.summary.v50, s60 = lv.summary.v60, s61 = lv.summary.v61, s62 = lv.summary.v62, s63 = lv.summary.v63, s64 = lv.summary.v64, s77 = lv.summary.v77, s79 = lv.summary.v79, s80 = lv.summary.v80, s82 = lv.summary.v82, s83 = lv.summary.v83, s83Audit = lv.summary.v83Audit;

  const versions = [
    { key: 'v83Audit', name: 'v8.3-Audit 严审进取版 (1.85%+legacySize+精确部分减仓·540D 17.7x / 5Y 84.3x)', short: 'v8.3-Audit进取版', icon: '🛡️', color: '#a855f7', s: s83Audit },
    { key: 'v83', name: 'v8.3-D1CloseBias 八轨总擂主 (540天17.15x / 5年76.74x · 插针26.5%)', short: 'v8.3-D1CloseBias八轨', icon: '🔱', color: '#10b981', s: s83 },
    { key: 'v82', name: 'v8.2-WeeklyHL 八轨旗舰 (540天16.7x / 5年73.0x · 插针26.8%)', short: 'v8.2-WeeklyHL八轨', icon: '🌟', color: '#22d3ee', s: s82 },
    { key: 'v80', name: 'v8.0-BPB 六轨全天候旗舰 (+YTC BPB·5年61.8x/插针29.7%)', short: 'v8.0-BPB六轨', icon: '⚡', color: '#ec4899', s: s80 },
    { key: 'v79', name: 'v7.9 全天候机构冠军 (EMA20窟窿·1.45%·50/50全正)', short: 'v7.9机构冠军', icon: '🏆', color: '#f59e0b', s: s79 },
    { key: 'v77', name: 'v7.7 全天候机构旗舰 (1.45%·50/50全正)', short: 'v7.7机构旗舰CTA', icon: '👑', color: '#facc15', s: s77 },
    { key: 'v64', name: 'v6.4 精控双引擎 (止损≤2.5%+4h震荡)', short: 'v6.4精控双引擎', icon: '🎯', color: '#38bdf8', s: s64 },
    { key: 'v63', name: 'v6.3 双引擎全天候 (趋势+4h震荡)', short: 'v6.3双引擎版', icon: '🚀', color: '#f97316', s: s63 },
    { key: 'v62', name: 'v6.2 机构流波版 (周末屏蔽+逆波动)', short: 'v6.2机构流波', icon: '🏆', color: '#10b981', s: s62 },
    { key: 'v61', name: 'v6.1 趋势进化版 (防追高+小转大)', short: 'v6.1趋势进化', icon: '💎', color: '#06b6d4', s: s61 },
    { key: 'v60', name: 'v6.0 终极融合版 (K动+PA+SMC)', short: 'v6.0终极融合', icon: '🔥', color: '#f43f5e', s: s60 },
    { key: 'v50', name: 'v5.0 趋势级别+锁利版', short: 'v5.0趋势锁利', icon: '👑', color: '#a855f7', s: s50 },
    { key: 'v40', name: 'v4.0 四法融合版', short: 'v4.0四法融合', icon: '⚡', color: '#eab308', s: s40 }
  ].filter(v => v.s);

  const trackOrder = t => t === '30m短轨' ? 1 : (t === '1h主轨' ? 2 : (t === '2h波段轨' ? 3 : 4));
  const items = [];
  for (const v of versions) {
    const verItems = [];
    for (const p of (v.s.openPositions || [])) {
      verItems.push({
        id: slugId(v.key, 'open', p.track, p.entryTimeStr),
        verKey: v.key, verName: v.name, verShort: v.short, icon: v.icon, color: v.color,
        status: 'open',
        track: p.track, dir: p.dir,
        entryTimeStr: p.entryTimeStr, exitTimeStr: '持仓中',
        entryPrice: p.entry, stopPrice: p.stop, exitPrice: p.livePrice,
        stopPct: p.stopPct, notionalUsd: p.notionalUsd, btcQty: p.btcQty, effLev: p.effLev, riskUsd: p.riskUsd,
        netR: p.unrealizedR, pnlUsd: p.unrealizedUsd,
        barsHeld: p.barsHeld || 0, maxFavR: p.maxFavR || p.unrealizedR,
        holdDuration: formatDuration(p.entryTimeStr, lv.lastScanStr),
        partialTaken: !!p.partialTaken, partialPx: p.partialPx || 0, partialTimeStr: p.partialTimeStr || '', partialRealizedUsd: p.partialRealizedUsd || 0,
        reason: p.reason, exitReason: 'HOLDING',
        entryLogic: p.entryLogic || null,
        exitLogic: null,
        liveTrail: p.liveTrail || null
      });
    }
    for (const t of (v.s.trades || [])) {
      verItems.push({
        id: slugId(v.key, 'closed', t.track, t.entryTimeStr),
        verKey: v.key, verName: v.name, verShort: v.short, icon: v.icon, color: v.color,
        status: 'closed',
        track: t.track, dir: t.dir,
        entryTimeStr: t.entryTimeStr, exitTimeStr: t.exitTimeStr,
        entryPrice: t.entryPrice, stopPrice: t.stopPrice, exitPrice: t.exitPrice,
        stopPct: t.stopPct, notionalUsd: t.notionalUsd, btcQty: t.btcQty, effLev: t.effLev, riskUsd: t.riskUsd,
        netR: t.netR, pnlUsd: t.pnlUsd,
        barsHeld: t.exitLogic ? t.exitLogic.barsHeld : 0,
        maxFavR: t.exitLogic ? t.exitLogic.maxFavR : 0,
        holdDuration: formatDuration(t.entryTimeStr, t.exitTimeStr),
        partialTaken: t.exitLogic ? t.exitLogic.partialTaken : (t.exitReason || '').includes('PARTIAL'),
        partialPx: t.exitLogic ? t.exitLogic.partialPx : 0,
        partialTimeStr: t.exitLogic ? t.exitLogic.partialTimeStr : '',
        partialRealizedUsd: t.exitLogic ? t.exitLogic.partialRealizedUsd : 0,
        reason: t.reason, exitReason: t.exitReason,
        entryLogic: t.entryLogic || null,
        exitLogic: t.exitLogic || null,
        liveTrail: null
      });
    }
    // Assign permanent chronological trade numbers (#1, #2, #3...) per version by entry time
    verItems.sort((a, b) => (a.entryTimeStr || '').localeCompare(b.entryTimeStr || '') || (trackOrder(a.track) - trackOrder(b.track)));
    verItems.forEach((it, idx) => { it.seqNo = idx + 1; });
    items.push(...verItems);
  }

  // Default display sort: open first (newest entry first), then closed (newest exit first)
  items.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
    const ta = a.status === 'open' ? a.entryTimeStr : a.exitTimeStr;
    const tb = b.status === 'open' ? b.entryTimeStr : b.exitTimeStr;
    return (tb || '').localeCompare(ta || '') || (b.seqNo - a.seqNo);
  });

  const renderCardHtml = (it) => {
    const el = it.entryLogic;
    const xl = it.exitLogic;
    const isLong = it.dir === 'LONG';
    const pnlCls = it.pnlUsd >= 0 ? 'green' : 'red';
    const dirCls = isLong ? 'green' : 'red';

    const entryStepsHtml = el ? `
      <div class="step">
        <div class="step-t">① 大级别方向背景（EMA52 顺势定调）</div>
        <div class="step-b">
          4h 收盘 <strong>${el.h4Close}</strong> ${el.h4Close > el.h4Ema52 ? '>' : '<'} 4h EMA52 (<strong>${el.h4Ema52}</strong>)
          ${el.h1Close !== null ? `；1h 收盘 <strong>${el.h1Close}</strong> ${el.h1Close > el.h1Ema52 ? '>' : '<'} 1h EMA52 (<strong>${el.h1Ema52}</strong>)` : ''}
          → 大级别确认为 <strong class="${dirCls}">${isLong ? '多头背景（只做多）' : '空头背景（只做空）'}</strong>。
        </div>
      </div>
      <div class="step">
        <div class="step-t">② 位置质量检验（SMC 4h 区间 + 防追高 ATR）</div>
        <div class="step-b">
          4h 近20根高低区间 <strong>${el.h4Low} ~ ${el.h4High}</strong>，开仓价处于 <strong>${el.pdPct}%（${el.pdZone}）</strong>；
          距离本周期 EMA52 (${el.ema52}) 为 <strong>${el.distAtr} ATR</strong>（ATR=${el.atr}）。
        </div>
      </div>
      <div class="step">
        <div class="step-t">③ 破结构触发 &amp; 信号 K 线（缠论/ICT BOS + Brooks PA）</div>
        <div class="step-b">
          本周期已收盘 K 线（开 ${el.barOpen} / 高 ${el.barHigh} / 低 ${el.barLow} / <strong>收 ${el.barClose}</strong>）
          实体${isLong ? '向上突破' : '向下跌破'}前有效摆动${isLong ? '高点' : '低点'} <strong>${el.swingPx}</strong>（形成于 ${el.swingTimeStr}），
          且信号 K 线为 <strong>${el.brooksSameDir ? (isLong ? '同向阳线（有效）' : '同向阴线（有效）') : '反向K线（弱信号）'}</strong>。
        </div>
      </div>
      <div class="step">
        <div class="step-t">④ K 线动能确认（MACD 零轴与能量柱）</div>
        <div class="step-b">
          开仓时刻 DIF = <strong>${el.dif}</strong>，DEA = <strong>${el.dea}</strong>（${el.dif > el.dea ? '金叉多头动能' : '死叉空头动能'}，${el.dif > 0 ? '位于零轴上方' : '位于零轴下方'}）；
          MACD 能量柱由 <strong>${el.prevMacd}</strong> 变为 <strong>${el.macd}</strong>（<strong>${el.macdExpanding ? '动能柱放大' : '动能柱收缩'}</strong>）。
        </div>
      </div>
      <div class="step">
        <div class="step-t">⑤ 结构止损与以损定仓（风控算式）</div>
        <div class="step-b">
          取近 ${el.stopLookback} 根结构极值 <strong>${el.stopExtreme}</strong>（${el.stopBarTimeStr}）外加 ${el.stopBufPct}% 缓冲 → 止损设在 <strong>${it.stopPrice}</strong>（止损幅 <strong>${it.stopPct}%</strong>）。<br/>
          当时净值 ${el.accEquityAtEntry}U × 单笔风险 ${el.riskPct}% = <strong>${it.riskUsd}U</strong> ÷ ${it.stopPct}% = 开仓名义价值 <strong>${it.notionalUsd}U</strong>（${it.btcQty} BTC，有效杠杆 <strong>${it.effLev}x</strong>）。
        </div>
      </div>
    ` : `<div class="step-b">（历史指标快照暂缺）开仓依据：${it.reason}</div>`;

    const rightPanelHtml = it.status === 'open' ? `
      <div class="box live-box">
        <div class="box-t">🟢 当前持仓演变与下一步平仓条件</div>
        <div class="step-b">
          • <strong>最新实时价：</strong><span class="js-live-px">${it.exitPrice}</span> ｜ <strong>当前浮盈：</strong><span class="js-live-pnl ${pnlCls}"><strong>${it.pnlUsd >= 0 ? '+' : ''}${it.pnlUsd}U (${it.netR >= 0 ? '+' : ''}${it.netR}R)</strong></span><br/>
          • <strong>持仓时长：</strong>已持仓 <strong>${it.holdDuration}</strong>（${it.barsHeld} 根K线） ｜ 期间最高浮盈曾达 <strong>+${it.maxFavR}R</strong><br/>
          ${it.partialTaken ? `• <strong>已执行 +0.8R 减半：</strong>于 ${it.partialTimeStr} 在 ${it.partialPx} 兑现 50% 仓位（落袋 <strong>+${it.partialRealizedUsd}U</strong>），剩余 50% 仓位奔跑趋势。<br/>` : ''}
          ${it.liveTrail ? `• <strong>最新动态跟踪线：</strong>本周期 ${it.liveTrail.trailLineName} = <strong>${it.liveTrail.trailLineVal}</strong>（${it.liveTrail.lockedProfit ? '<span class="green">已上移至成本上方，锁定正收益</span>' : '尚在成本区附近，继续用原结构止损兜底'}）<br/>
          • <strong>平仓触发条件：</strong>${it.liveTrail.triggerDesc}` : ''}
        </div>
      </div>
    ` : `
      <div class="box close-box">
        <div class="box-t">⚪ 平仓触发原因与事后复盘归因（${it.exitReason}）</div>
        <div class="step-b">
          • <strong>出场时间与价格：</strong>${it.exitTimeStr} @ <strong>${it.exitPrice}</strong><br/>
          • <strong>持仓时长：</strong>共持仓 <strong>${it.holdDuration}</strong>（${it.barsHeld} 根K线） ｜ 期间最高浮盈 <strong>+${it.maxFavR}R</strong><br/>
          • <strong>最终结算：</strong><span class="${pnlCls}"><strong>${it.netR >= 0 ? '+' : ''}${it.netR}R / ${it.pnlUsd >= 0 ? '+' : ''}${it.pnlUsd}U</strong></span>（已扣 0.14% 双边成本）<br/>
          ${xl ? `• <strong>平仓K线数据：</strong>开 ${xl.exitBarOpen} / 高 ${xl.exitBarHigh} / 低 ${xl.exitBarLow} / 收 ${xl.exitBarClose}（${xl.trailLineName}=${xl.trailLineVal}）<br/>
          • <strong>为什么平仓：</strong>${xl.plainReason}<br/>
          <div class="review-note">💡 ${xl.reviewNote}</div>` : ''}
        </div>
      </div>
    `;

    const compareHtml = el && el.crossCompare ? `
      <div class="box cmp-box">
        <div class="box-t">⚖️ 同一时刻五版本横向对照（为什么有的开、有的过滤？）</div>
        <div class="step-b">
          • <strong>🚀 v3.0 高收益版：</strong>${el.crossCompare.v30}<br/>
          • <strong>🛡️ v3.1 高胜率版：</strong>${el.crossCompare.v31}<br/>
          • <strong>⚡ v4.0 四法融合：</strong>${el.crossCompare.v40}${el.crossCompare.v50 ? `<br/>• <strong>👑 v5.0 趋势锁利：</strong>${el.crossCompare.v50}` : ''}${el.crossCompare.v60 ? `<br/>• <strong>🔥 v6.0 终极融合：</strong>${el.crossCompare.v60}` : ''}
        </div>
      </div>
    ` : '';

    const isV31 = it.verKey === 'v31';
    const tp08Px = Number((isLong ? it.entryPrice + 0.8 * Math.abs(it.entryPrice - it.stopPrice) : it.entryPrice - 0.8 * Math.abs(it.entryPrice - it.stopPrice)).toFixed(1));
    const trailText = it.status === 'open' && it.liveTrail
      ? `${it.track} ${it.liveTrail.trailLineName} = <strong>${it.liveTrail.trailLineVal}</strong>${it.liveTrail.lockedProfit ? ' <span class="green">(已上移锁盈)</span>' : ' <span style="color:#94a3b8;">(随K线上移中)</span>'}`
      : (xl ? `${xl.trailLineName} = <strong>${xl.trailLineVal}</strong>` : (el ? `${el.trailRule} 动态跟踪` : 'EMA52/60 动态跟踪'));
    const tp1Text = isV31
      ? (it.partialTaken ? `<span class="green"><strong>${it.partialPx}</strong> (已平半 +${it.partialRealizedUsd}U)</span>` : `<strong>${tp08Px}</strong> (+0.8R平半仓)`)
      : `<span style="color:#94a3b8;">不设固定上限（趋势奔跑）</span>`;

    return `<article id="${it.id}" class="jcard" data-ver="${it.verKey}" data-status="${it.status}" data-seq="${it.seqNo}" data-entryts="${it.entryTimeStr}"${it.status === 'open' ? ` data-dir="${it.dir}" data-entry="${it.entryPrice}" data-initrisk="${Math.abs(it.entryPrice - it.stopPrice)}" data-riskusd="${it.riskUsd}" data-partial="${it.partialTaken ? '1' : '0'}"` : ''}>
      <div class="jhead">
        <div class="jhead-l">
          <span class="seq-tag">第 ${it.seqNo} 笔</span>
          <span class="ver-tag" style="border-color:${it.color};color:${it.color};">${it.icon} ${it.verShort}</span>
          <span class="badge ${badgeCls(it.track)}">${it.track}</span>
          <strong class="${dirCls}" style="font-size:15px;">${it.dir === 'LONG' ? '做多 LONG' : '做空 SHORT'}</strong>
          <span class="st-tag ${it.status === 'open' ? 'st-open' : 'st-closed'}">${it.status === 'open' ? '🟢 持仓中' : '⚪ 已平仓'}</span>
          ${it.partialTaken ? '<span class="badge t2h">已0.8R平半</span>' : ''}
        </div>
        <div class="jhead-r">
          <span class="mono">${it.entryTimeStr} → ${it.exitTimeStr}（持仓 ${it.holdDuration}）</span>
          <span class="mono">价位：<strong>${it.entryPrice}</strong> → <strong class="${it.status === 'open' ? 'js-live-px' : ''}">${it.exitPrice}</strong></span>
          <span class="pnl-pill ${it.status === 'open' ? 'js-live-pill ' : ''}${pnlCls}">${it.netR >= 0 ? '+' : ''}${it.netR}R (${it.pnlUsd >= 0 ? '+' : ''}${it.pnlUsd}U)</span>
        </div>
      </div>
      <div class="sltp-bar">
        <div><span class="sltp-lbl">🛡️ 结构硬止损 (SL)：</span><strong class="red">${it.stopPrice}</strong> <span style="color:#94a3b8;">(距入场 ${it.stopPct}% ｜ 预设风险 ${it.riskUsd}U)</span></div>
        <div><span class="sltp-lbl">🎯 第一固定止盈：</span>${tp1Text}</div>
        <div><span class="sltp-lbl">📈 动态移动止盈线：</span>${trailText}</div>
        <div><span class="sltp-lbl">⚖️ 仓位：</span><strong>${it.notionalUsd}U</strong> (${it.effLev}x)</div>
      </div>
      <div class="jbody">
        <div class="col-l">
          <div class="col-title">📌 开仓逻辑 5 步拆解</div>
          ${entryStepsHtml}
        </div>
        <div class="col-r">
          ${rightPanelHtml}
          ${compareHtml}
        </div>
      </div>
    </article>`;
  };

  const journalHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>BTC 7天实战 · 逐笔做单逻辑复盘手账</title>
<style>
  :root { --bg:#0b1120; --card:#131c31; --card2:#0f172a; --border:#23304d; --text:#e2e8f0; --muted:#94a3b8; --green:#22c55e; --red:#ef4444; --blue:#38bdf8; --gold:#eab308; }
  * { box-sizing:border-box; }
  body { margin:0; padding:24px; background:var(--bg); color:var(--text); font-family:"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; line-height:1.6; }
  .wrap { max-width:1360px; margin:0 auto; }
  .top { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:12px; margin-bottom:14px; }
  h1 { margin:0; font-size:22px; }
  .back-btn { display:inline-block; text-decoration:none; background:#1e293b; color:#7dd3fc; border:1px solid #0284c7; padding:8px 14px; border-radius:8px; font-size:13px; font-weight:600; }
  .back-btn:hover { background:#0284c7; color:#fff; }
  .sub { color:var(--muted); font-size:13px; margin-bottom:16px; }
  .filters { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:18px; align-items:center; }
  .fbtn { border:1px solid var(--border); background:var(--card); color:var(--muted); padding:7px 14px; border-radius:8px; font-size:13px; cursor:pointer; font-weight:600; }
  .fbtn.active { background:#0284c7; border-color:#38bdf8; color:#fff; }
  .sep { width:1px; height:22px; background:var(--border); margin:0 4px; }
  .jcard { background:var(--card); border:1px solid var(--border); border-radius:12px; margin-bottom:18px; overflow:hidden; }
  .jcard:target { border-color:#facc15; box-shadow:0 0 0 2px rgba(250,204,21,0.35); }
  .jhead { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:10px; padding:12px 16px; background:#0f172a; border-bottom:1px solid var(--border); }
  .jhead-l, .jhead-r { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
  .sltp-bar { display:flex; flex-wrap:wrap; gap:14px 22px; align-items:center; padding:9px 16px; background:#111a2e; border-bottom:1px solid var(--border); font-size:12.5px; }
  .sltp-lbl { color:#94a3b8; }
  .seq-tag { background:#f59e0b; color:#0b1120; padding:2px 8px; border-radius:6px; font-size:12px; font-weight:800; letter-spacing:0.2px; }
  .ver-tag { border:1px solid; padding:2px 8px; border-radius:6px; font-size:12px; font-weight:700; }
  .st-tag { padding:2px 8px; border-radius:999px; font-size:11.5px; font-weight:600; }
  .st-open { background:#052e16; color:#4ade80; border:1px solid #166534; }
  .st-closed { background:#1e293b; color:#cbd5e1; border:1px solid #334155; }
  .mono { font-size:12.5px; color:#cbd5e1; }
  .pnl-pill { font-weight:700; font-size:14px; padding:3px 10px; border-radius:6px; background:#1e293b; }
  .jbody { display:grid; grid-template-columns:1.25fr 1fr; gap:16px; padding:16px; }
  @media (max-width:960px) { .jbody { grid-template-columns:1fr; } }
  .col-title { font-size:14px; font-weight:700; color:#7dd3fc; margin-bottom:10px; border-left:3px solid #38bdf8; padding-left:8px; }
  .step { background:var(--card2); border:1px solid #1e293b; border-radius:8px; padding:9px 12px; margin-bottom:8px; }
  .step-t { font-size:12.5px; font-weight:700; color:#e2e8f0; margin-bottom:3px; }
  .step-b { font-size:12.5px; color:#cbd5e1; }
  .box { background:var(--card2); border:1px solid var(--border); border-radius:10px; padding:12px 14px; margin-bottom:10px; }
  .live-box { border-color:#15803d; background:#091f16; }
  .close-box { border-color:#475569; }
  .cmp-box { border-color:#1e3a8a; background:#0d1830; }
  .box-t { font-size:13px; font-weight:700; color:#f8fafc; margin-bottom:8px; }
  .review-note { margin-top:8px; padding:8px 10px; background:#172554; border-left:3px solid #eab308; border-radius:6px; color:#fef08a; font-size:12.5px; }
  .green { color:var(--green); } .red { color:var(--red); }
  .badge { display:inline-block; padding:2px 7px; border-radius:999px; font-size:11px; font-weight:600; }
  .t4h { background:#7c2d12; color:#fdba74; } .tcta { background:#14532d; color:#86efac; } .tbpb { background:#831843; color:#fbcfe8; } .tatr { background:#1e3a8a; color:#93c5fd; } .twhl { background:#134e4a; color:#5eead4; } .tpyr { background:#831843; color:#f9a8d4; } .t2h { background:#713f12; color:#fde047; } .t1h { background:#0c4a6e; color:#7dd3fc; } .t30 { background:#4c1d95; color:#ddd6fe; }
  @media (max-width:680px) {
    body { padding:12px; }
    h1 { font-size:18px; }
    .jhead { padding:10px 12px; }
    .sltp-bar { padding:8px 12px; gap:6px 12px; font-size:12px; }
    .jbody { padding:12px; gap:12px; }
    .fbtn { padding:6px 10px; font-size:12px; }
  }
</style>
</head>
<body>
<div class="wrap">
  <div class="top">
    <h1>📖 BTC 30 天实时模拟实战 · 逐笔做单逻辑复盘手账</h1>
    <a class="back-btn" href="index.html">← 返回主工作台 (index.html)</a>
  </div>
  <div class="sub">
    巡检第 <strong>#${lv.scanCount}</strong> 次 (${lv.lastScanStr}) ｜ BTCUSDT 实时价：<strong id="live-btc-price" style="color:#fde047;">${lv.livePrice}</strong> <span id="live-tick-status" style="color:#4ade80;font-size:12px;">(连接实时行情中...)</span> ｜
    共记录 <strong>${items.length}</strong> 笔订单（持仓中 ${items.filter(x => x.status === 'open').length} 笔 / 已平仓 ${items.filter(x => x.status === 'closed').length} 笔）｜ 每次巡检自动更新，严禁实盘自动下单
  </div>

  <div class="filters">
    <button class="fbtn active" data-fver="all" onclick="setVer('all', this)">全部版本 (${items.length})</button>
    <button class="fbtn" data-fver="v83Audit" onclick="setVer('v83Audit', this)">🛡️ v8.3-Audit 进取版 (${items.filter(x => x.verKey === 'v83Audit').length})</button>
    <button class="fbtn" data-fver="v83" onclick="setVer('v83', this)">🔱 v8.3-D1CloseBias 八轨 (${items.filter(x => x.verKey === 'v83').length})</button>
    <button class="fbtn" data-fver="v82" onclick="setVer('v82', this)">🌟 v8.2-WeeklyHL 八轨 (${items.filter(x => x.verKey === 'v82').length})</button>
    <button class="fbtn" data-fver="v80" onclick="setVer('v80', this)">⚡ v8.0-BPB 六轨 (${items.filter(x => x.verKey === 'v80').length})</button>
    <button class="fbtn" data-fver="v79" onclick="setVer('v79', this)">🏆 v7.9 机构冠军 (${items.filter(x => x.verKey === 'v79').length})</button>
    <button class="fbtn" data-fver="v77" onclick="setVer('v77', this)">👑 v7.7 机构旗舰 (${items.filter(x => x.verKey === 'v77').length})</button>
    <button class="fbtn" data-fver="v64" onclick="setVer('v64', this)">🎯 v6.4 精控双引擎 (${items.filter(x => x.verKey === 'v64').length})</button>
    <button class="fbtn" data-fver="v63" onclick="setVer('v63', this)">🚀 v6.3 双引擎 (${items.filter(x => x.verKey === 'v63').length})</button>
    <button class="fbtn" data-fver="v62" onclick="setVer('v62', this)">🏆 v6.2 机构流波 (${items.filter(x => x.verKey === 'v62').length})</button>
    <button class="fbtn" data-fver="v61" onclick="setVer('v61', this)">💎 v6.1 趋势进化 (${items.filter(x => x.verKey === 'v61').length})</button>
    <button class="fbtn" data-fver="v60" onclick="setVer('v60', this)">🔥 v6.0 终极融合 (${items.filter(x => x.verKey === 'v60').length})</button>
    <button class="fbtn" data-fver="v50" onclick="setVer('v50', this)">👑 v5.0 趋势锁利 (${items.filter(x => x.verKey === 'v50').length})</button>
    <button class="fbtn" data-fver="v40" onclick="setVer('v40', this)">⚡ v4.0 四法融合 (${items.filter(x => x.verKey === 'v40').length})</button>
    <div class="sep"></div>
    <button class="fbtn active" data-fst="all" onclick="setSt('all', this)">全部状态</button>
    <button class="fbtn" data-fst="open" onclick="setSt('open', this)">🟢 仅看持仓中</button>
    <button class="fbtn" data-fst="closed" onclick="setSt('closed', this)">⚪ 仅看已平仓</button>
    <div class="sep"></div>
    <button class="fbtn active" data-fsort="default" onclick="setSort('default', this)">↓ 最新优先</button>
    <button class="fbtn" data-fsort="seq" onclick="setSort('seq', this)">↑ 按第1笔→顺序</button>
  </div>

  <div id="cards">
    ${items.map(renderCardHtml).join('\n')}
  </div>
</div>
<script>
  let curVer = 'all', curSt = 'all';
  function applyFilter() {
    document.querySelectorAll('.jcard').forEach(el => {
      const okV = curVer === 'all' || el.dataset.ver === curVer;
      const okS = curSt === 'all' || el.dataset.status === curSt;
      el.style.display = (okV && okS) ? 'block' : 'none';
    });
  }
  function setVer(v, btn) {
    curVer = v;
    document.querySelectorAll('[data-fver]').forEach(b => b.classList.remove('active'));
    btn.classList.add('active'); applyFilter();
  }
  function setSt(s, btn) {
    curSt = s;
    document.querySelectorAll('[data-fst]').forEach(b => b.classList.remove('active'));
    btn.classList.add('active'); applyFilter();
  }
  function setSort(mode, btn) {
    document.querySelectorAll('[data-fsort]').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const wrap = document.getElementById('cards');
    const arr = Array.from(wrap.querySelectorAll('.jcard'));
    if (mode === 'seq') {
      arr.sort((a, b) => (parseInt(a.dataset.seq, 10) - parseInt(b.dataset.seq, 10)) || (a.dataset.entryts || '').localeCompare(b.dataset.entryts || ''));
    } else {
      arr.sort((a, b) => {
        if (a.dataset.status !== b.dataset.status) return a.dataset.status === 'open' ? -1 : 1;
        return (b.dataset.entryts || '').localeCompare(a.dataset.entryts || '') || (parseInt(b.dataset.seq, 10) - parseInt(a.dataset.seq, 10));
      });
    }
    arr.forEach(el => wrap.appendChild(el));
  }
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
    if (!px) return;
    const elPx = document.getElementById('live-btc-price');
    const elSt = document.getElementById('live-tick-status');
    if (elPx) elPx.textContent = px.toFixed(1);
    if (elSt) elSt.textContent = '🟢 实时跳动 (' + src + ' ' + new Date().toTimeString().slice(0, 8) + ')';
    document.querySelectorAll('.jcard[data-status="open"]').forEach(card => {
      const dir = card.dataset.dir;
      const entry = parseFloat(card.dataset.entry);
      const initRisk = parseFloat(card.dataset.initrisk);
      const riskUsd = parseFloat(card.dataset.riskusd);
      const rem = card.dataset.partial === '1' ? 0.5 : 1.0;
      const gross = dir === 'LONG' ? (px - entry) : (entry - px);
      const rNet = (gross - (entry + px) * 0.0007) / initRisk;
      const uUsd = Number((riskUsd * rem * rNet).toFixed(2));
      const cls = uUsd >= 0 ? 'green' : 'red';
      const rStr = (rNet >= 0 ? '+' : '') + rNet.toFixed(2) + 'R';
      const uStr = (uUsd >= 0 ? '+' : '') + uUsd.toFixed(2) + 'U';
      card.querySelectorAll('.js-live-px').forEach(el => el.textContent = px.toFixed(1));
      card.querySelectorAll('.js-live-pill').forEach(el => { el.className = 'pnl-pill js-live-pill ' + cls; el.textContent = rStr + ' (' + uStr + ')'; });
      card.querySelectorAll('.js-live-pnl').forEach(el => { el.className = 'js-live-pnl ' + cls; el.innerHTML = '<strong>' + uStr + ' (' + rStr + ')</strong>'; });
    });
  }
  fetchLiveTick();
  setInterval(fetchLiveTick, 5000);
</script>
</body>
</html>`;

  fs.writeFileSync(path.join(WORK_DIR, 'journal.html'), journalHtml);

  // Also generate readable Markdown journal
  const mdLines = [
    `# BTC 30 天实时模拟实战 · 逐笔做单逻辑复盘手账`,
    ``,
    `> 更新时间：${lv.lastScanStr}（第 #${lv.scanCount} 次巡检）｜ 币安 BTCUSDT 实时价：**${lv.livePrice}** ｜ 4h 背景：${lv.marketSnapshot.h4Bias} ｜ 1h 背景：${lv.marketSnapshot.h1Bias}`,
    `> 本文件由 \`build_dashboard_v3.mjs\` 每次巡检自动同步生成，仅记录模拟实战逻辑，严禁实盘自动下单。`,
    ``,
    `## 十三账户当前总览`,
    ...(s83Audit ? [`- **🛡️ v8.3-Audit 严审进取版 (第13版·1.85%+legacySize+精确部分减仓)**：${s83Audit.totalEquity} U (${s83Audit.returnPct >= 0 ? '+' : ''}${s83Audit.returnPct}%) ｜ 持仓 ${s83Audit.openPositions.length} 笔 ｜ 已平 ${s83Audit.closedCount} 笔`] : []),
    ...(s83 ? [`- **🔱 v8.3-D1CloseBias 八轨总擂主 (540天17.15x / 5年76.74x · 插针26.5%)**：${s83.totalEquity} U (${s83.returnPct >= 0 ? '+' : ''}${s83.returnPct}%) ｜ 持仓 ${s83.openPositions.length} 笔 ｜ 已平 ${s83.closedCount} 笔`] : []),
    ...(s82 ? [`- **🌟 v8.2-WeeklyHL 八轨旗舰 (540天16.7x / 5年73.0x · 插针26.8%)**：${s82.totalEquity} U (${s82.returnPct >= 0 ? '+' : ''}${s82.returnPct}%) ｜ 持仓 ${s82.openPositions.length} 笔 ｜ 已平 ${s82.closedCount} 笔`] : []),
    ...(s80 ? [`- **⚡ v8.0-BPB 六轨全天候旗舰 (+YTC BPB·5年61.8x/插针29.7%)**：${s80.totalEquity} U (${s80.returnPct >= 0 ? '+' : ''}${s80.returnPct}%) ｜ 持仓 ${s80.openPositions.length} 笔 ｜ 已平 ${s80.closedCount} 笔`] : []),
    ...(s79 ? [`- **🏆 v7.9 全天候机构冠军 (EMA20窟窿·1.45%·50/50全正)**：${s79.totalEquity} U (${s79.returnPct >= 0 ? '+' : ''}${s79.returnPct}%) ｜ 持仓 ${s79.openPositions.length} 笔 ｜ 已平 ${s79.closedCount} 笔`] : []),
    ...(s77 ? [`- **👑 v7.7 全天候机构旗舰 (1.45%·50/50全正)**：${s77.totalEquity} U (${s77.returnPct >= 0 ? '+' : ''}${s77.returnPct}%) ｜ 持仓 ${s77.openPositions.length} 笔 ｜ 已平 ${s77.closedCount} 笔`] : []),
    ...(s64 ? [`- **🎯 v6.4 精控双引擎 (止损≤2.5%+4h震荡)**：${s64.totalEquity} U (${s64.returnPct >= 0 ? '+' : ''}${s64.returnPct}%) ｜ 持仓 ${s64.openPositions.length} 笔 ｜ 已平 ${s64.closedCount} 笔`] : []),
    ...(s63 ? [`- **🚀 v6.3 双引擎全天候 (趋势+4h震荡)**：${s63.totalEquity} U (${s63.returnPct >= 0 ? '+' : ''}${s63.returnPct}%) ｜ 持仓 ${s63.openPositions.length} 笔 ｜ 已平 ${s63.closedCount} 笔`] : []),
    ...(s62 ? [`- **🏆 v6.2 机构流波版 (周末屏蔽+逆波动)**：${s62.totalEquity} U (${s62.returnPct >= 0 ? '+' : ''}${s62.returnPct}%) ｜ 持仓 ${s62.openPositions.length} 笔 ｜ 已平 ${s62.closedCount} 笔`] : []),
    ...(s61 ? [`- **💎 v6.1 趋势进化版 (防追高+小转大)**：${s61.totalEquity} U (${s61.returnPct >= 0 ? '+' : ''}${s61.returnPct}%) ｜ 持仓 ${s61.openPositions.length} 笔 ｜ 已平 ${s61.closedCount} 笔`] : []),
    ...(s60 ? [`- **🔥 v6.0 终极融合版 (K动+PA+SMC)**：${s60.totalEquity} U (${s60.returnPct >= 0 ? '+' : ''}${s60.returnPct}%) ｜ 持仓 ${s60.openPositions.length} 笔 ｜ 已平 ${s60.closedCount} 笔`] : []),
    ...(s50 ? [`- **👑 v5.0 趋势级别+锁利版**：${s50.totalEquity} U (${s50.returnPct >= 0 ? '+' : ''}${s50.returnPct}%) ｜ 持仓 ${s50.openPositions.length} 笔 ｜ 已平 ${s50.closedCount} 笔`] : []),
    `- **⚡ v4.0 四法融合版**：${s40.totalEquity} U (${s40.returnPct >= 0 ? '+' : ''}${s40.returnPct}%) ｜ 持仓 ${s40.openPositions.length} 笔 ｜ 已平 ${s40.closedCount} 笔`,
    ``,
    `---`,
    ``
  ];

  for (const it of items) {
    const el = it.entryLogic, xl = it.exitLogic;
    mdLines.push(`## 第 ${it.seqNo} 笔 [${it.status === 'open' ? '持仓中' : '已平仓'}] ${it.verShort} · ${it.track} · ${it.dir} (${it.entryTimeStr} → ${it.exitTimeStr})`);
    mdLines.push(`- **价格与盈亏**：入场 \`${it.entryPrice}\` → ${it.status === 'open' ? '现价' : '出场'} \`${it.exitPrice}\` ｜ 持仓时长 **${it.holdDuration}**（${it.barsHeld} 根K线） ｜ 止损 \`${it.stopPrice}\` (${it.stopPct}%) ｜ 仓位 \`${it.notionalUsd}U\` (${it.effLev}x) ｜ **${it.netR >= 0 ? '+' : ''}${it.netR}R (${it.pnlUsd >= 0 ? '+' : ''}${it.pnlUsd}U)**`);
    const isV31Md = it.verKey === 'v31';
    const tp08Md = Number((it.dir === 'LONG' ? it.entryPrice + 0.8 * Math.abs(it.entryPrice - it.stopPrice) : it.entryPrice - 0.8 * Math.abs(it.entryPrice - it.stopPrice)).toFixed(1));
    const trailMd = it.status === 'open' && it.liveTrail
      ? `${it.track} ${it.liveTrail.trailLineName}=\`${it.liveTrail.trailLineVal}\`${it.liveTrail.lockedProfit ? '（已上移锁盈）' : '（随K线上移中）'}`
      : (xl ? `${xl.trailLineName}=\`${xl.trailLineVal}\`` : 'EMA52/60 动态跟踪');
    mdLines.push(`- **止损与止盈**：硬止损 \`${it.stopPrice}\` (${it.stopPct}% / 风险 \`${it.riskUsd}U\`) ｜ 第一止盈：${isV31Md ? (it.partialTaken ? `\`${it.partialPx}\` (已+0.8R平半)` : `\`${tp08Md}\` (+0.8R平半)`) : '不设固定上限'} ｜ 动态移动止盈线：${trailMd}`);
    if (el) {
      mdLines.push(`- **① 大级别背景**：4h 收 \`${el.h4Close}\` vs EMA52 \`${el.h4Ema52}\`${el.h1Close !== null ? `；1h 收 \`${el.h1Close}\` vs EMA52 \`${el.h1Ema52}\`` : ''}`);
      mdLines.push(`- **② SMC 位置与防追高**：4h 近20根区间 \`${el.h4Low} ~ ${el.h4High}\`，位于 **${el.pdPct}%（${el.pdZone}）**；距本周期 EMA52 (\`${el.ema52}\`) **${el.distAtr} ATR**`);
      mdLines.push(`- **③ 破结构与信号K线**：收盘 \`${el.barClose}\` 突破前摆动位 \`${el.swingPx}\` (${el.swingTimeStr})；Brooks K线：${el.brooksSameDir ? '同向实体' : '反向实体'}`);
      mdLines.push(`- **④ K动 MACD**：DIF=\`${el.dif}\`, DEA=\`${el.dea}\`, 柱 \`${el.prevMacd} → ${el.macd}\` (${el.macdExpanding ? '放大' : '收缩'})`);
      mdLines.push(`- **⑤ 以损定仓**：结构极值 \`${el.stopExtreme}\` (${el.stopBarTimeStr}) + ${el.stopBufPct}%缓冲 → 风险 \`${it.riskUsd}U\` ÷ ${it.stopPct}% = \`${it.notionalUsd}U\``);
      if (el.crossCompare) {
        mdLines.push(`- **三版本对照**：v3.0 ${el.crossCompare.v30} ｜ v3.1 ${el.crossCompare.v31} ｜ v4.0 ${el.crossCompare.v40}`);
      }
    }
    if (it.status === 'open' && it.liveTrail) {
      mdLines.push(`- **持仓演变与平仓条件**：已持 ${it.barsHeld} 根K线（最高 +${it.maxFavR}R）；最新跟踪线 ${it.liveTrail.trailLineName}=\`${it.liveTrail.trailLineVal}\`；触发条件：${it.liveTrail.triggerDesc}`);
    } else if (xl) {
      mdLines.push(`- **平仓原因 (${it.exitReason})**：${xl.plainReason}`);
      mdLines.push(`- **${xl.reviewNote.startsWith('复盘归因：') ? '复盘归因**：' + xl.reviewNote.slice(5) : '复盘归因**：' + xl.reviewNote}`);
    }
    mdLines.push('');
  }

  fs.writeFileSync(path.join(WORK_DIR, 'LIVE_TRADE_JOURNAL.md'), mdLines.join('\n'));
}
