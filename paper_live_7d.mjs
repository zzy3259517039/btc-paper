import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORK_DIR = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(WORK_DIR, 'data');
const STATE_PATH = path.join(DATA_DIR, 'paper_live_state.json');
const LOG_PATH = path.join(DATA_DIR, 'paper_live_log.jsonl');

const BASE = 'https://fapi.binance.com';
const FALLBACK_BASE = 'https://data-api.binance.vision';
const SYMBOL = 'BTCUSDT';
const COST_PER_SIDE = 0.0007; // 0.14% round-trip
const INITIAL_EQUITY = 10000;
const BASE_RISK_PCT = 0.015;  // 推荐进阶档: 2h=1.5%, 1h=1.5%, 30m=0.9% (并发极值 3.9% <= 5%)

function toBjtStr(ms) { return new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' '); }
function logEvent(evt) {
  fs.appendFileSync(LOG_PATH, JSON.stringify({ bjt: toBjtStr(Date.now()), ...evt }) + '\n');
}

async function fetchJson(url) {
  for (let a = 0; a < 3; a++) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      if (a === 2) throw e;
      await new Promise(res => setTimeout(res, 500 * (a + 1)));
    }
  }
}

async function fetchLiveData() {
  const now = Date.now();
  let ticker, k30, k1h, k4h, k1d;
  try {
    [ticker, k30, k1h, k4h, k1d] = await Promise.all([
      fetchJson(`${BASE}/fapi/v1/ticker/price?symbol=${SYMBOL}`),
      fetchJson(`${BASE}/fapi/v1/klines?symbol=${SYMBOL}&interval=30m&limit=500`),
      fetchJson(`${BASE}/fapi/v1/klines?symbol=${SYMBOL}&interval=1h&limit=500`),
      fetchJson(`${BASE}/fapi/v1/klines?symbol=${SYMBOL}&interval=4h&limit=300`),
      fetchJson(`${BASE}/fapi/v1/klines?symbol=${SYMBOL}&interval=1d&limit=120`)
    ]);
  } catch (err) {
    console.warn(`[WARN] Primary Binance Futures API failed (${err.message}), falling back to global data-api.binance.vision...`);
    [ticker, k30, k1h, k4h, k1d] = await Promise.all([
      fetchJson(`${FALLBACK_BASE}/api/v3/ticker/price?symbol=${SYMBOL}`),
      fetchJson(`${FALLBACK_BASE}/api/v3/klines?symbol=${SYMBOL}&interval=30m&limit=500`),
      fetchJson(`${FALLBACK_BASE}/api/v3/klines?symbol=${SYMBOL}&interval=1h&limit=500`),
      fetchJson(`${FALLBACK_BASE}/api/v3/klines?symbol=${SYMBOL}&interval=4h&limit=300`),
      fetchJson(`${FALLBACK_BASE}/api/v3/klines?symbol=${SYMBOL}&interval=1d&limit=120`)
    ]);
  }
  const mapK = arr => arr.map(k => ({
    openTime: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5],
    closeTime: k[6], closed: k[6] < now
  })).filter(b => b.closed);

  const b30 = mapK(k30), b1h = mapK(k1h), b4h = mapK(k4h), b1d = mapK(k1d);
  // Synthesize causal 2h from closed 1h bars
  const b2h = [];
  let cur = null;
  for (const b of b1h) {
    const bucket = Math.floor(b.openTime / (2 * 3600000)) * (2 * 3600000);
    if (!cur || cur.openTime !== bucket) {
      if (cur && cur.count === 2) b2h.push(cur);
      cur = { openTime: bucket, closeTime: b.closeTime, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, closed: true, count: 1 };
    } else {
      cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; cur.v += b.v; cur.closeTime = b.closeTime; cur.count++;
    }
  }
  if (cur && cur.count === 2) b2h.push(cur);

  return { now, livePrice: +ticker.price, b30, b1h, b2h, b4h, b1d };
}

function calcEMA(vals, period) {
  const k = 2 / (period + 1), out = new Float64Array(vals.length);
  let ema = vals[0]; out[0] = ema;
  for (let i = 1; i < vals.length; i++) { ema = (vals[i] - ema) * k + ema; out[i] = ema; }
  return out;
}
function calcATR(bars, period = 14) {
  const out = new Float64Array(bars.length);
  let atr = bars[0].h - bars[0].l; out[0] = atr;
  for (let i = 1; i < bars.length; i++) {
    const tr = Math.max(bars[i].h - bars[i].l, Math.abs(bars[i].h - bars[i - 1].c), Math.abs(bars[i].l - bars[i - 1].c));
    atr = (atr * (period - 1) + tr) / period; out[i] = atr;
  }
  return out;
}
function calcSMA(vals, period) {
  const out = new Float64Array(vals.length);
  let sum = 0;
  for (let i = 0; i < vals.length; i++) {
    sum += vals[i];
    if (i >= period) sum -= vals[i - period];
    out[i] = sum / Math.min(i + 1, period);
  }
  return out;
}
function calcIndicators(bars) {
  const cl = bars.map(b => b.c), vol = bars.map(b => b.v || 0);
  const ema12 = calcEMA(cl, 12), ema26 = calcEMA(cl, 26);
  const ema24 = calcEMA(cl, 24), ema52 = calcEMA(cl, 52), ema60 = calcEMA(cl, 60);
  const dif = new Float64Array(cl.length);
  for (let i = 0; i < cl.length; i++) dif[i] = ema12[i] - ema26[i];
  const dea = calcEMA(dif, 9), macd = new Float64Array(cl.length), atr = calcATR(bars, 14);
  for (let i = 0; i < cl.length; i++) macd[i] = 2 * (dif[i] - dea[i]);
  const volMa20 = calcSMA(vol, 20);
  const atrPct = new Float64Array(bars.length);
  for (let i = 0; i < bars.length; i++) atrPct[i] = atr[i] / Math.max(1e-9, cl[i]);
  const atrPctBase = calcSMA(atrPct, 100);
  return { ema24, ema52, ema60, dif, dea, macd, atr, volMa20, atrPct, atrPctBase };
}
function alignHTF(baseBars, htfBars) {
  const idxMap = new Int32Array(baseBars.length).fill(-1);
  let h = 0;
  for (let i = 0; i < baseBars.length; i++) {
    const t = baseBars[i].closeTime;
    while (h + 1 < htfBars.length && htfBars[h + 1].closeTime <= t) h++;
    if (htfBars[h].closeTime <= t) idxMap[i] = h;
  }
  return idxMap;
}
function buildCausalSwings(bars, piv = 2) {
  const n = bars.length, swingH = new Array(n).fill(null), swingL = new Array(n).fill(null);
  let curH = null, curL = null;
  for (let i = 0; i < n; i++) {
    const p = i - piv;
    if (p >= piv) {
      let isH = true, isL = true;
      for (let k = 1; k <= piv; k++) {
        if (bars[p].h <= bars[p - k].h || bars[p].h < bars[p + k].h) isH = false;
        if (bars[p].l >= bars[p - k].l || bars[p].l > bars[p + k].l) isL = false;
      }
      if (isH) curH = { price: bars[p].h, idx: p };
      if (isL) curL = { price: bars[p].l, idx: p };
    }
    swingH[i] = curH; swingL[i] = curL;
  }
  return { swingH, swingL };
}

function buildEntryLogic(td, i, dir, stop, swH, swL, htf, cfg, accEquity, riskUsd, stopPct, notionalUsd, effLev, v6Meta = null) {
  const { trackId, bars, ind } = td;
  const b = bars[i];
  const pdPct = (htf.h4High > htf.h4Low) ? Number((((b.c - htf.h4Low) / (htf.h4High - htf.h4Low)) * 100).toFixed(1)) : 50;
  const pdZone = pdPct <= 22 ? '深度折价区(地板区)' : pdPct <= 45 ? '折价区(偏低)' : pdPct <= 55 ? '均衡区(中轴)' : pdPct <= 78 ? '溢价区(偏高)' : '深度溢价区(天花板区)';
  const distAtr = Number((Math.abs(b.c - ind.ema52[i]) / Math.max(1e-6, ind.atr[i])).toFixed(2));
  const swRef = dir === 'LONG' ? swH : swL;
  const swTimeStr = swRef ? toBjtStr(bars[swRef.idx].closeTime) : '-';

  // Find exact bar that produced structural stop
  let stopBarIdx = i;
  for (let k = Math.max(0, i - cfg.stopLookback); k <= i; k++) {
    if (dir === 'LONG' ? (bars[k].l < bars[stopBarIdx].l) : (bars[k].h > bars[stopBarIdx].h)) stopBarIdx = k;
  }
  const stopExtreme = dir === 'LONG' ? bars[stopBarIdx].l : bars[stopBarIdx].h;
  const stopBarTimeStr = toBjtStr(bars[stopBarIdx].closeTime);

  const brooksSameDir = dir === 'LONG' ? (b.c > b.o) : (b.c < b.o);
  const macdExpanding = dir === 'LONG' ? (ind.macd[i] > ind.macd[i - 1]) : (ind.macd[i] < ind.macd[i - 1]);
  const pdOk = dir === 'LONG' ? pdPct <= 78 : pdPct >= 22;
  const v31Pass = distAtr <= 2.5;
  const v40Pass = brooksSameDir && macdExpanding && pdOk;
  const h4AlignOk = dir === 'LONG' ? htf.h4EmaBull : htf.h4EmaBear;
  const d1OkFor30 = trackId !== '30m短轨' || (dir === 'LONG' ? htf.d1Bull : htf.d1Bear);
  const v50Pass = v40Pass && h4AlignOk && d1OkFor30;

  const v40Fails = [];
  if (!pdOk) v40Fails.push(`4h区间位置 ${pdPct}%（${dir === 'LONG' ? '>78%高位防追多' : '<22%地板防追空'}）`);
  if (!brooksSameDir) v40Fails.push(`信号K线为${b.c >= b.o ? '阳线' : '阴线'}（与${dir}方向相反）`);
  if (!macdExpanding) v40Fails.push(`MACD柱未向${dir}方向放大`);
  const v50Fails = [...v40Fails];
  if (!h4AlignOk) v50Fails.push(`4h均线未同向排列(EMA24 vs EMA52缠绕洗盘)`);
  if (!d1OkFor30) v50Fails.push(`30m短轨逆日线1d EMA52主趋势`);

  return {
    h4Close: Number(htf.h4Close.toFixed(1)),
    h4Ema52: Number(htf.h4Ema52.toFixed(1)),
    h1Close: htf.h1Close !== null ? Number(htf.h1Close.toFixed(1)) : null,
    h1Ema52: htf.h1Ema52 !== null ? Number(htf.h1Ema52.toFixed(1)) : null,
    h4High: Number(htf.h4High.toFixed(1)),
    h4Low: Number(htf.h4Low.toFixed(1)),
    pdPct, pdZone,
    swingPx: swRef ? Number(swRef.price.toFixed(1)) : null,
    swingTimeStr: swTimeStr,
    barOpen: Number(b.o.toFixed(1)),
    barClose: Number(b.c.toFixed(1)),
    barHigh: Number(b.h.toFixed(1)),
    barLow: Number(b.l.toFixed(1)),
    brooksSameDir,
    ema24: Number(ind.ema24[i].toFixed(1)),
    ema52: Number(ind.ema52[i].toFixed(1)),
    ema60: Number(ind.ema60[i].toFixed(1)),
    atr: Number(ind.atr[i].toFixed(1)),
    distAtr,
    dif: Number(ind.dif[i].toFixed(2)),
    dea: Number(ind.dea[i].toFixed(2)),
    macd: Number(ind.macd[i].toFixed(2)),
    prevMacd: Number(ind.macd[i - 1].toFixed(2)),
    macdExpanding,
    stopExtreme: Number(stopExtreme.toFixed(1)),
    stopBarTimeStr,
    stopLookback: cfg.stopLookback,
    stopBufPct: Number((cfg.stopBuf * 100).toFixed(2)),
    trailRule: cfg.trail === 'ema60' ? `${trackId.slice(0, 3)} EMA60` : `${trackId.slice(0, 3)} EMA52`,
    accEquityAtEntry: Number(accEquity.toFixed(2)),
    riskPct: Number((BASE_RISK_PCT * cfg.riskWeight * 100).toFixed(2)),
    riskUsd, stopPct, notionalUsd, effLev,
    crossCompare: {
      v30: '放行（满足大级别EMA52 + BOS破结构 + MACD同向）',
      v31: v31Pass ? `放行（距本周期EMA52仅 ${distAtr} ATR ≤ 2.5 ATR）` : `拦截（距本周期EMA52达 ${distAtr} ATR > 2.5 ATR，触发防追高）`,
      v40: v40Pass ? `放行（4h位置 ${pdPct}% 合格 + Brooks同向K线 + MACD柱放大）` : `拦截（${v40Fails.join('；')}）`,
      v50: v50Pass ? `放行（v4条件全过 + 4h趋势排列 + ${trackId === '30m短轨' ? '顺日线1d主趋势 + ' : ''}2.5R后切EMA24锁利）` : `拦截（${v50Fails.join('；')}）`,
      v60: v50Pass ? `放行（v5条件全过 + 终极三维动态仓位${v6Meta ? `：K动${v6Meta.kMult}x × PA饱满${v6Meta.paMult}x × SMC扫流动性${v6Meta.smcMult}x = ${v6Meta.v6Mult}x` : ''}）` : `拦截（${v50Fails.join('；')}）`,
      v61: (v50Pass && distAtr <= 3.5) ? `放行（v6全过 + 防追高 ${distAtr}ATR≤3.5 + ≥1.2R小转大急刹保护）` : `拦截（${!v50Pass ? v50Fails.join('；') : `距本周期EMA52达 ${distAtr}ATR > 3.5ATR 极端追高否决`}）`,
      v62: (v50Pass && distAtr <= 3.5 && ![0, 6].includes(new Date(b.closeTime).getUTCDay())) ? `放行（v6.1全过 + 工作日流动性确认 + CTA逆波动率缩放）` : `拦截（${[0, 6].includes(new Date(b.closeTime).getUTCDay()) ? 'UTC周末低流动性休市屏蔽' : !v50Pass ? v50Fails.join('；') : `距EMA52达 ${distAtr}ATR > 3.5ATR`}）`
    },
    v6Meta
  };
}

function buildExitLogic(td, i, pos, exitPx, reason) {
  const b = td.bars[i];
  const trailLineName = td.cfg.trail === 'ema60' ? 'EMA60' : 'EMA52';
  const trailLineVal = Number((td.cfg.trail === 'ema60' ? td.ind.ema60[i] : td.ind.ema52[i]).toFixed(1));
  const maxFavR = Number((pos.maxFavR || 0).toFixed(2));
  const isLong = pos.dir === 'LONG';

  let plainReason = '';
  let reviewNote = '';
  if (reason.includes('STOP_LOSS') || reason.includes('+SL')) {
    plainReason = `K线盘中${isLong ? '最低触及 ' + b.l : '最高触及 ' + b.h}，跌破/突破结构止损位 ${pos.stop}，严格按原结构止损离场。`;
    reviewNote = pos.entryLogic && ((isLong && pos.entryLogic.pdPct > 78) || (!isLong && pos.entryLogic.pdPct < 22))
      ? `复盘归因：开仓时4h位置处于 ${pos.entryLogic.pdPct}%（${pos.entryLogic.pdZone}），属于极端位置追单，因此 v4.0 规则提前过滤掉了这笔亏损单。`
      : `复盘归因：持仓期间最高浮盈仅 ${maxFavR}R，结构破坏后按原止损截断亏损，属于正常系统试错成本。`;
  } else if (reason.includes('STL_GUARD')) {
    const ema24Val = Number(td.ind.ema24[i].toFixed(1));
    plainReason = `持仓曾浮盈达 ${maxFavR}R（≥1.2R），随后本周期出现反向放量饱满K线直接收盘${isLong ? '砸穿' : '拉破'} EMA24 (${ema24Val})，触发 v6.1「小转大急刹保护」提前锁利离场。`;
    reviewNote = `复盘归因：按课14「小转大」风控提前在 EMA24 锁利，避免浮盈回吐成亏损。`;
  } else if (reason.includes('TRAIL_EMA')) {
    plainReason = `持仓满 ${pos.barsHeld} 根K线后，收盘价 ${b.c} ${isLong ? '跌破' : '站回'}本周期跟踪线 ${trailLineName} (${trailLineVal})，触发均线跟踪离场。`;
    const savedVsSl = pos.dir === 'LONG' ? (exitPx - pos.stop) / pos.initRisk : (pos.stop - exitPx) / pos.initRisk;
    if ((isLong && exitPx > pos.entry) || (!isLong && exitPx < pos.entry)) {
      reviewNote = `复盘归因：成功吃到波段趋势，持仓最高浮盈曾达 ${maxFavR}R，最终通过 ${trailLineName} 动态移动止盈锁住利润。`;
    } else {
      const pdWarn = pos.entryLogic && ((isLong && pos.entryLogic.pdPct > 78) || (!isLong && pos.entryLogic.pdPct < 22))
        ? `另：开仓位于4h ${pos.entryLogic.pdPct}%（${pos.entryLogic.pdZone}），v4.0 已成功拦截该笔单。`
        : '';
      reviewNote = `复盘归因：行情未能延续（最高浮盈仅 ${maxFavR}R），但 ${trailLineName} 提前止损离场，比硬扛到原止损 ${pos.stop} 少亏了约 ${Math.max(0, savedVsSl).toFixed(2)}R。${pdWarn}`;
    }
  } else {
    plainReason = `持仓达到最大周期上限 (${td.cfg.maxBars} 根K线)，按时间止损收盘价 ${b.c} 平仓。`;
    reviewNote = `复盘归因：长时间横盘未走出单边，释放保证金与风险额度。`;
  }

  return {
    exitBarOpen: Number(b.o.toFixed(1)),
    exitBarHigh: Number(b.h.toFixed(1)),
    exitBarLow: Number(b.l.toFixed(1)),
    exitBarClose: Number(b.c.toFixed(1)),
    trailLineName, trailLineVal,
    barsHeld: pos.barsHeld,
    maxFavR,
    partialTaken: !!pos.partialTaken,
    partialPx: pos.partialPx || 0,
    partialTimeStr: pos.partialTimeStr || '',
    partialRealizedUsd: pos.partialRealizedUsd || 0,
    plainReason,
    reviewNote
  };
}

function advanceAccount(accName, acc, tracksData, endTime, mode) {
  const isV31 = mode === 'v31', isV40 = mode === 'v40', isV50 = mode === 'v50', isV60 = mode === 'v60', isV61 = mode === 'v61', isV62 = mode === 'v62', isV63 = mode === 'v63', isV64 = mode === 'v64';
  const isV62Plus = isV62 || isV63 || isV64;
  const isV61Plus = isV61 || isV62Plus;
  const isV6Family = isV60 || isV61Plus;
  const isV5OrV6 = isV50 || isV6Family;
  const actions = [];
  for (const td of tracksData) {
    const { trackId, bars, ind, sw, htfChecks, cfg } = td;
    const lastTs = acc.lastProcessedCloseTime[trackId] || 0;
    for (let i = 80; i < bars.length; i++) {
      const b = bars[i], p = bars[i - 1];
      if (b.closeTime <= lastTs) continue;
      if (b.closeTime > endTime) break;

      let pos = acc.positions[trackId];
      if (pos) {
        pos.barsHeld = (pos.barsHeld || 0) + 1;
        let exitPx = null, reason = null;
        const fav = pos.dir === 'LONG' ? (b.h - pos.entry) / pos.initRisk : (pos.entry - b.l) / pos.initRisk;
        pos.maxFavR = Number(Math.max(pos.maxFavR || 0, fav).toFixed(2));
        const stopHit = pos.dir === 'LONG' ? (b.l <= pos.stop) : (b.h >= pos.stop);

        if (stopHit) {
          exitPx = pos.stop;
          reason = pos.partialTaken ? 'PARTIAL_0.8R+SL' : 'STOP_LOSS';
        } else {
          if (isV31 && !pos.partialTaken && fav >= 0.8) {
            pos.partialTaken = true;
            pos.partialPx = Number((pos.dir === 'LONG' ? pos.entry + 0.8 * pos.initRisk : pos.entry - 0.8 * pos.initRisk).toFixed(1));
            pos.partialTimeStr = toBjtStr(b.closeTime);
            const g1 = pos.dir === 'LONG' ? (pos.partialPx - pos.entry) : (pos.entry - pos.partialPx);
            const r1 = (g1 - (pos.entry + pos.partialPx) * COST_PER_SIDE) / pos.initRisk;
            const realizedPartUsd = Number((pos.riskUsd * 0.5 * r1).toFixed(2));
            acc.equity = Number((acc.equity + realizedPartUsd).toFixed(2));
            pos.partialRealizedUsd = realizedPartUsd;
            pos.partialR = Number(r1.toFixed(3));
            actions.push({ acc: accName, type: 'PARTIAL_TP', track: trackId, dir: pos.dir, px: pos.partialPx, pnlUsd: realizedPartUsd, time: toBjtStr(b.closeTime) });
            logEvent({ acc: accName, type: 'PARTIAL_TP', track: trackId, dir: pos.dir, px: pos.partialPx, pnlUsd: realizedPartUsd, barClose: toBjtStr(b.closeTime) });
          }
          let stlHit = false;
          if (isV61Plus && (pos.maxFavR || 0) >= 1.2 && pos.barsHeld >= 3) {
            const rngBar = Math.max(1e-9, b.h - b.l);
            const br = Math.abs(b.c - b.o) / rngBar;
            const vr = ind.volMa20[i] > 0 ? (b.v || 0) / ind.volMa20[i] : 1;
            if (pos.dir === 'LONG' && b.c < b.o && b.c < ind.ema24[i] && br >= 0.55 && vr >= 1.5) stlHit = true;
            if (pos.dir === 'SHORT' && b.c > b.o && b.c > ind.ema24[i] && br >= 0.55 && vr >= 1.5) stlHit = true;
          }
          const v5Tight = isV5OrV6 && (pos.maxFavR || 0) >= 2.5;
          const trailLine = v5Tight ? ind.ema24[i] : (cfg.trail === 'ema60' ? ind.ema60[i] : ind.ema52[i]);
          const trailName = v5Tight ? 'TRAIL_EMA24_LOCK' : (cfg.trail === 'ema60' ? 'TRAIL_EMA60' : 'TRAIL_EMA52');
          if (stlHit) {
            exitPx = b.c; reason = 'STL_GUARD_EMA24';
          } else if (pos.dir === 'LONG') {
            if (b.c < trailLine && pos.barsHeld >= 3) { exitPx = b.c; reason = pos.partialTaken ? `PARTIAL_0.8R+${trailName}` : trailName; }
            else if (pos.barsHeld >= cfg.maxBars) { exitPx = b.c; reason = 'TIME'; }
          } else {
            if (b.c > trailLine && pos.barsHeld >= 3) { exitPx = b.c; reason = pos.partialTaken ? `PARTIAL_0.8R+${trailName}` : trailName; }
            else if (pos.barsHeld >= cfg.maxBars) { exitPx = b.c; reason = 'TIME'; }
          }
        }

        if (exitPx !== null) {
          const remainFrac = pos.partialTaken ? 0.5 : 1.0;
          const g2 = pos.dir === 'LONG' ? (exitPx - pos.entry) : (pos.entry - exitPx);
          const r2 = (g2 - (pos.entry + exitPx) * COST_PER_SIDE) / pos.initRisk;
          const remUsd = Number((pos.riskUsd * remainFrac * r2).toFixed(2));
          const eqBeforeClose = acc.equity;
          acc.equity = Number((acc.equity + remUsd).toFixed(2));
          const totalUsd = Number(((pos.partialRealizedUsd || 0) + remUsd).toFixed(2));
          const totalNetR = Number((pos.partialTaken ? (0.5 * pos.partialR + 0.5 * r2) : r2).toFixed(3));
          const exitLogic = buildExitLogic(td, i, pos, exitPx, reason);
          acc.trades.push({
            track: trackId, dir: pos.dir,
            entryTimeStr: pos.entryTimeStr, exitTimeStr: toBjtStr(b.closeTime),
            entryPrice: pos.entry, stopPrice: pos.stop, exitPrice: Number(exitPx.toFixed(1)),
            stopPct: pos.stopPct, notionalUsd: pos.notionalUsd, btcQty: pos.btcQty, effLev: pos.effLev,
            riskUsd: pos.riskUsd, netR: totalNetR, pnlUsd: totalUsd, exitReason: reason, reason: pos.reason,
            entryLogic: pos.entryLogic || null,
            exitLogic
          });
          acc.positions[trackId] = null;
          acc.cooldownBars[trackId] = 2;
          // v5.0/v6.0 防黑天鹅熔断：滚动 24h 已实现亏超净值 4% -> 停开新仓 24h
          if (isV5OrV6) {
            if (!acc.recentCloses) acc.recentCloses = [];
            acc.recentCloses.push({ time: b.closeTime, pnlUsd: totalUsd });
            const cutoff = b.closeTime - 24 * 3600000;
            acc.recentCloses = acc.recentCloses.filter(x => x.time >= cutoff);
            const sum24h = acc.recentCloses.reduce((a, x) => a + x.pnlUsd, 0);
            if (sum24h <= -eqBeforeClose * 0.04 && b.closeTime >= (acc.cbUntil || 0)) {
              acc.cbUntil = b.closeTime + 24 * 3600000;
              logEvent({ acc: accName, type: 'CIRCUIT_BREAKER', sum24h: Number(sum24h.toFixed(2)), cbUntil: toBjtStr(acc.cbUntil), barClose: toBjtStr(b.closeTime) });
            }
          }
          actions.push({ acc: accName, type: 'CLOSE', track: trackId, dir: pos.dir, exitPx, totalNetR, pnlUsd: totalUsd, reason, time: toBjtStr(b.closeTime) });
          logEvent({ acc: accName, type: 'CLOSE', track: trackId, dir: pos.dir, exitPx, totalNetR, pnlUsd: totalUsd, reason, barClose: toBjtStr(b.closeTime) });
        }
        acc.lastProcessedCloseTime[trackId] = b.closeTime;
        continue;
      }

      if ((acc.cooldownBars[trackId] || 0) > 0) {
        acc.cooldownBars[trackId]--;
        acc.lastProcessedCloseTime[trackId] = b.closeTime;
        continue;
      }
      if (isV5OrV6 && acc.cbUntil && b.closeTime < acc.cbUntil) {
        acc.lastProcessedCloseTime[trackId] = b.closeTime;
        continue;
      }
      if (isV62Plus) {
        const utcDay = new Date(b.closeTime).getUTCDay();
        if (utcDay === 0 || utcDay === 6) {
          acc.lastProcessedCloseTime[trackId] = b.closeTime;
          continue;
        }
      }

      const swH = sw.swingH[i], swL = sw.swingL[i];
      if (swH && swL) {
        const htf = htfChecks(i);
        const { bull, bear, h4High, h4Low, h4EmaBull, h4EmaBear, d1Bull, d1Bear, h4MacdBull, h4MacdBear } = htf;
        const rng = Math.max(1e-9, b.h - b.l);
        const bodyRatio = Number((Math.abs(b.c - b.o) / rng).toFixed(2));
        let sweptLow = false, sweptHigh = false;
        for (let k = Math.max(80, i - 6); k <= i; k++) {
          const kSwL = sw.swingL[k - 1];
          if (kSwL && bars[k].l < kSwL.price && bars[k].c > kSwL.price) sweptLow = true;
          const kSwH = sw.swingH[k - 1];
          if (kSwH && bars[k].h > kSwH.price && bars[k].c < kSwH.price) sweptHigh = true;
        }
        let sig = null;
        if (bull && b.c > swH.price && p.c <= swH.price && b.c > ind.ema52[i] && ind.dif[i] > ind.dea[i]) {
          const zOk = !cfg.zeroAxisFilter || ind.dif[i] > 0 || ind.ema24[i] > ind.ema52[i];
          const acOk = !isV31 || (b.c - ind.ema52[i]) <= 2.5 * ind.atr[i];
          const v61ChaseOk = !isV61Plus || (b.c - ind.ema52[i]) <= 3.5 * ind.atr[i];
          const v4Ok = !(isV40 || isV5OrV6) || (b.c > b.o && ind.macd[i] > ind.macd[i - 1] && !(h4High > h4Low && (b.c - h4Low) / (h4High - h4Low) > 0.78));
          const v5Ok = !isV5OrV6 || (h4EmaBull && (trackId !== '30m短轨' || d1Bull));
          if (zOk && acOk && v61ChaseOk && v4Ok && v5Ok) {
            const stop = Math.min(...bars.slice(i - cfg.stopLookback, i + 1).map(x => x.l)) * (1 - cfg.stopBuf);
            const dif3 = ind.dif[i] > 0 && ind.dif[i - 1] > 0 && ind.dif[i - 2] > 0;
            const kMult = (dif3 && h4MacdBull) ? 1.3 : ((dif3 || h4MacdBull) ? 1.0 : 0.65);
            const paMult = bodyRatio >= 0.50 ? 1.10 : 0.90;
            const smcMult = sweptLow ? 1.20 : 0.95;
            const baseV6Mult = Number((kMult * paMult * smcMult).toFixed(3));
            const volRatioLocal = ind.atrPctBase[i] > 0 ? ind.atrPct[i] / ind.atrPctBase[i] : 1;
            const invVolMult = isV62Plus ? Number(Math.max(0.75, Math.min(1.25, 1 / Math.max(0.5, volRatioLocal))).toFixed(3)) : 1.0;
            const v6Mult = Number((baseV6Mult * invVolMult).toFixed(3));
            const v6Meta = isV6Family ? { dif3, h4Macd: !!h4MacdBull, bodyRatio, sweptLiq: sweptLow, kMult, paMult, smcMult, invVolMult, v6Mult } : null;
            sig = { dir: 'LONG', stop, v6Meta, reason: `${trackId}顺势BOS破高 ${swH.price}${isV31 ? ' + 防追高' : isV64 ? ` + v6.4精控版(${baseV6Mult}x×逆波动${invVolMult}x=${v6Mult}x + 工作日 + 止损≤2.5%)` : isV63 ? ` + v6.3趋势引擎(${baseV6Mult}x×逆波动${invVolMult}x=${v6Mult}x + 工作日)` : isV62 ? ` + v6.2机构版(${baseV6Mult}x×逆波动${invVolMult}x=${v6Mult}x + 工作日过滤)` : isV61 ? ` + v6.1进化(${v6Mult}x + 防追高≤3.5ATR + 小转大保护)` : isV60 ? ` + v6融合(${v6Mult}x: K动${kMult}·PA${paMult}·SMC${smcMult})` : isV50 ? ' + v5趋势排列+锁利' : isV40 ? ' + 四法PD/K柱' : ''}` };
          }
        } else if (bear && b.c < swL.price && p.c >= swL.price && b.c < ind.ema52[i] && ind.dif[i] < ind.dea[i]) {
          const zOk = !cfg.zeroAxisFilter || ind.dif[i] < 0 || ind.ema24[i] < ind.ema52[i];
          const acOk = !isV31 || (ind.ema52[i] - b.c) <= 2.5 * ind.atr[i];
          const v61ChaseOk = !isV61Plus || (ind.ema52[i] - b.c) <= 3.5 * ind.atr[i];
          const v4Ok = !(isV40 || isV5OrV6) || (b.c < b.o && ind.macd[i] < ind.macd[i - 1] && !(h4High > h4Low && (b.c - h4Low) / (h4High - h4Low) < 0.22));
          const v5Ok = !isV5OrV6 || (h4EmaBear && (trackId !== '30m短轨' || d1Bear));
          if (zOk && acOk && v61ChaseOk && v4Ok && v5Ok) {
            const stop = Math.max(...bars.slice(i - cfg.stopLookback, i + 1).map(x => x.h)) * (1 + cfg.stopBuf);
            const dif3 = ind.dif[i] < 0 && ind.dif[i - 1] < 0 && ind.dif[i - 2] < 0;
            const kMult = (dif3 && h4MacdBear) ? 1.3 : ((dif3 || h4MacdBear) ? 1.0 : 0.65);
            const paMult = bodyRatio >= 0.50 ? 1.10 : 0.90;
            const smcMult = sweptHigh ? 1.20 : 0.95;
            const baseV6Mult = Number((kMult * paMult * smcMult).toFixed(3));
            const volRatioLocal = ind.atrPctBase[i] > 0 ? ind.atrPct[i] / ind.atrPctBase[i] : 1;
            const invVolMult = isV62Plus ? Number(Math.max(0.75, Math.min(1.25, 1 / Math.max(0.5, volRatioLocal))).toFixed(3)) : 1.0;
            const v6Mult = Number((baseV6Mult * invVolMult).toFixed(3));
            const v6Meta = isV6Family ? { dif3, h4Macd: !!h4MacdBear, bodyRatio, sweptLiq: sweptHigh, kMult, paMult, smcMult, invVolMult, v6Mult } : null;
            sig = { dir: 'SHORT', stop, v6Meta, reason: `${trackId}顺势BOS破低 ${swL.price}${isV31 ? ' + 防追高' : isV64 ? ` + v6.4精控版(${baseV6Mult}x×逆波动${invVolMult}x=${v6Mult}x + 工作日 + 止损≤2.5%)` : isV63 ? ` + v6.3趋势引擎(${baseV6Mult}x×逆波动${invVolMult}x=${v6Mult}x + 工作日)` : isV62 ? ` + v6.2机构版(${baseV6Mult}x×逆波动${invVolMult}x=${v6Mult}x + 工作日过滤)` : isV61 ? ` + v6.1进化(${v6Mult}x + 防追高≤3.5ATR + 小转大保护)` : isV60 ? ` + v6融合(${v6Mult}x: K动${kMult}·PA${paMult}·SMC${smcMult})` : isV50 ? ' + v5趋势排列+锁利' : isV40 ? ' + 四法PD/K柱' : ''}` };
          }
        }
        if (sig) {
          const entry = b.c, initRisk = Math.abs(entry - sig.stop);
          const effectiveMaxStop = isV64 ? 0.025 : cfg.maxStop;
          if (initRisk > entry * cfg.minStop && initRisk < entry * effectiveMaxStop) {
            const stopPct = initRisk / entry;
            const mult = sig.v6Meta ? sig.v6Meta.v6Mult : 1.0;
            let riskUsd = Number((acc.equity * BASE_RISK_PCT * cfg.riskWeight * mult).toFixed(2));
            let notionalUsd = Math.round(riskUsd / stopPct);
            let levCapNote = '';
            if (isV5OrV6) {
              const curOpenNotional = Object.values(acc.positions || {}).filter(Boolean).reduce((s, x) => s + (x.notionalUsd || 0), 0);
              const capNotional = Math.max(0, acc.equity * 2.0 - curOpenNotional);
              if (notionalUsd > capNotional) {
                if (capNotional < acc.equity * 0.1) {
                  acc.lastProcessedCloseTime[trackId] = b.closeTime;
                  continue;
                }
                const scale = capNotional / notionalUsd;
                notionalUsd = Math.round(capNotional);
                riskUsd = Number((riskUsd * scale).toFixed(2));
                levCapNote = ' [防黑天鹅2.0x杠杆限额缩仓]';
              }
            }
            const btcQty = Number((notionalUsd / entry).toFixed(4));
            const effLev = Number((notionalUsd / acc.equity).toFixed(2));
            const entryLogic = buildEntryLogic(td, i, sig.dir, sig.stop, swH, swL, htf, cfg, acc.equity, riskUsd, Number((stopPct * 100).toFixed(2)), notionalUsd, effLev, sig.v6Meta);
            acc.positions[trackId] = {
              track: trackId, riskWeight: cfg.riskWeight, dir: sig.dir,
              entry: Number(entry.toFixed(1)), stop: Number(sig.stop.toFixed(1)),
              initRisk, stopPct: Number((stopPct * 100).toFixed(2)),
              riskUsd, notionalUsd, btcQty, effLev,
              entryTime: b.closeTime, entryTimeStr: toBjtStr(b.closeTime),
              barsHeld: 0, maxFavR: 0, partialTaken: false, partialPx: 0, partialRealizedUsd: 0, reason: sig.reason + levCapNote,
              entryLogic
            };
            actions.push({ acc: accName, type: 'OPEN', track: trackId, dir: sig.dir, entry, stop: Number(sig.stop.toFixed(1)), notionalUsd, effLev, time: toBjtStr(b.closeTime) });
            logEvent({ acc: accName, type: 'OPEN', track: trackId, dir: sig.dir, entry, stop: Number(sig.stop.toFixed(1)), notionalUsd, effLev, barClose: toBjtStr(b.closeTime) });
          }
        }
      }
      acc.lastProcessedCloseTime[trackId] = b.closeTime;
    }
  }
  return actions;
}

function advanceChanHub4h(accName, acc, b4h, i4h, endTime) {
  const trackId = '4h震荡轨';
  const cfg = { boxN: 20, maxSpreadAtr: 1.5, atrBuf: 0.5, tpR: 2.0, minWick: 0.25, maxBars: 42, minStop: 0.005, maxStop: 0.08, riskWeight: 0.8 };
  const actions = [];
  if (!acc.positions) acc.positions = {};
  if (!(trackId in acc.positions)) acc.positions[trackId] = null;
  if (!acc.cooldownBars) acc.cooldownBars = {};
  if (!(trackId in acc.cooldownBars)) acc.cooldownBars[trackId] = 0;
  if (!acc.lastProcessedCloseTime) acc.lastProcessedCloseTime = {};
  const lastTs = acc.lastProcessedCloseTime[trackId] || b4h[b4h.length - 1].closeTime;

  for (let i = 60; i < b4h.length; i++) {
    const b = b4h[i];
    if (b.closeTime <= lastTs) continue;
    if (b.closeTime > endTime) break;

    const pos = acc.positions[trackId];
    if (pos) {
      pos.barsHeld = (pos.barsHeld || 0) + 1;
      const fav = pos.dir === 'LONG' ? (b.h - pos.entry) / pos.initRisk : (pos.entry - b.l) / pos.initRisk;
      pos.maxFavR = Number(Math.max(pos.maxFavR || 0, fav).toFixed(2));
      let exitPx = null, reason = null;
      const stopHit = pos.dir === 'LONG' ? (b.l <= pos.stop) : (b.h >= pos.stop);
      if (stopHit) { exitPx = pos.stop; reason = 'STOP_LOSS'; }
      else if (pos.dir === 'LONG' && b.h >= pos.tpPx) { exitPx = pos.tpPx; reason = 'TP_2R_HUB'; }
      else if (pos.dir === 'SHORT' && b.l <= pos.tpPx) { exitPx = pos.tpPx; reason = 'TP_2R_HUB'; }
      else if (pos.barsHeld >= cfg.maxBars) { exitPx = b.c; reason = 'TIME'; }

      if (exitPx !== null) {
        const gross = pos.dir === 'LONG' ? (exitPx - pos.entry) : (pos.entry - exitPx);
        const netR = Number(((gross - (pos.entry + exitPx) * COST_PER_SIDE) / pos.initRisk).toFixed(3));
        const pnlUsd = Number((pos.riskUsd * netR).toFixed(2));
        const eqBeforeClose = acc.equity;
        acc.equity = Number((acc.equity + pnlUsd).toFixed(2));
        acc.trades.push({
          track: trackId, dir: pos.dir,
          entryTimeStr: pos.entryTimeStr, exitTimeStr: toBjtStr(b.closeTime),
          entryPrice: pos.entry, stopPrice: pos.stop, exitPrice: Number(exitPx.toFixed(1)),
          stopPct: pos.stopPct, notionalUsd: pos.notionalUsd, btcQty: pos.btcQty, effLev: pos.effLev,
          riskUsd: pos.riskUsd, netR, pnlUsd, exitReason: reason, reason: pos.reason,
          entryLogic: null,
          exitLogic: {
            exitBarOpen: Number(b.o.toFixed(1)), exitBarHigh: Number(b.h.toFixed(1)), exitBarLow: Number(b.l.toFixed(1)), exitBarClose: Number(b.c.toFixed(1)),
            trailLineName: `固定2R止盈(${pos.tpPx})`, trailLineVal: pos.tpPx, barsHeld: pos.barsHeld, maxFavR: pos.maxFavR,
            partialTaken: false, partialPx: 0, partialTimeStr: '', partialRealizedUsd: 0,
            plainReason: reason === 'TP_2R_HUB' ? `触及 4h 中枢回归 2.0R 止盈位 ${pos.tpPx}，落袋为安。` : reason === 'STOP_LOSS' ? `触及防二探结构止损 ${pos.stop}，严格截断亏损。` : `持仓满 42 根 4h K线，按时间止损平仓。`,
            reviewNote: '4h 缠论中枢震荡轨（7×24 全天候，与趋势轨低相关互补）。'
          }
        });
        acc.positions[trackId] = null;
        acc.cooldownBars[trackId] = 1;
        if (!acc.recentCloses) acc.recentCloses = [];
        acc.recentCloses.push({ time: b.closeTime, pnlUsd });
        const cutoff = b.closeTime - 24 * 3600000;
        acc.recentCloses = acc.recentCloses.filter(x => x.time >= cutoff);
        const sum24h = acc.recentCloses.reduce((a, x) => a + x.pnlUsd, 0);
        if (sum24h <= -eqBeforeClose * 0.04 && b.closeTime >= (acc.cbUntil || 0)) {
          acc.cbUntil = b.closeTime + 24 * 3600000;
          logEvent({ acc: accName, type: 'CIRCUIT_BREAKER', sum24h: Number(sum24h.toFixed(2)), cbUntil: toBjtStr(acc.cbUntil), barClose: toBjtStr(b.closeTime) });
        }
        actions.push({ acc: accName, type: 'CLOSE', track: trackId, dir: pos.dir, exitPx, totalNetR: netR, pnlUsd, reason, time: toBjtStr(b.closeTime) });
        logEvent({ acc: accName, type: 'CLOSE', track: trackId, dir: pos.dir, exitPx, totalNetR: netR, pnlUsd, reason, barClose: toBjtStr(b.closeTime) });
      }
      acc.lastProcessedCloseTime[trackId] = b.closeTime;
      continue;
    }

    if ((acc.cooldownBars[trackId] || 0) > 0) {
      acc.cooldownBars[trackId]--;
      acc.lastProcessedCloseTime[trackId] = b.closeTime;
      continue;
    }
    if (acc.cbUntil && b.closeTime < acc.cbUntil) {
      acc.lastProcessedCloseTime[trackId] = b.closeTime;
      continue;
    }

    const spreadAtr = Math.abs(i4h.ema24[i] - i4h.ema52[i]) / Math.max(1e-9, i4h.atr[i]);
    if (spreadAtr <= cfg.maxSpreadAtr) {
      let hiN = -Infinity, loN = Infinity;
      for (let k = i - cfg.boxN; k < i; k++) { if (b4h[k].h > hiN) hiN = b4h[k].h; if (b4h[k].l < loN) loN = b4h[k].l; }
      const rng = Math.max(1e-9, b.h - b.l);
      const lowerWick = (Math.min(b.o, b.c) - b.l) / rng;
      const upperWick = (b.h - Math.max(b.o, b.c)) / rng;
      const volRatio = i4h.atrPctBase[i] > 0 ? i4h.atrPct[i] / i4h.atrPctBase[i] : 1;
      const invVolMult = Number(Math.max(0.75, Math.min(1.25, 1 / Math.max(0.5, volRatio))).toFixed(3));

      let sig = null;
      if (b.l < loN && b.c > loN && b.c >= b.o && lowerWick >= cfg.minWick) {
        sig = { dir: 'LONG', stop: b.l - i4h.atr[i] * cfg.atrBuf, reason: `4h缠论中枢震荡轨(刺破20根箱底${loN.toFixed(1)}阳线收回+下影${Math.round(lowerWick * 100)}%+0.5ATR防二探+2R止盈, 逆波动${invVolMult}x)` };
      } else if (b.h > hiN && b.c < hiN && b.c <= b.o && upperWick >= cfg.minWick) {
        sig = { dir: 'SHORT', stop: b.h + i4h.atr[i] * cfg.atrBuf, reason: `4h缠论中枢震荡轨(刺破20根箱顶${hiN.toFixed(1)}阴线收回+上影${Math.round(upperWick * 100)}%+0.5ATR防二探+2R止盈, 逆波动${invVolMult}x)` };
      }
      if (sig) {
        const entry = b.c, initRisk = Math.abs(entry - sig.stop);
        if (initRisk > entry * cfg.minStop && initRisk < entry * cfg.maxStop) {
          const stopPct = initRisk / entry;
          let riskUsd = Number((acc.equity * BASE_RISK_PCT * cfg.riskWeight * invVolMult).toFixed(2));
          let notionalUsd = Math.round(riskUsd / stopPct);
          let levCapNote = '';
          const curOpenNotional = Object.values(acc.positions || {}).filter(Boolean).reduce((s, x) => s + (x.notionalUsd || 0), 0);
          const capNotional = Math.max(0, acc.equity * 2.0 - curOpenNotional);
          if (notionalUsd > capNotional) {
            if (capNotional < acc.equity * 0.1) { acc.lastProcessedCloseTime[trackId] = b.closeTime; continue; }
            const scale = capNotional / notionalUsd;
            notionalUsd = Math.round(capNotional);
            riskUsd = Number((riskUsd * scale).toFixed(2));
            levCapNote = ' [防黑天鹅2.0x杠杆限额缩仓]';
          }
          const tpPx = Number((sig.dir === 'LONG' ? entry + initRisk * cfg.tpR : entry - initRisk * cfg.tpR).toFixed(1));
          const btcQty = Number((notionalUsd / entry).toFixed(4));
          const effLev = Number((notionalUsd / acc.equity).toFixed(2));
          acc.positions[trackId] = {
            track: trackId, riskWeight: cfg.riskWeight, dir: sig.dir,
            entry: Number(entry.toFixed(1)), stop: Number(sig.stop.toFixed(1)), tpPx,
            initRisk, stopPct: Number((stopPct * 100).toFixed(2)),
            riskUsd, notionalUsd, btcQty, effLev,
            entryTime: b.closeTime, entryTimeStr: toBjtStr(b.closeTime),
            barsHeld: 0, maxFavR: 0, partialTaken: false, partialPx: 0, partialRealizedUsd: 0,
            reason: sig.reason + levCapNote, entryLogic: null,
            liveTrail: { trailLineName: '固定2R止盈', trailLineVal: tpPx, lockedProfit: false, triggerDesc: `盘中触及 2.0R 止盈 ${tpPx} 或防二探止损 ${Number(sig.stop.toFixed(1))}` }
          };
          actions.push({ acc: accName, type: 'OPEN', track: trackId, dir: sig.dir, entry, stop: Number(sig.stop.toFixed(1)), notionalUsd, effLev, time: toBjtStr(b.closeTime) });
          logEvent({ acc: accName, type: 'OPEN', track: trackId, dir: sig.dir, entry, stop: Number(sig.stop.toFixed(1)), notionalUsd, effLev, barClose: toBjtStr(b.closeTime) });
        }
      }
    }
    acc.lastProcessedCloseTime[trackId] = b.closeTime;
  }
  return actions;
}

function backfillMissingLogic(state, tracksData) {
  const tdMap = Object.fromEntries(tracksData.map(td => [td.trackId, td]));
  for (const [verKey, acc] of [['v40', state.v40], ['v50', state.v50], ['v60', state.v60], ['v61', state.v61], ['v62', state.v62], ['v63', state.v63], ['v64', state.v64]]) {
    if (!acc) continue;
    for (const [trackId, pos] of Object.entries(acc.positions || {})) {
      if (!pos) continue;
      const td = tdMap[trackId];
      if (!td) continue;
      const idx = td.bars.findIndex(b => toBjtStr(b.closeTime) === pos.entryTimeStr);
      if (idx >= 80 && !pos.entryLogic) {
        const htf = td.htfChecks(idx);
        const estEq = pos.riskUsd / (BASE_RISK_PCT * pos.riskWeight);
        pos.entryLogic = buildEntryLogic(td, idx, pos.dir, pos.stop, td.sw.swingH[idx], td.sw.swingL[idx], htf, td.cfg, estEq, pos.riskUsd, pos.stopPct, pos.notionalUsd, pos.effLev);
      }
      if (idx >= 0) {
        let maxFav = pos.maxFavR || 0;
        for (let k = idx + 1; k < td.bars.length; k++) {
          const fav = pos.dir === 'LONG' ? (td.bars[k].h - pos.entry) / pos.initRisk : (pos.entry - td.bars[k].l) / pos.initRisk;
          if (fav > maxFav) maxFav = fav;
        }
        pos.maxFavR = Number(maxFav.toFixed(2));
      }
      const lastI = td.bars.length - 1;
      const v5Tight = (verKey === 'v50' || verKey === 'v60' || verKey === 'v61' || verKey === 'v62' || verKey === 'v63' || verKey === 'v64') && (pos.maxFavR || 0) >= 2.5;
      const trailName = v5Tight ? 'EMA24(2.5R锁利)' : (td.cfg.trail === 'ema60' ? 'EMA60' : 'EMA52');
      const trailVal = Number((v5Tight ? td.ind.ema24[lastI] : (td.cfg.trail === 'ema60' ? td.ind.ema60[lastI] : td.ind.ema52[lastI])).toFixed(1));
      pos.liveTrail = {
        trailLineName: trailName,
        trailLineVal: trailVal,
        lockedProfit: pos.dir === 'LONG' ? trailVal > pos.entry : trailVal < pos.entry,
        triggerDesc: pos.dir === 'LONG'
          ? `收盘跌破 ${trackId} ${trailName} (${trailVal}) 或盘中触及止损 ${pos.stop}`
          : `收盘站回 ${trackId} ${trailName} (${trailVal}) 或盘中触及止损 ${pos.stop}`
      };
    }
    for (const tr of (acc.trades || [])) {
      const td = tdMap[tr.track];
      if (!td) continue;
      const eIdx = td.bars.findIndex(b => toBjtStr(b.closeTime) === tr.entryTimeStr);
      const xIdx = td.bars.findIndex(b => toBjtStr(b.closeTime) === tr.exitTimeStr);
      if (eIdx >= 80 && !tr.entryLogic) {
        const htf = td.htfChecks(eIdx);
        const rw = td.cfg.riskWeight;
        const estEq = tr.riskUsd / (BASE_RISK_PCT * rw);
        tr.entryLogic = buildEntryLogic(td, eIdx, tr.dir, tr.stopPrice, td.sw.swingH[eIdx], td.sw.swingL[eIdx], htf, td.cfg, estEq, tr.riskUsd, tr.stopPct, tr.notionalUsd, tr.effLev);
      }
      if (xIdx >= 80 && !tr.exitLogic) {
        const initRisk = Math.abs(tr.entryPrice - tr.stopPrice);
        let maxFav = 0;
        const startK = eIdx >= 0 ? eIdx + 1 : xIdx;
        for (let k = startK; k <= xIdx; k++) {
          const fav = tr.dir === 'LONG' ? (td.bars[k].h - tr.entryPrice) / initRisk : (tr.entryPrice - td.bars[k].l) / initRisk;
          if (fav > maxFav) maxFav = fav;
        }
        const fakePos = {
          dir: tr.dir, entry: tr.entryPrice, stop: tr.stopPrice, initRisk,
          barsHeld: eIdx >= 0 ? (xIdx - eIdx) : 0, maxFavR: maxFav,
          partialTaken: (tr.exitReason || '').includes('PARTIAL'),
          entryLogic: tr.entryLogic
        };
        tr.exitLogic = buildExitLogic(td, xIdx, fakePos, tr.exitPrice, tr.exitReason || '');
      }
    }
  }
}

function summarizeLive(acc, livePrice) {
  let floatUsd = 0;
  const openList = [];
  for (const [trackId, pos] of Object.entries(acc.positions)) {
    if (!pos) continue;
    const remainFrac = pos.partialTaken ? 0.5 : 1.0;
    const gross = pos.dir === 'LONG' ? (livePrice - pos.entry) : (pos.entry - livePrice);
    const estNetR = (gross - (pos.entry + livePrice) * COST_PER_SIDE) / pos.initRisk;
    const uUsd = Number((pos.riskUsd * remainFrac * estNetR).toFixed(2));
    floatUsd += uUsd;
    openList.push({ ...pos, livePrice, unrealizedR: Number(estNetR.toFixed(2)), unrealizedUsd: uUsd });
  }
  const wins = acc.trades.filter(t => t.netR > 0).length;
  const totalEq = Number((acc.equity + floatUsd).toFixed(2));
  return {
    realizedEquity: acc.equity,
    floatingUsd: Number(floatUsd.toFixed(2)),
    totalEquity: totalEq,
    returnPct: Number((((totalEq - INITIAL_EQUITY) / INITIAL_EQUITY) * 100).toFixed(2)),
    closedCount: acc.trades.length,
    wins,
    losses: acc.trades.length - wins,
    winRate: acc.trades.length ? Number((wins / acc.trades.length * 100).toFixed(1)) : 0,
    openPositions: openList,
    trades: acc.trades.slice().reverse()
  };
}

async function main() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const { now, livePrice, b30, b1h, b2h, b4h, b1d } = await fetchLiveData();
  const i30 = calcIndicators(b30), i1h = calcIndicators(b1h), i2h = calcIndicators(b2h), i4h = calcIndicators(b4h), i1d = calcIndicators(b1d);
  const sw30 = buildCausalSwings(b30, 2), sw1h = buildCausalSwings(b1h, 2), sw2h = buildCausalSwings(b2h, 2);
  const m2h_4h = alignHTF(b2h, b4h), m1h_4h = alignHTF(b1h, b4h), m30_1h = alignHTF(b30, b1h), m30_4h = alignHTF(b30, b4h);
  const m2h_1d = alignHTF(b2h, b1d), m1h_1d = alignHTF(b1h, b1d), m30_1d = alignHTF(b30, b1d);

  const mkHtf = (map, m1, md) => (i) => {
    const h4 = map[i], d1 = md[i];
    if (h4 < 60) return { bull: false, bear: false, h4High: 0, h4Low: 0, h4Close: 0, h4Ema52: 0, h1Close: null, h1Ema52: null, h4EmaBull: false, h4EmaBear: false, d1Bull: true, d1Bear: true, h4MacdBull: false, h4MacdBear: false };
    let h4High = -1e9, h4Low = 1e9;
    for (let k = h4 - 20; k <= h4; k++) { if (b4h[k].h > h4High) h4High = b4h[k].h; if (b4h[k].l < h4Low) h4Low = b4h[k].l; }
    let bull = b4h[h4].c > i4h.ema52[h4], bear = b4h[h4].c < i4h.ema52[h4];
    let h1Close = null, h1Ema52 = null;
    if (m1) {
      const h1 = m1[i];
      if (h1 < 60) return { bull: false, bear: false, h4High, h4Low, h4Close: b4h[h4].c, h4Ema52: i4h.ema52[h4], h1Close: null, h1Ema52: null, h4EmaBull: false, h4EmaBear: false, d1Bull: true, d1Bear: true, h4MacdBull: false, h4MacdBear: false };
      h1Close = b1h[h1].c; h1Ema52 = i1h.ema52[h1];
      bull = bull && h1Close > h1Ema52; bear = bear && h1Close < h1Ema52;
    }
    const h4EmaBull = i4h.ema24[h4] > i4h.ema52[h4], h4EmaBear = i4h.ema24[h4] < i4h.ema52[h4];
    const d1Bull = d1 >= 55 ? b1d[d1].c > i1d.ema52[d1] : true;
    const d1Bear = d1 >= 55 ? b1d[d1].c < i1d.ema52[d1] : true;
    const h4MacdBull = i4h.dif[h4] > i4h.dea[h4], h4MacdBear = i4h.dif[h4] < i4h.dea[h4];
    return { bull, bear, h4High, h4Low, h4Close: b4h[h4].c, h4Ema52: i4h.ema52[h4], h1Close, h1Ema52, h4EmaBull, h4EmaBear, d1Bull, d1Bear, h4MacdBull, h4MacdBear };
  };

  const tracksData = [
    {
      trackId: '2h波段轨', bars: b2h, ind: i2h, sw: sw2h, htfChecks: mkHtf(m2h_4h, null, m2h_1d),
      cfg: { maxBars: 120, minStop: 0.005, maxStop: 0.08, stopLookback: 6, stopBuf: 0.002, trail: 'ema52', zeroAxisFilter: false, riskWeight: 1.0 }
    },
    {
      trackId: '1h主轨', bars: b1h, ind: i1h, sw: sw1h, htfChecks: mkHtf(m1h_4h, null, m1h_1d),
      cfg: { maxBars: 168, minStop: 0.004, maxStop: 0.06, stopLookback: 8, stopBuf: 0.0015, trail: 'ema60', zeroAxisFilter: true, riskWeight: 1.0 }
    },
    {
      trackId: '30m短轨', bars: b30, ind: i30, sw: sw30, htfChecks: mkHtf(m30_4h, m30_1h, m30_1d),
      cfg: { maxBars: 200, minStop: 0.005, maxStop: 0.05, stopLookback: 8, stopBuf: 0.0015, trail: 'ema60', zeroAxisFilter: true, riskWeight: 0.6 }
    }
  ];

  const initLast = {
    '2h波段轨': b2h[b2h.length - 1].closeTime,
    '1h主轨': b1h[b1h.length - 1].closeTime,
    '30m短轨': b30[b30.length - 1].closeTime
  };
  const mkAcc = () => ({
    startEquity: INITIAL_EQUITY, equity: INITIAL_EQUITY,
    positions: { '2h波段轨': null, '1h主轨': null, '30m短轨': null },
    cooldownBars: { '2h波段轨': 0, '1h主轨': 0, '30m短轨': 0 },
    lastProcessedCloseTime: { ...initLast },
    trades: []
  });

  let state;
  if (!fs.existsSync(STATE_PATH)) {
    state = {
      challengeName: '7 天前瞻实时模拟实战（v3.0 vs v3.1 vs v4.0 三账户同步）',
      startTime: now, startTimeStr: toBjtStr(now),
      endTime: now + 7 * 86400000, endTimeStr: toBjtStr(now + 7 * 86400000),
      riskProfile: '推荐进阶三轨 (2h 1.5% / 1h 1.5% / 30m 0.9%，并发极值 3.9% ≤ 5%)',
      scanCount: 0, v30: mkAcc(), v31: mkAcc(), v40: mkAcc()
    };
    logEvent({ type: 'INIT_CHALLENGE', livePrice, startTimeStr: state.startTimeStr, endTimeStr: state.endTimeStr, initialEquity: INITIAL_EQUITY });
  } else {
    state = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    if (!state.v40) {
      state.v40 = mkAcc();
      logEvent({ type: 'ADD_V40_ACCOUNT', livePrice, joinedAt: toBjtStr(now), initialEquity: INITIAL_EQUITY });
    }
    if (!state.v50) {
      state.v50 = mkAcc();
      state.challengeName = '7 天前瞻实时模拟实战（v3.0 / v3.1 / v4.0 / v5.0 四账户同步）';
      logEvent({ type: 'ADD_V50_ACCOUNT', livePrice, joinedAt: toBjtStr(now), initialEquity: INITIAL_EQUITY });
    }
    if (!state.v60) {
      state.v60 = mkAcc();
      logEvent({ type: 'ADD_V60_ACCOUNT', livePrice, joinedAt: toBjtStr(now), initialEquity: INITIAL_EQUITY });
    }
    if (!state.v61) {
      state.v61 = mkAcc();
      logEvent({ type: 'ADD_V61_ACCOUNT', livePrice, joinedAt: toBjtStr(now), initialEquity: INITIAL_EQUITY });
    }
    if (!state.v62) {
      state.v62 = mkAcc();
      logEvent({ type: 'ADD_V62_ACCOUNT', livePrice, joinedAt: toBjtStr(now), initialEquity: INITIAL_EQUITY });
    }
    if (!state.v63) {
      state.v63 = mkAcc();
      state.v63.positions['4h震荡轨'] = null;
      state.v63.cooldownBars['4h震荡轨'] = 0;
      state.v63.lastProcessedCloseTime['4h震荡轨'] = b4h[b4h.length - 1].closeTime;
      logEvent({ type: 'ADD_V63_ACCOUNT', livePrice, joinedAt: toBjtStr(now), initialEquity: INITIAL_EQUITY });
    }
    if (!state.v64) {
      state.v64 = mkAcc();
      state.v64.positions['4h震荡轨'] = null;
      state.v64.cooldownBars['4h震荡轨'] = 0;
      state.v64.lastProcessedCloseTime['4h震荡轨'] = b4h[b4h.length - 1].closeTime;
      logEvent({ type: 'ADD_V64_ACCOUNT', livePrice, joinedAt: toBjtStr(now), initialEquity: INITIAL_EQUITY });
    }
    const targetEnd30d = state.startTime + 30 * 86400000;
    if (state.endTime < targetEnd30d) {
      state.endTime = targetEnd30d;
      state.endTimeStr = toBjtStr(targetEnd30d);
      logEvent({ type: 'EXTEND_30D_CHALLENGE', newEndTimeStr: state.endTimeStr, extendedAt: toBjtStr(now) });
    }
    state.challengeName = '30 天前瞻实时模拟实战（v4.0 / v5.0 / v6.0 / v6.1 / v6.2 / v6.3 / v6.4 七账户同步）';
    delete state.v30;
    delete state.v31;
  }

  const a40 = advanceAccount('v4.0', state.v40, tracksData, state.endTime, 'v40');
  const a50 = advanceAccount('v5.0', state.v50, tracksData, state.endTime, 'v50');
  const a60 = advanceAccount('v6.0', state.v60, tracksData, state.endTime, 'v60');
  const a61 = advanceAccount('v6.1', state.v61, tracksData, state.endTime, 'v61');
  const a62 = advanceAccount('v6.2', state.v62, tracksData, state.endTime, 'v62');
  const a63 = [
    ...advanceAccount('v6.3', state.v63, tracksData, state.endTime, 'v63'),
    ...advanceChanHub4h('v6.3', state.v63, b4h, i4h, state.endTime)
  ];
  const a64 = [
    ...advanceAccount('v6.4', state.v64, tracksData, state.endTime, 'v64'),
    ...advanceChanHub4h('v6.4', state.v64, b4h, i4h, state.endTime)
  ];
  backfillMissingLogic(state, tracksData);

  // Snapshot latest market context for dashboard
  const last4h = b4h[b4h.length - 1], last1h = b1h[b1h.length - 1], last30 = b30[b30.length - 1], last1d = b1d[b1d.length - 1];
  state.scanCount = (state.scanCount || 0) + 1;
  state.lastScanTime = now;
  state.lastScanStr = toBjtStr(now);
  state.livePrice = livePrice;
  state.marketSnapshot = {
    d1Bias: last1d.c > i1d.ema52[b1d.length - 1] ? '多头 (>EMA52)' : '空头 (<EMA52)',
    d1Ema52: Number(i1d.ema52[b1d.length - 1].toFixed(1)),
    h4Bias: last4h.c > i4h.ema52[b4h.length - 1] ? '多头 (>EMA52)' : '空头 (<EMA52)',
    h4Ema52: Number(i4h.ema52[b4h.length - 1].toFixed(1)),
    h1Bias: last1h.c > i1h.ema52[b1h.length - 1] ? '多头 (>EMA52)' : '空头 (<EMA52)',
    h1Ema52: Number(i1h.ema52[b1h.length - 1].toFixed(1)),
    m30Ema52: Number(i30.ema52[b30.length - 1].toFixed(1)),
    lastClosed30m: toBjtStr(last30.closeTime)
  };
  state.summary = {
    v40: summarizeLive(state.v40, livePrice),
    v50: summarizeLive(state.v50, livePrice),
    v60: summarizeLive(state.v60, livePrice),
    v61: summarizeLive(state.v61, livePrice),
    v62: summarizeLive(state.v62, livePrice),
    v63: summarizeLive(state.v63, livePrice),
    v64: summarizeLive(state.v64, livePrice)
  };

  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
  logEvent({ type: 'SCAN', scanCount: state.scanCount, livePrice, v40Eq: state.summary.v40.totalEquity, v50Eq: state.summary.v50.totalEquity, v60Eq: state.summary.v60.totalEquity, v61Eq: state.summary.v61.totalEquity, v62Eq: state.summary.v62.totalEquity, v63Eq: state.summary.v63.totalEquity, v64Eq: state.summary.v64.totalEquity, actions: a40.length + a50.length + a60.length + a61.length + a62.length + a63.length + a64.length });

  console.log(`[30D LIVE PAPER #${state.scanCount}] ${state.lastScanStr} | BTC=${livePrice} | 1d=${state.marketSnapshot.d1Bias} | 4h=${state.marketSnapshot.h4Bias} | 1h=${state.marketSnapshot.h1Bias}`);
  console.log(`  v4.0 四法融合: 净值 ${state.summary.v40.totalEquity}U (${state.summary.v40.returnPct >= 0 ? '+' : ''}${state.summary.v40.returnPct}%) | 持仓 ${state.summary.v40.openPositions.length} | 已平 ${state.summary.v40.closedCount}`);
  console.log(`  v5.0 趋势锁利: 净值 ${state.summary.v50.totalEquity}U (${state.summary.v50.returnPct >= 0 ? '+' : ''}${state.summary.v50.returnPct}%) | 持仓 ${state.summary.v50.openPositions.length} | 已平 ${state.summary.v50.closedCount}`);
  console.log(`  v6.0 终极融合: 净值 ${state.summary.v60.totalEquity}U (${state.summary.v60.returnPct >= 0 ? '+' : ''}${state.summary.v60.returnPct}%) | 持仓 ${state.summary.v60.openPositions.length} | 已平 ${state.summary.v60.closedCount}`);
  console.log(`  v6.1 趋势进化: 净值 ${state.summary.v61.totalEquity}U (${state.summary.v61.returnPct >= 0 ? '+' : ''}${state.summary.v61.returnPct}%) | 持仓 ${state.summary.v61.openPositions.length} | 已平 ${state.summary.v61.closedCount}`);
  console.log(`  v6.2 机构流波: 净值 ${state.summary.v62.totalEquity}U (${state.summary.v62.returnPct >= 0 ? '+' : ''}${state.summary.v62.returnPct}%) | 持仓 ${state.summary.v62.openPositions.length} | 已平 ${state.summary.v62.closedCount}`);
  console.log(`  v6.3 双引擎版: 净值 ${state.summary.v63.totalEquity}U (${state.summary.v63.returnPct >= 0 ? '+' : ''}${state.summary.v63.returnPct}%) | 持仓 ${state.summary.v63.openPositions.length} | 已平 ${state.summary.v63.closedCount}`);
  console.log(`  v6.4 精控双引擎: 净值 ${state.summary.v64.totalEquity}U (${state.summary.v64.returnPct >= 0 ? '+' : ''}${state.summary.v64.returnPct}%) | 持仓 ${state.summary.v64.openPositions.length} | 已平 ${state.summary.v64.closedCount}`);
  if (a40.length || a50.length || a60.length || a61.length || a62.length || a63.length || a64.length) console.log('  New Actions:', JSON.stringify([...a40, ...a50, ...a60, ...a61, ...a62, ...a63, ...a64]));
}

main().catch(e => { console.error(e); process.exit(1); });
