import fs from 'node:fs'
import {getParkInvVol} from './signals_v83_audit.mjs'
import {advanceAudit} from './paper_v83_audit.mjs'
const buffer=[]
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORK_DIR = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(WORK_DIR, 'data');
const STATE_PATH = path.join(DATA_DIR, 'paper_live_state.json');
const LOG_PATH = path.join(DATA_DIR, 'paper_live_log.jsonl');

const BASE = 'https://fapi.binance.com';

const SYMBOL = 'BTCUSDT';
const COST_PER_SIDE = 0.0007; // 0.14% round-trip
const INITIAL_EQUITY = 10000;
const BASE_RISK_PCT = 0.015;  // 推荐进阶档: 2h=1.5%, 1h=1.5%, 30m=0.9% (并发极值 3.9% <= 5%)
const V77_BASE_RISK_PCT = 0.0145; // v7.7 全天候机构量化旗舰版(J7): 1.45% 基础风险 + Net<=3.5x/Gross<=4.5x + DD>12%平滑刹车 + 连亏>=3降速0.75x

function calcV77SizeAndCaps(acc, riskWeight, mult, stopPct, dir, markPrice) {
  let curUnrl = 0, curGross = 0, curNetSigned = 0;
  for (const p of Object.values(acc.positions || {})) {
    if (!p) continue;
    const rem = p.partialTaken ? 0.5 : 1.0;
    const qty = p.btcQty * rem;
    curUnrl += p.dir === 'LONG' ? (markPrice - p.entry) * qty : (p.entry - markPrice) * qty;
    curGross += p.notionalUsd * rem;
    curNetSigned += (p.dir === 'LONG' ? 1 : -1) * p.notionalUsd * rem;
  }
  const curMtm = acc.equity + curUnrl;
  acc.peakEquity = Math.max(acc.peakEquity || INITIAL_EQUITY, acc.equity, curMtm);
  const curDD = Math.max(0, (acc.peakEquity - curMtm) / acc.peakEquity);
  const th = curDD <= 0.12 ? 1.0 : Math.max(0.45, 1.0 - 2.0 * (curDD - 0.12));
  const stMult = (acc.consecLoss || 0) >= 3 ? 0.75 : 1.0;
  let riskUsd = Number((acc.equity * V77_BASE_RISK_PCT * th * stMult * riskWeight * mult).toFixed(2));
  let notionalUsd = Math.round(riskUsd / stopPct);
  const capGross = Math.max(0, acc.equity * 4.5 - curGross);
  const capNet = dir === 'LONG' ? Math.max(0, acc.equity * 3.5 - curNetSigned) : Math.max(0, acc.equity * 3.5 + curNetSigned);
  const capNotional = Math.min(capGross, capNet);
  let note = th < 0.999 ? ` [回撤${(curDD * 100).toFixed(1)}%降速${th.toFixed(2)}x]` : '';
  if (stMult < 1.0) note += ` [连亏${acc.consecLoss}笔降速0.75x]`;
  if (notionalUsd > capNotional) {
    if (capNotional < acc.equity * 0.1) return null;
    const scale = capNotional / notionalUsd;
    notionalUsd = Math.round(capNotional);
    riskUsd = Number((riskUsd * scale).toFixed(2));
    note += ' [3.5x净/4.5x总杠杆限额缩仓]';
  }
  return { riskUsd, notionalUsd, note };
}

function toBjtStr(ms) { return new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' '); }
function logEvent(evt) {
  buffer.push({bjt:toBjtStr(Date.now()),...evt});
}

async function fetchJson(url) {
  for (let a = 0; a < 3; a++) {
    try {
      const r=await fetch(url,{signal:AbortSignal.timeout(15000)});
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      if (a === 2) throw e;
      await new Promise(res => setTimeout(res, 500 * (a + 1)));
    }
  }
}

async function fetchLiveData() {
  const {serverTime:now}=await fetchJson(BASE+'/fapi/v1/time');if(!Number.isSafeInteger(now))throw Error('No exchange clock')
  let ticker, k30, k1h, k4h, k1d;
  try {
    [ticker, k30, k1h, k4h, k1d] = await Promise.all([
      fetchJson(`${BASE}/fapi/v1/ticker/price?symbol=${SYMBOL}`),
      fetchJson(`${BASE}/fapi/v1/klines?symbol=${SYMBOL}&interval=30m&limit=500`),
      fetchJson(`${BASE}/fapi/v1/klines?symbol=${SYMBOL}&interval=1h&limit=500`),
      fetchJson(`${BASE}/fapi/v1/klines?symbol=${SYMBOL}&interval=4h&limit=300`),
      fetchJson(`${BASE}/fapi/v1/klines?symbol=${SYMBOL}&interval=1d&limit=150`)
    ]);
  } catch (err) {
    throw Error('BTCUSDT perpetual data unavailable; checkpoint unchanged',{cause:err})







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

  if(!(Number(ticker.price)>0)||b30.at(-1)?.closeTime+1!==Math.floor(now/1800000)*1800000)throw Error('Stale futures data');return { now, livePrice:+ticker.price,b30,b1h,b2h,b4h,b1d };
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
  const n = bars.length, cl = bars.map(b => b.c), vol = bars.map(b => b.v || 0);
  const ema12 = calcEMA(cl, 12), ema20 = calcEMA(cl, 20), ema26 = calcEMA(cl, 26);
  const ema24 = calcEMA(cl, 24), ema52 = calcEMA(cl, 52), ema60 = calcEMA(cl, 60);
  const dif = new Float64Array(n);
  for (let i = 0; i < n; i++) dif[i] = ema12[i] - ema26[i];
  const dea = calcEMA(dif, 9), macd = new Float64Array(n), atr = calcATR(bars, 14);
  for (let i = 0; i < n; i++) macd[i] = 2 * (dif[i] - dea[i]);
  const tr = new Float64Array(n);
  for (let i = 0; i < n; i++) tr[i] = i === 0 ? bars[i].h - bars[i].l : Math.max(bars[i].h - bars[i].l, Math.abs(bars[i].h - bars[i - 1].c), Math.abs(bars[i].l - bars[i - 1].c));
  const atr14Ema = calcEMA(tr, 14);
  const volMa5 = calcSMA(vol, 5), volMa20 = calcSMA(vol, 20);
  const atrPct = new Float64Array(n);
  for (let i = 0; i < n; i++) atrPct[i] = atr[i] / Math.max(1e-9, cl[i]);
  const atrPctBase = calcSMA(atrPct, 100);
  // v7.7 Parkinson(20, 100) scale-invariant high-low volatility
  const hlSq = new Float64Array(n), inv4ln2 = 1 / (4 * Math.LN2);
  for (let i = 0; i < n; i++) { const lr = Math.log(Math.max(1e-9, bars[i].h) / Math.max(1e-9, bars[i].l)); hlSq[i] = lr * lr * inv4ln2; }
  const parkP = new Float64Array(n);
  let pSum = 0;
  for (let i = 0; i < n; i++) { pSum += hlSq[i]; if (i >= 20) pSum -= hlSq[i - 20]; parkP[i] = Math.sqrt(Math.max(0, pSum / Math.min(i + 1, 20))); }
  const park = { p: parkP, base: calcSMA(parkP, 100) };
  // v7.7 Lag-1 return autocorrelation AC1(30), 1D TSMOM, 90d anchor, BB/Squeeze, ER(14), NR7
  const logRet = new Float64Array(n);
  for (let i = 1; i < n; i++) logRet[i] = Math.log(cl[i] / Math.max(1e-9, cl[i - 1]));
  const ac1 = new Float64Array(n);
  for (let i = 31; i < n; i++) {
    let mx = 0, my = 0;
    for (let k = i - 29; k <= i; k++) { mx += logRet[k - 1]; my += logRet[k]; }
    mx /= 30; my /= 30;
    let num = 0, dx = 0, dy = 0;
    for (let k = i - 29; k <= i; k++) { const a = logRet[k - 1] - mx, b = logRet[k] - my; num += a * b; dx += a * a; dy += b * b; }
    ac1[i] = (dx > 0 && dy > 0) ? num / Math.sqrt(dx * dy) : 0;
  }
  const tdBuyCnt = new Int16Array(n), tdSellCnt = new Int16Array(n);
  for (let i = 4; i < n; i++) {
    tdBuyCnt[i] = cl[i] < cl[i - 4] ? tdBuyCnt[i - 1] + 1 : 0;
    tdSellCnt[i] = cl[i] > cl[i - 4] ? tdSellCnt[i - 1] + 1 : 0;
  }
  const td = { buyCnt: tdBuyCnt, sellCnt: tdSellCnt };
  const sma20 = calcSMA(cl, 20), sma200 = calcSMA(cl, 200), sd20 = new Float64Array(n), squeeze = new Uint8Array(n);
  for (let i = 20; i < n; i++) {
    let sumSq = 0; for (let k = i - 19; k <= i; k++) { const d = cl[k] - sma20[i]; sumSq += d * d; }
    const sd = Math.sqrt(sumSq / 20); sd20[i] = sd;
    if (2.0 * sd < 1.5 * atr14Ema[i]) squeeze[i] = 1;
  }
  const er14 = new Float64Array(n);
  for (let i = 14; i < n; i++) {
    const net = Math.abs(cl[i] - cl[i - 14]); let pathSum = 0;
    for (let k = i - 13; k <= i; k++) pathSum += Math.abs(cl[k] - cl[k - 1]);
    er14[i] = pathSum > 0 ? net / pathSum : 0;
  }
  const nr7 = new Uint8Array(n);
  for (let i = 6; i < n; i++) {
    const r0 = bars[i].h - bars[i].l; let isMin = true;
    for (let k = i - 6; k < i; k++) if (bars[k].h - bars[k].l <= r0) { isMin = false; break; }
    if (isMin) nr7[i] = 1;
  }
  const c2cVol = new Float64Array(n);
  for (let i = 20; i < n; i++) {
    let m = 0; for (let k = i - 19; k <= i; k++) m += logRet[k]; m /= 20;
    let s = 0; for (let k = i - 19; k <= i; k++) s += (logRet[k] - m) ** 2;
    c2cVol[i] = Math.max(1e-5, Math.sqrt(s / 20));
  }
  const tsmom = new Float64Array(n);
  for (let i = 60; i < n; i++) {
    const vs = Math.max(1e-5, c2cVol[i]);
    const r20 = Math.log(cl[i] / Math.max(1e-9, cl[i - 20])) / (vs * Math.sqrt(20));
    const r60 = Math.log(cl[i] / Math.max(1e-9, cl[i - 60])) / (vs * Math.sqrt(60));
    tsmom[i] = 0.5 * (r20 + r60);
  }
  const pos90 = new Float64Array(n).fill(0.5);
  for (let i = 90; i < n; i++) {
    let hi = -1e9, lo = 1e9;
    for (let k = i - 89; k <= i; k++) { if (bars[k].h > hi) hi = bars[k].h; if (bars[k].l < lo) lo = bars[k].l; }
    pos90[i] = hi > lo ? (cl[i] - lo) / (hi - lo) : 0.5;
  }
  return { ema20, ema24, ema52, ema60, dif, dea, macd, atr, atr14Ema, volMa5, volMa20, atrPct, atrPctBase, park, ac1, td, sma20, sma200, sd20, squeeze, er14, nr7, tsmom, pos90 };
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
  const isV31 = mode === 'v31', isV40 = mode === 'v40', isV50 = mode === 'v50', isV60 = mode === 'v60', isV61 = mode === 'v61', isV62 = mode === 'v62', isV63 = mode === 'v63', isV64 = mode === 'v64', isV83 = mode === 'v83', isV82 = mode === 'v82' || isV83, isV80 = mode === 'v80' || isV82, isV79 = mode === 'v79' || isV80, isV77 = mode === 'v77' || isV79;
  const isV62Plus = isV62 || isV63 || isV64 || isV77;
  const isV61Plus = isV61 || isV62Plus;
  const isV6Family = isV60 || isV61Plus;
  const isV5OrV6 = isV50 || isV6Family;
  const cbPct = isV77 ? 0.06 : 0.04;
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
        const pyrKey = trackId + '(滚仓)';

        // v7.7 金字塔滚仓子单独立止损检查（止损在母单原入场价，不动母单止损）
        if (isV77 && acc.positions[pyrKey]) {
          const pp = acc.positions[pyrKey];
          pp.barsHeld = (pp.barsHeld || 0) + 1;
          const pStopHit = pp.dir === 'LONG' ? (b.l <= pp.stop) : (b.h >= pp.stop);
          if (pStopHit) {
            const pGross = pp.dir === 'LONG' ? (pp.stop - pp.entry) : (pp.entry - pp.stop);
            const pNetR = Number(((pGross - (pp.entry + pp.stop) * COST_PER_SIDE) / pp.initRisk).toFixed(3));
            const pUsd = Number((pp.riskUsd * pNetR).toFixed(2));
            const eqBeforePyr = acc.equity;
            acc.equity = Number((acc.equity + pUsd).toFixed(2));
            acc.consecLoss = pUsd < 0 ? ((acc.consecLoss || 0) + 1) : 0;
            acc.trades.push({
              track: pyrKey, dir: pp.dir, entryTimeStr: pp.entryTimeStr, exitTimeStr: toBjtStr(b.closeTime),
              entryPrice: pp.entry, stopPrice: pp.stop, exitPrice: pp.stop, stopPct: pp.stopPct,
              notionalUsd: pp.notionalUsd, btcQty: pp.btcQty, effLev: pp.effLev, riskUsd: pp.riskUsd,
              netR: pNetR, pnlUsd: pUsd, exitReason: 'PYR_STOP_AT_ENTRY', reason: pp.reason, entryLogic: null,
              exitLogic: { exitBarOpen: Number(b.o.toFixed(1)), exitBarHigh: Number(b.h.toFixed(1)), exitBarLow: Number(b.l.toFixed(1)), exitBarClose: Number(b.c.toFixed(1)), trailLineName: '母单成本止损', trailLineVal: pp.stop, barsHeld: pp.barsHeld, maxFavR: pos.maxFavR, partialTaken: false, partialPx: 0, partialTimeStr: '', partialRealizedUsd: 0, plainReason: `价格回踩至母单入场价 ${pp.stop}，滚仓子单独立止损离场（母单原止损保持不动）。`, reviewNote: '肥宅/比特皇金字塔滚仓子单风控，锁死子单最大回撤且绝不误扫母单。' }
            });
            delete acc.positions[pyrKey];
            if (!acc.recentCloses) acc.recentCloses = [];
            acc.recentCloses.push({ time: b.closeTime, pnlUsd: pUsd });
            acc.recentCloses = acc.recentCloses.filter(x => x.time >= b.closeTime - 24 * 3600000);
            if (acc.recentCloses.reduce((a, x) => a + x.pnlUsd, 0) <= -eqBeforePyr * cbPct && b.closeTime >= (acc.cbUntil || 0)) {
              acc.cbUntil = b.closeTime + 24 * 3600000;
            }
            actions.push({ acc: accName, type: 'CLOSE', track: pyrKey, dir: pp.dir, exitPx: pp.stop, totalNetR: pNetR, pnlUsd: pUsd, reason: 'PYR_STOP_AT_ENTRY', time: toBjtStr(b.closeTime) });
            logEvent({ acc: accName, type: 'CLOSE', track: pyrKey, dir: pp.dir, exitPx: pp.stop, totalNetR: pNetR, pnlUsd: pUsd, reason: 'PYR_STOP_AT_ENTRY', barClose: toBjtStr(b.closeTime) });
          }
        }

        // v7.7 肥宅/比特皇金字塔浮盈滚仓（持仓>=2根、收盘浮盈>=2.0R + 顺势实体在EMA24同侧）
        if (isV77 && !pos.pyramided && pos.barsHeld >= 2 && !(acc.cbUntil && b.closeTime < acc.cbUntil)) {
          const curCloseR = pos.dir === 'LONG' ? (b.c - pos.entry) / pos.initRisk : (pos.entry - b.c) / pos.initRisk;
          const contBar = pos.dir === 'LONG' ? (b.c > b.o && b.c > ind.ema24[i]) : (b.c < b.o && b.c < ind.ema24[i]);
          if (curCloseR >= 2.0 && contBar) {
            pos.pyramided = true;
            const pStopPct = pos.initRisk / b.c;
            const sz = calcV77SizeAndCaps(acc, cfg.riskWeight * 0.5, pos.v6Mult || 1, pStopPct, pos.dir, b.c);
            if (sz) {
              const pQty = Number((sz.notionalUsd / b.c).toFixed(4));
              const pLev = Number((sz.notionalUsd / acc.equity).toFixed(2));
              acc.positions[pyrKey] = {
                track: pyrKey, riskWeight: cfg.riskWeight * 0.5, dir: pos.dir,
                entry: Number(b.c.toFixed(1)), stop: pos.entry, initRisk: pos.initRisk,
                stopPct: Number((pStopPct * 100).toFixed(2)), riskUsd: sz.riskUsd, notionalUsd: sz.notionalUsd,
                btcQty: pQty, effLev: pLev, entryTime: b.closeTime, entryTimeStr: toBjtStr(b.closeTime),
                barsHeld: 0, maxFavR: 0, partialTaken: false, partialPx: 0, partialRealizedUsd: 0,
                reason: `${trackId} 浮盈+${curCloseR.toFixed(2)}R 金字塔滚仓(+0.5x，子单止损在母单成本${pos.entry})${sz.note}`,
                entryLogic: null,
                liveTrail: { trailLineName: '随母单同退', trailLineVal: pos.entry, lockedProfit: false, triggerDesc: `回踩母单成本 ${pos.entry} 独立止损，或随母单跟踪线同步离场` }
              };
              actions.push({ acc: accName, type: 'OPEN', track: pyrKey, dir: pos.dir, entry: Number(b.c.toFixed(1)), stop: pos.entry, notionalUsd: sz.notionalUsd, effLev: pLev, time: toBjtStr(b.closeTime) });
              logEvent({ acc: accName, type: 'OPEN', track: pyrKey, dir: pos.dir, entry: Number(b.c.toFixed(1)), stop: pos.entry, notionalUsd: sz.notionalUsd, effLev: pLev, barClose: toBjtStr(b.closeTime) });
            }
          }
        }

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
          const ema20GapHit = isV79 && (pos.maxFavR || 0) >= 1.2 && pos.barsHeld >= 3 && (pos.dir === 'LONG' ? (b.h < ind.ema20[i]) : (b.l > ind.ema20[i]));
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
          if (ema20GapHit) {
            exitPx = b.c; reason = 'EMA20_GAP_EXIT';
          } else if (stlHit) {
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
          if (isV77) acc.consecLoss = totalUsd < 0 ? ((acc.consecLoss || 0) + 1) : 0;
          // v7.7 若滚仓子单仍在场，随母单同步离场
          if (isV77 && acc.positions[pyrKey]) {
            const pp = acc.positions[pyrKey];
            const pGross = pp.dir === 'LONG' ? (exitPx - pp.entry) : (pp.entry - exitPx);
            const pNetR = Number(((pGross - (pp.entry + exitPx) * COST_PER_SIDE) / pp.initRisk).toFixed(3));
            const pUsd = Number((pp.riskUsd * pNetR).toFixed(2));
            acc.equity = Number((acc.equity + pUsd).toFixed(2));
            acc.consecLoss = pUsd < 0 ? ((acc.consecLoss || 0) + 1) : 0;
            acc.trades.push({
              track: pyrKey, dir: pp.dir, entryTimeStr: pp.entryTimeStr, exitTimeStr: toBjtStr(b.closeTime),
              entryPrice: pp.entry, stopPrice: pp.stop, exitPrice: Number(exitPx.toFixed(1)), stopPct: pp.stopPct,
              notionalUsd: pp.notionalUsd, btcQty: pp.btcQty, effLev: pp.effLev, riskUsd: pp.riskUsd,
              netR: pNetR, pnlUsd: pUsd, exitReason: 'PYR_' + reason, reason: pp.reason, entryLogic: null,
              exitLogic: { ...exitLogic, plainReason: `随母单（${reason}）于 ${Number(exitPx.toFixed(1))} 同步平仓结算。`, reviewNote: '肥宅/比特皇浮盈滚仓子单随母单趋势同步止盈/平仓。' }
            });
            delete acc.positions[pyrKey];
            if (!acc.recentCloses) acc.recentCloses = [];
            acc.recentCloses.push({ time: b.closeTime, pnlUsd: pUsd });
            actions.push({ acc: accName, type: 'CLOSE', track: pyrKey, dir: pp.dir, exitPx, totalNetR: pNetR, pnlUsd: pUsd, reason: 'PYR_' + reason, time: toBjtStr(b.closeTime) });
            logEvent({ acc: accName, type: 'CLOSE', track: pyrKey, dir: pp.dir, exitPx, totalNetR: pNetR, pnlUsd: pUsd, reason: 'PYR_' + reason, barClose: toBjtStr(b.closeTime) });
          }
          // 防黑天鹅熔断：滚动 24h 已实现亏超净值 4% (v7.1 为 6%) -> 停开新仓 24h
          if (isV5OrV6) {
            if (!acc.recentCloses) acc.recentCloses = [];
            acc.recentCloses.push({ time: b.closeTime, pnlUsd: totalUsd });
            const cutoff = b.closeTime - 24 * 3600000;
            acc.recentCloses = acc.recentCloses.filter(x => x.time >= cutoff);
            const sum24h = acc.recentCloses.reduce((a, x) => a + x.pnlUsd, 0);
            if (sum24h <= -eqBeforeClose * cbPct && b.closeTime >= (acc.cbUntil || 0)) {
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
        if (utcDay === 0 || utcDay === 6 || (isV77 && utcDay === 5)) {
          acc.lastProcessedCloseTime[trackId] = b.closeTime;
          continue;
        }
      }

      const swH = sw.swingH[i], swL = sw.swingL[i];
      if (swH && swL) {
        const htf = htfChecks(i);
        const { bull, bear, h4High, h4Low, h4EmaBull, h4EmaBear, d1Bull, d1Bear, h4MacdBull, h4MacdBear, d1Tsmom = 0, d1Pos90 = 0.5, d1CloseBias = 0 } = htf;
        const rng = Math.max(1e-9, b.h - b.l);
        const bodyRatio = Number((Math.abs(b.c - b.o) / rng).toFixed(2));
        let sweptLow = false, sweptHigh = false;
        for (let k = Math.max(80, i - 6); k <= i; k++) {
          const kSwL = sw.swingL[k - 1];
          if (kSwL && bars[k].l < kSwL.price && bars[k].c > kSwL.price) sweptLow = true;
          const kSwH = sw.swingH[k - 1];
          if (kSwH && bars[k].h > kSwH.price && bars[k].c < kSwH.price) sweptHigh = true;
        }
        const atrUse = isV77 ? ind.atr14Ema[i] : ind.atr[i];
        let hadSq = false;
        for (let k = Math.max(20, i - 6); k <= i; k++) if (ind.squeeze[k]) { hadSq = true; break; }
        let hasNr7 = false;
        for (let k = Math.max(6, i - 3); k < i; k++) if (ind.nr7[k]) { hasNr7 = true; break; }
        const preVolR = ind.volMa20[i - 1] > 0 ? ind.volMa5[i - 1] / ind.volMa20[i - 1] : 1;
        const pvMult = preVolR < 0.75 ? 1.12 : (preVolR > 1.30 ? 0.88 : 1.0);
        const chaseMult = Math.abs(b.c - ind.ema24[i]) / Math.max(1e-9, atrUse) > 3.0 ? 0.75 : 1.0;
        let sig = null;
        if (bull && b.c > swH.price && p.c <= swH.price && b.c > ind.ema52[i] && ind.dif[i] > ind.dea[i]) {
          const zOk = !cfg.zeroAxisFilter || ind.dif[i] > 0 || ind.ema24[i] > ind.ema52[i];
          const acOk = !isV31 || (b.c - ind.ema52[i]) <= 2.5 * ind.atr[i];
          const v61ChaseOk = !isV61Plus || (b.c - ind.ema52[i]) <= 3.5 * atrUse;
          const v4Ok = !(isV40 || isV5OrV6) || (b.c > b.o && ind.macd[i] > ind.macd[i - 1] && !(h4High > h4Low && (b.c - h4Low) / (h4High - h4Low) > 0.78));
          const v5Ok = !isV5OrV6 || (h4EmaBull && (trackId !== '30m短轨' || d1Bull));
          if (zOk && acOk && v61ChaseOk && v4Ok && v5Ok) {
            const stop = Math.min(...bars.slice(i - cfg.stopLookback, i + 1).map(x => x.l)) * (1 - cfg.stopBuf);
            const dif3 = ind.dif[i] > 0 && ind.dif[i - 1] > 0 && ind.dif[i - 2] > 0;
            const kMult = (dif3 && h4MacdBull) ? 1.3 : ((dif3 || h4MacdBull) ? 1.0 : 0.65);
            const paMult = bodyRatio >= 0.50 ? 1.10 : 0.90;
            const smcMult = sweptLow ? 1.20 : 0.95;
            const baseV6Mult = Number((kMult * paMult * smcMult).toFixed(3));
            const volRatioLocal = isV77
              ? (ind.park.base[i] > 0 ? ind.park.p[i] / ind.park.base[i] : 1)
              : (ind.atrPctBase[i] > 0 ? ind.atrPct[i] / ind.atrPctBase[i] : 1);
            const invVolMult = isV62Plus ? Number(Math.max(0.75, Math.min(1.25, 1 / Math.max(0.5, volRatioLocal))).toFixed(3)) : 1.0;
            const vrSig = ind.volMa20[i] > 0 ? (b.v || 0) / ind.volMa20[i] : 1;
            const volBreakMult = isV77 ? (vrSig >= 1.5 ? 1.20 : (vrSig < 0.8 ? 0.80 : 1.0)) : 1.0;
            let qExtra = 1.0;
            if (isV77) {
              const sqM = hadSq ? 1.20 : 0.90;
              const erM = ind.er14[i] >= 0.45 ? 1.15 : (ind.er14[i] < 0.20 ? 0.80 : 1.0);
              const tsM = d1Tsmom >= 0.5 ? 1.15 : (d1Tsmom < -0.2 ? 0.85 : 1.0);
              const nrM = hasNr7 ? 1.15 : 0.95;
              const ghM = d1Pos90 >= 0.85 ? 1.15 : (d1Pos90 < 0.40 ? 0.85 : 1.0);
              const d1BiasM = (isV83 && d1CloseBias === -1) ? 0.75 : 1.0;
              qExtra = sqM * erM * tsM * nrM * ghM * pvMult * chaseMult * d1BiasM;
            }
            const v6Mult = Number((baseV6Mult * invVolMult * volBreakMult * qExtra).toFixed(3));
            const v6Meta = isV6Family ? { dif3, h4Macd: !!h4MacdBull, bodyRatio, sweptLiq: sweptLow, kMult, paMult, smcMult, invVolMult, volBreakMult, v6Mult } : null;
            sig = { dir: 'LONG', stop, v6Meta, reason: `${trackId}顺势BOS破高 ${swH.price}${isV31 ? ' + 防追高' : isV77 ? ` + ${isV83 ? 'v8.3-D1CloseBias' : isV82 ? 'v8.2-WeeklyHL' : isV80 ? 'v8.0-BPB' : isV79 ? 'v7.9' : 'v7.7'}机构旗舰(Park逆波${invVolMult}x·量能${volBreakMult}x·综合${v6Mult}x · Mon-Thu · 止损≤2.5%)` : isV64 ? ` + v6.4精控版(${baseV6Mult}x×逆波动${invVolMult}x=${v6Mult}x + 工作日 + 止损≤2.5%)` : isV63 ? ` + v6.3趋势引擎(${baseV6Mult}x×逆波动${invVolMult}x=${v6Mult}x + 工作日)` : isV62 ? ` + v6.2机构版(${baseV6Mult}x×逆波动${invVolMult}x=${v6Mult}x + 工作日过滤)` : isV61 ? ` + v6.1进化(${v6Mult}x + 防追高≤3.5ATR + 小转大保护)` : isV60 ? ` + v6融合(${v6Mult}x: K动${kMult}·PA${paMult}·SMC${smcMult})` : isV50 ? ' + v5趋势排列+锁利' : isV40 ? ' + 四法PD/K柱' : ''}` };
          }
        } else if (bear && b.c < swL.price && p.c >= swL.price && b.c < ind.ema52[i] && ind.dif[i] < ind.dea[i]) {
          const zOk = !cfg.zeroAxisFilter || ind.dif[i] < 0 || ind.ema24[i] < ind.ema52[i];
          const acOk = !isV31 || (ind.ema52[i] - b.c) <= 2.5 * ind.atr[i];
          const v61ChaseOk = !isV61Plus || (ind.ema52[i] - b.c) <= 3.5 * atrUse;
          const v4Ok = !(isV40 || isV5OrV6) || (b.c < b.o && ind.macd[i] < ind.macd[i - 1] && !(h4High > h4Low && (b.c - h4Low) / (h4High - h4Low) < 0.22));
          const v5Ok = !isV5OrV6 || (h4EmaBear && (trackId !== '30m短轨' || d1Bear));
          if (zOk && acOk && v61ChaseOk && v4Ok && v5Ok) {
            const stop = Math.max(...bars.slice(i - cfg.stopLookback, i + 1).map(x => x.h)) * (1 + cfg.stopBuf);
            const dif3 = ind.dif[i] < 0 && ind.dif[i - 1] < 0 && ind.dif[i - 2] < 0;
            const kMult = (dif3 && h4MacdBear) ? 1.3 : ((dif3 || h4MacdBear) ? 1.0 : 0.65);
            const paMult = bodyRatio >= 0.50 ? 1.10 : 0.90;
            const smcMult = sweptHigh ? 1.20 : 0.95;
            const baseV6Mult = Number((kMult * paMult * smcMult).toFixed(3));
            const volRatioLocal = isV77
              ? (ind.park.base[i] > 0 ? ind.park.p[i] / ind.park.base[i] : 1)
              : (ind.atrPctBase[i] > 0 ? ind.atrPct[i] / ind.atrPctBase[i] : 1);
            const invVolMult = isV62Plus ? Number(Math.max(0.75, Math.min(1.25, 1 / Math.max(0.5, volRatioLocal))).toFixed(3)) : 1.0;
            const vrSig = ind.volMa20[i] > 0 ? (b.v || 0) / ind.volMa20[i] : 1;
            const volBreakMult = isV77 ? (vrSig >= 1.5 ? 1.20 : (vrSig < 0.8 ? 0.80 : 1.0)) : 1.0;
            let qExtra = 1.0;
            if (isV77) {
              const sqM = hadSq ? 1.20 : 0.90;
              const erM = ind.er14[i] >= 0.45 ? 1.15 : (ind.er14[i] < 0.20 ? 0.80 : 1.0);
              const tsM = d1Tsmom <= -0.5 ? 1.15 : (d1Tsmom > 0.2 ? 0.85 : 1.0);
              const nrM = hasNr7 ? 1.15 : 0.95;
              const ghM = d1Pos90 <= 0.15 ? 1.15 : (d1Pos90 > 0.60 ? 0.85 : 1.0);
              const d1BiasM = (isV83 && d1CloseBias === 1) ? 0.75 : 1.0;
              qExtra = sqM * erM * tsM * nrM * ghM * pvMult * chaseMult * d1BiasM;
            }
            const v6Mult = Number((baseV6Mult * invVolMult * volBreakMult * qExtra).toFixed(3));
            const v6Meta = isV6Family ? { dif3, h4Macd: !!h4MacdBear, bodyRatio, sweptLiq: sweptHigh, kMult, paMult, smcMult, invVolMult, volBreakMult, v6Mult } : null;
            sig = { dir: 'SHORT', stop, v6Meta, reason: `${trackId}顺势BOS破低 ${swL.price}${isV31 ? ' + 防追高' : isV77 ? ` + ${isV83 ? 'v8.3-D1CloseBias' : isV82 ? 'v8.2-WeeklyHL' : isV80 ? 'v8.0-BPB' : isV79 ? 'v7.9' : 'v7.7'}机构旗舰(Park逆波${invVolMult}x·量能${volBreakMult}x·综合${v6Mult}x · Mon-Thu · 止损≤2.5%)` : isV64 ? ` + v6.4精控版(${baseV6Mult}x×逆波动${invVolMult}x=${v6Mult}x + 工作日 + 止损≤2.5%)` : isV63 ? ` + v6.3趋势引擎(${baseV6Mult}x×逆波动${invVolMult}x=${v6Mult}x + 工作日)` : isV62 ? ` + v6.2机构版(${baseV6Mult}x×逆波动${invVolMult}x=${v6Mult}x + 工作日过滤)` : isV61 ? ` + v6.1进化(${v6Mult}x + 防追高≤3.5ATR + 小转大保护)` : isV60 ? ` + v6融合(${v6Mult}x: K动${kMult}·PA${paMult}·SMC${smcMult})` : isV50 ? ' + v5趋势排列+锁利' : isV40 ? ' + 四法PD/K柱' : ''}` };
          }
        }
        if (sig) {
          const entry = b.c, initRisk = Math.abs(entry - sig.stop);
          const effectiveMaxStop = (isV64 || isV77) ? 0.025 : cfg.maxStop;
          if (initRisk > entry * cfg.minStop && initRisk < entry * effectiveMaxStop) {
            const stopPct = initRisk / entry;
            const mult = sig.v6Meta ? sig.v6Meta.v6Mult : 1.0;
            let riskUsd, notionalUsd, levCapNote = '';
            if (isV77) {
              const sz = calcV77SizeAndCaps(acc, cfg.riskWeight, mult, stopPct, sig.dir, entry);
              if (!sz) { acc.lastProcessedCloseTime[trackId] = b.closeTime; continue; }
              riskUsd = sz.riskUsd; notionalUsd = sz.notionalUsd; levCapNote = sz.note;
            } else {
              riskUsd = Number((acc.equity * BASE_RISK_PCT * cfg.riskWeight * mult).toFixed(2));
              notionalUsd = Math.round(riskUsd / stopPct);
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
            }
            const btcQty = Number((notionalUsd / entry).toFixed(4));
            const effLev = Number((notionalUsd / acc.equity).toFixed(2));
            const entryLogic = buildEntryLogic(td, i, sig.dir, sig.stop, swH, swL, htf, cfg, acc.equity, riskUsd, Number((stopPct * 100).toFixed(2)), notionalUsd, effLev, sig.v6Meta);
            acc.positions[trackId] = {
              track: trackId, riskWeight: cfg.riskWeight, v6Mult: mult, dir: sig.dir,
              entry: Number(entry.toFixed(1)), stop: Number(sig.stop.toFixed(1)),
              initRisk, stopPct: Number((stopPct * 100).toFixed(2)),
              riskUsd, notionalUsd, btcQty, effLev,
              entryTime: b.closeTime, entryTimeStr: toBjtStr(b.closeTime),
              barsHeld: 0, maxFavR: 0, partialTaken: false, partialPx: 0, partialRealizedUsd: 0, pyramided: false,
              reason: sig.reason + levCapNote,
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

function advanceChanHub4h(accName, acc, b4h, i4h, endTime, mode = 'v64') {
  const isV79 = mode === 'v79' || mode === 'v80' || mode === 'v82' || mode === 'v83';
  const isV77 = mode === 'v77' || isV79;
  const cbPct = isV77 ? 0.06 : 0.04;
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
        if (isV77) acc.consecLoss = pnlUsd < 0 ? ((acc.consecLoss || 0) + 1) : 0;
        if (!acc.recentCloses) acc.recentCloses = [];
        acc.recentCloses.push({ time: b.closeTime, pnlUsd });
        const cutoff = b.closeTime - 24 * 3600000;
        acc.recentCloses = acc.recentCloses.filter(x => x.time >= cutoff);
        const sum24h = acc.recentCloses.reduce((a, x) => a + x.pnlUsd, 0);
        if (sum24h <= -eqBeforeClose * cbPct && b.closeTime >= (acc.cbUntil || 0)) {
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

    const atrHub = isV77 ? i4h.atr14Ema[i] : i4h.atr[i];
    const spreadAtr = Math.abs(i4h.ema24[i] - i4h.ema52[i]) / Math.max(1e-9, atrHub);
    if (spreadAtr <= cfg.maxSpreadAtr) {
      let hiN = -Infinity, loN = Infinity;
      for (let k = i - cfg.boxN; k < i; k++) { if (b4h[k].h > hiN) hiN = b4h[k].h; if (b4h[k].l < loN) loN = b4h[k].l; }
      const rng = Math.max(1e-9, b.h - b.l);
      const lowerWick = (Math.min(b.o, b.c) - b.l) / rng;
      const upperWick = (b.h - Math.max(b.o, b.c)) / rng;
      const volRatio = isV77
        ? (i4h.park.base[i] > 0 ? i4h.park.p[i] / i4h.park.base[i] : 1)
        : (i4h.atrPctBase[i] > 0 ? i4h.atrPct[i] / i4h.atrPctBase[i] : 1);
      const invVolMult = Number(Math.max(0.75, Math.min(1.25, 1 / Math.max(0.5, volRatio))).toFixed(3));
      const vrHub = i4h.volMa20[i] > 0 ? (b.v || 0) / i4h.volMa20[i] : 1;
      const sfpVol = isV77 ? (vrHub >= 1.3 ? 1.25 : (vrHub < 0.8 ? 0.80 : 1.0)) : 1.0;
      const bbUp = i4h.sma20[i] + 2.0 * i4h.sd20[i];
      const bbLo = i4h.sma20[i] - 2.0 * i4h.sd20[i];
      const acM = isV77 && i4h.ac1[i] > 0.15 ? 0.75 : 1.0;

      let sig = null;
      let hubMult = Number((invVolMult * sfpVol * acM).toFixed(3));
      if (b.l < loN && b.c > loN && b.c >= b.o && lowerWick >= cfg.minWick && (!isV77 || b.l < bbLo)) {
        const tdPrev = i4h.td.buyCnt[i - 1];
        const tdM = isV79 && tdPrev <= 1 ? 0.75 : 1.0;
        hubMult = Number((invVolMult * sfpVol * acM * tdM).toFixed(3));
        sig = { dir: 'LONG', stop: b.l - atrHub * cfg.atrBuf, reason: `4h缠论中枢震荡轨(刺破20根箱底${loN.toFixed(1)}阳线收回+下影${Math.round(lowerWick * 100)}%+0.5ATR防二探+2R止盈${isV77 ? `, BB(20,2σ)外轨刺破${isV79 ? `·TD4(${tdPrev}→${tdM}x)` : ''}·AC1(${acM}x)·SFP量能${sfpVol}x·Park${invVolMult}x` : `, 逆波动${invVolMult}x`})` };
      } else if (b.h > hiN && b.c < hiN && b.c <= b.o && upperWick >= cfg.minWick && (!isV77 || b.h > bbUp)) {
        const tdPrev = i4h.td.sellCnt[i - 1];
        const tdM = isV79 && tdPrev <= 1 ? 0.75 : 1.0;
        hubMult = Number((invVolMult * sfpVol * acM * tdM).toFixed(3));
        sig = { dir: 'SHORT', stop: b.h + atrHub * cfg.atrBuf, reason: `4h缠论中枢震荡轨(刺破20根箱顶${hiN.toFixed(1)}阴线收回+上影${Math.round(upperWick * 100)}%+0.5ATR防二探+2R止盈${isV77 ? `, BB(20,2σ)外轨刺破${isV79 ? `·TD4(${tdPrev}→${tdM}x)` : ''}·AC1(${acM}x)·SFP量能${sfpVol}x·Park${invVolMult}x` : `, 逆波动${invVolMult}x`})` };
      }
      if (sig) {
        const entry = b.c, initRisk = Math.abs(entry - sig.stop);
        if (initRisk > entry * cfg.minStop && initRisk < entry * cfg.maxStop) {
          const stopPct = initRisk / entry;
          let riskUsd, notionalUsd, levCapNote = '';
          if (isV77) {
            const sz = calcV77SizeAndCaps(acc, cfg.riskWeight, hubMult, stopPct, sig.dir, entry);
            if (!sz) { acc.lastProcessedCloseTime[trackId] = b.closeTime; continue; }
            riskUsd = sz.riskUsd; notionalUsd = sz.notionalUsd; levCapNote = sz.note;
          } else {
            riskUsd = Number((acc.equity * BASE_RISK_PCT * cfg.riskWeight * invVolMult).toFixed(2));
            notionalUsd = Math.round(riskUsd / stopPct);
            const curOpenNotional = Object.values(acc.positions || {}).filter(Boolean).reduce((s, x) => s + (x.notionalUsd || 0), 0);
            const capNotional = Math.max(0, acc.equity * 2.0 - curOpenNotional);
            if (notionalUsd > capNotional) {
              if (capNotional < acc.equity * 0.1) { acc.lastProcessedCloseTime[trackId] = b.closeTime; continue; }
              const scale = capNotional / notionalUsd;
              notionalUsd = Math.round(capNotional);
              riskUsd = Number((riskUsd * scale).toFixed(2));
              levCapNote = ' [防黑天鹅2.0x杠杆限额缩仓]';
            }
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

function advanceDonchian4h(accName, acc, b4h, i4h, endTime, i1d, m4h_1d) {
  const trackId = '4h宏观CTA';
  const pyrKey = trackId + '(滚仓)';
  const actions = [];
  if (!acc.positions) acc.positions = {};
  if (!(trackId in acc.positions)) acc.positions[trackId] = null;
  if (!acc.lastProcessedCloseTime) acc.lastProcessedCloseTime = {};
  const lastTs = acc.lastProcessedCloseTime[trackId] || b4h[b4h.length - 1].closeTime;

  for (let i = 100; i < b4h.length; i++) {
    const b = b4h[i];
    if (b.closeTime <= lastTs) continue;
    if (b.closeTime > endTime) break;

    const pos = acc.positions[trackId];
    if (pos) {
      pos.barsHeld = (pos.barsHeld || 0) + 1;
      const fav = pos.dir === 'LONG' ? (b.h - pos.entry) / pos.initRisk : (pos.entry - b.l) / pos.initRisk;
      pos.maxFavR = Number(Math.max(pos.maxFavR || 0, fav).toFixed(2));

      if (acc.positions[pyrKey]) {
        const pp = acc.positions[pyrKey];
        pp.barsHeld = (pp.barsHeld || 0) + 1;
        const pStopHit = pp.dir === 'LONG' ? (b.l <= pp.stop) : (b.h >= pp.stop);
        if (pStopHit) {
          const pGross = pp.dir === 'LONG' ? (pp.stop - pp.entry) : (pp.entry - pp.stop);
          const pNetR = Number(((pGross - (pp.entry + pp.stop) * COST_PER_SIDE) / pp.initRisk).toFixed(3));
          const pUsd = Number((pp.riskUsd * pNetR).toFixed(2));
          const eqBefore = acc.equity;
          acc.equity = Number((acc.equity + pUsd).toFixed(2));
          acc.consecLoss = pUsd < 0 ? ((acc.consecLoss || 0) + 1) : 0;
          acc.trades.push({
            track: pyrKey, dir: pp.dir, entryTimeStr: pp.entryTimeStr, exitTimeStr: toBjtStr(b.closeTime),
            entryPrice: pp.entry, stopPrice: pp.stop, exitPrice: pp.stop, stopPct: pp.stopPct,
            notionalUsd: pp.notionalUsd, btcQty: pp.btcQty, effLev: pp.effLev, riskUsd: pp.riskUsd,
            netR: pNetR, pnlUsd: pUsd, exitReason: 'PYR_STOP_AT_ENTRY', reason: pp.reason, entryLogic: null,
            exitLogic: { exitBarOpen: Number(b.o.toFixed(1)), exitBarHigh: Number(b.h.toFixed(1)), exitBarLow: Number(b.l.toFixed(1)), exitBarClose: Number(b.c.toFixed(1)), trailLineName: '母单成本止损', trailLineVal: pp.stop, barsHeld: pp.barsHeld, maxFavR: pos.maxFavR, partialTaken: false, partialPx: 0, partialTimeStr: '', partialRealizedUsd: 0, plainReason: `回踩母单成本 ${pp.stop}，宏观CTA滚仓子单独立止损离场。`, reviewNote: '4h宏观CTA金字塔滚仓子单独立保护。' }
          });
          delete acc.positions[pyrKey];
          if (!acc.recentCloses) acc.recentCloses = [];
          acc.recentCloses.push({ time: b.closeTime, pnlUsd: pUsd });
          acc.recentCloses = acc.recentCloses.filter(x => x.time >= b.closeTime - 24 * 3600000);
          if (acc.recentCloses.reduce((a, x) => a + x.pnlUsd, 0) <= -eqBefore * 0.06 && b.closeTime >= (acc.cbUntil || 0)) {
            acc.cbUntil = b.closeTime + 24 * 3600000;
          }
          actions.push({ acc: accName, type: 'CLOSE', track: pyrKey, dir: pp.dir, exitPx: pp.stop, totalNetR: pNetR, pnlUsd: pUsd, reason: 'PYR_STOP_AT_ENTRY', time: toBjtStr(b.closeTime) });
          logEvent({ acc: accName, type: 'CLOSE', track: pyrKey, dir: pp.dir, exitPx: pp.stop, totalNetR: pNetR, pnlUsd: pUsd, reason: 'PYR_STOP_AT_ENTRY', barClose: toBjtStr(b.closeTime) });
        }
      }

      if (!pos.pyramided && pos.barsHeld >= 3 && !(acc.cbUntil && b.closeTime < acc.cbUntil)) {
        const curCloseR = pos.dir === 'LONG' ? (b.c - pos.entry) / pos.initRisk : (pos.entry - b.c) / pos.initRisk;
        if (curCloseR >= 1.5) {
          pos.pyramided = true;
          const pStopPct = pos.initRisk / b.c;
          const sz = calcV77SizeAndCaps(acc, 0.8 * 0.5, pos.v6Mult || 1, pStopPct, pos.dir, b.c);
          if (sz) {
            const pQty = Number((sz.notionalUsd / b.c).toFixed(4));
            const pLev = Number((sz.notionalUsd / acc.equity).toFixed(2));
            acc.positions[pyrKey] = {
              track: pyrKey, riskWeight: 0.4, dir: pos.dir, entry: Number(b.c.toFixed(1)), stop: pos.entry,
              initRisk: pos.initRisk, stopPct: Number((pStopPct * 100).toFixed(2)), riskUsd: sz.riskUsd,
              notionalUsd: sz.notionalUsd, btcQty: pQty, effLev: pLev, entryTime: b.closeTime, entryTimeStr: toBjtStr(b.closeTime),
              barsHeld: 0, maxFavR: 0, partialTaken: false, partialPx: 0, partialRealizedUsd: 0,
              reason: `4h宏观CTA 浮盈+${curCloseR.toFixed(2)}R 金字塔滚仓(+0.5x，子单止损在母单成本${pos.entry})${sz.note}`,
              entryLogic: null,
              liveTrail: { trailLineName: '随母单Donchian同退', trailLineVal: pos.entry, lockedProfit: false, triggerDesc: `回踩母单成本 ${pos.entry} 或随母单 Donchian 通道同步离场` }
            };
            actions.push({ acc: accName, type: 'OPEN', track: pyrKey, dir: pos.dir, entry: Number(b.c.toFixed(1)), stop: pos.entry, notionalUsd: sz.notionalUsd, effLev: pLev, time: toBjtStr(b.closeTime) });
            logEvent({ acc: accName, type: 'OPEN', track: pyrKey, dir: pos.dir, entry: Number(b.c.toFixed(1)), stop: pos.entry, notionalUsd: sz.notionalUsd, effLev: pLev, barClose: toBjtStr(b.closeTime) });
          }
        }
      }

      const useExitN = pos.maxFavR >= 2.0 ? 20 : 40;
      let exHi = -Infinity, exLo = Infinity;
      for (let k = i - useExitN; k < i; k++) { if (b4h[k].h > exHi) exHi = b4h[k].h; if (b4h[k].l < exLo) exLo = b4h[k].l; }
      const trailVal = Number((pos.dir === 'LONG' ? exLo : exHi).toFixed(1));
      pos.liveTrail = {
        trailLineName: `Donchian ${useExitN}根通道`, trailLineVal: trailVal,
        lockedProfit: pos.dir === 'LONG' ? trailVal > pos.entry : trailVal < pos.entry,
        triggerDesc: pos.dir === 'LONG' ? `4h收盘跌破 ${useExitN}根低点 ${trailVal} 或触及止损 ${pos.stop}` : `4h收盘突破 ${useExitN}根高点 ${trailVal} 或触及止损 ${pos.stop}`
      };

      let exitPx = null, reason = null;
      if (pos.dir === 'LONG' ? (b.l <= pos.stop) : (b.h >= pos.stop)) { exitPx = pos.stop; reason = 'STOP_LOSS'; }
      else if (pos.dir === 'LONG' && b.c < exLo) { exitPx = b.c; reason = `DONCHIAN_${useExitN}_EXIT`; }
      else if (pos.dir === 'SHORT' && b.c > exHi) { exitPx = b.c; reason = `DONCHIAN_${useExitN}_EXIT`; }

      if (exitPx !== null) {
        const gross = pos.dir === 'LONG' ? (exitPx - pos.entry) : (pos.entry - exitPx);
        const netR = Number(((gross - (pos.entry + exitPx) * COST_PER_SIDE) / pos.initRisk).toFixed(3));
        const pnlUsd = Number((pos.riskUsd * netR).toFixed(2));
        const eqBefore = acc.equity;
        acc.equity = Number((acc.equity + pnlUsd).toFixed(2));
        acc.consecLoss = pnlUsd < 0 ? ((acc.consecLoss || 0) + 1) : 0;
        const xl = {
          exitBarOpen: Number(b.o.toFixed(1)), exitBarHigh: Number(b.h.toFixed(1)), exitBarLow: Number(b.l.toFixed(1)), exitBarClose: Number(b.c.toFixed(1)),
          trailLineName: `Donchian ${useExitN}`, trailLineVal: trailVal, barsHeld: pos.barsHeld, maxFavR: pos.maxFavR,
          partialTaken: false, partialPx: 0, partialTimeStr: '', partialRealizedUsd: 0,
          plainReason: reason === 'STOP_LOSS' ? `触及 3.0 ATR 结构止损 ${pos.stop}。` : `4h 收盘穿破 ${useExitN} 根 Donchian 通道 (${trailVal})，趋势结束离场。`,
          reviewNote: '4h 宏观海龟 CTA 引擎（80 根突破 / ≥2R 切 20 根锁利）。'
        };
        acc.trades.push({
          track: trackId, dir: pos.dir, entryTimeStr: pos.entryTimeStr, exitTimeStr: toBjtStr(b.closeTime),
          entryPrice: pos.entry, stopPrice: pos.stop, exitPrice: Number(exitPx.toFixed(1)), stopPct: pos.stopPct,
          notionalUsd: pos.notionalUsd, btcQty: pos.btcQty, effLev: pos.effLev, riskUsd: pos.riskUsd,
          netR, pnlUsd, exitReason: reason, reason: pos.reason, entryLogic: null, exitLogic: xl
        });
        acc.positions[trackId] = null;
        if (acc.positions[pyrKey]) {
          const pp = acc.positions[pyrKey];
          const pGross = pp.dir === 'LONG' ? (exitPx - pp.entry) : (pp.entry - exitPx);
          const pNetR = Number(((pGross - (pp.entry + exitPx) * COST_PER_SIDE) / pp.initRisk).toFixed(3));
          const pUsd = Number((pp.riskUsd * pNetR).toFixed(2));
          acc.equity = Number((acc.equity + pUsd).toFixed(2));
          acc.consecLoss = pUsd < 0 ? ((acc.consecLoss || 0) + 1) : 0;
          acc.trades.push({
            track: pyrKey, dir: pp.dir, entryTimeStr: pp.entryTimeStr, exitTimeStr: toBjtStr(b.closeTime),
            entryPrice: pp.entry, stopPrice: pp.stop, exitPrice: Number(exitPx.toFixed(1)), stopPct: pp.stopPct,
            notionalUsd: pp.notionalUsd, btcQty: pp.btcQty, effLev: pp.effLev, riskUsd: pp.riskUsd,
            netR: pNetR, pnlUsd: pUsd, exitReason: 'PYR_' + reason, reason: pp.reason, entryLogic: null, exitLogic: xl
          });
          delete acc.positions[pyrKey];
          if (!acc.recentCloses) acc.recentCloses = [];
          acc.recentCloses.push({ time: b.closeTime, pnlUsd: pUsd });
          actions.push({ acc: accName, type: 'CLOSE', track: pyrKey, dir: pp.dir, exitPx, totalNetR: pNetR, pnlUsd: pUsd, reason: 'PYR_' + reason, time: toBjtStr(b.closeTime) });
          logEvent({ acc: accName, type: 'CLOSE', track: pyrKey, dir: pp.dir, exitPx, totalNetR: pNetR, pnlUsd: pUsd, reason: 'PYR_' + reason, barClose: toBjtStr(b.closeTime) });
        }
        if (!acc.recentCloses) acc.recentCloses = [];
        acc.recentCloses.push({ time: b.closeTime, pnlUsd });
        acc.recentCloses = acc.recentCloses.filter(x => x.time >= b.closeTime - 24 * 3600000);
        if (acc.recentCloses.reduce((a, x) => a + x.pnlUsd, 0) <= -eqBefore * 0.06 && b.closeTime >= (acc.cbUntil || 0)) {
          acc.cbUntil = b.closeTime + 24 * 3600000;
          logEvent({ acc: accName, type: 'CIRCUIT_BREAKER', cbUntil: toBjtStr(acc.cbUntil), barClose: toBjtStr(b.closeTime) });
        }
        actions.push({ acc: accName, type: 'CLOSE', track: trackId, dir: pos.dir, exitPx, totalNetR: netR, pnlUsd, reason, time: toBjtStr(b.closeTime) });
        logEvent({ acc: accName, type: 'CLOSE', track: trackId, dir: pos.dir, exitPx, totalNetR: netR, pnlUsd, reason, barClose: toBjtStr(b.closeTime) });
      }
      acc.lastProcessedCloseTime[trackId] = b.closeTime;
      continue;
    }

    if (acc.cbUntil && b.closeTime < acc.cbUntil) {
      acc.lastProcessedCloseTime[trackId] = b.closeTime;
      continue;
    }

    let enHi = -Infinity, enLo = Infinity;
    for (let k = i - 80; k < i; k++) { if (b4h[k].h > enHi) enHi = b4h[k].h; if (b4h[k].l < enLo) enLo = b4h[k].l; }
    const invVol = Math.max(0.75, Math.min(1.25, 1 / Math.max(0.5, i4h.park.base[i] > 0 ? i4h.park.p[i] / i4h.park.base[i] : 1)));
    const vr = i4h.volMa20[i] > 0 ? (b.v || 0) / i4h.volMa20[i] : 1;
    const volMult = vr >= 1.5 ? 1.20 : (vr < 0.8 ? 0.80 : 1.0);
    let hadSq = false; for (let k = Math.max(20, i - 6); k <= i; k++) if (i4h.squeeze[k]) { hadSq = true; break; }
    const sqMult = hadSq ? 1.20 : 0.90;
    const erMult = i4h.er14[i] >= 0.45 ? 1.15 : (i4h.er14[i] < 0.20 ? 0.80 : 1.0);
    let hasNr7 = false; for (let k = Math.max(6, i - 3); k < i; k++) if (i4h.nr7[k]) { hasNr7 = true; break; }
    const nrMult = hasNr7 ? 1.15 : 0.95;
    const preVolR = i4h.volMa20[i - 1] > 0 ? i4h.volMa5[i - 1] / i4h.volMa20[i - 1] : 1;
    const pvMult = preVolR < 0.75 ? 1.12 : (preVolR > 1.30 ? 0.88 : 1.0);
    const chaseMult = Math.abs(b.c - i4h.ema24[i]) / Math.max(1e-9, i4h.atr14Ema[i]) > 3.0 ? 0.75 : 1.0;
    const d1 = m4h_1d[i];
    const d1Tsmom = d1 >= 60 ? i1d.tsmom[d1] : 0;
    const d1Pos90 = d1 >= 90 ? i1d.pos90[d1] : 0.5;
    const initRisk = i4h.atr14Ema[i] * 3.0;
    let dir = null;
    if (b.c > enHi && initRisk > b.c * 0.01 && initRisk < b.c * 0.12) dir = 'LONG';
    else if (b.c < enLo && initRisk > b.c * 0.01 && initRisk < b.c * 0.12) dir = 'SHORT';
    if (dir) {
      const tsMult = dir === 'LONG' ? (d1Tsmom >= 0.5 ? 1.15 : (d1Tsmom < -0.2 ? 0.85 : 1.0)) : (d1Tsmom <= -0.5 ? 1.15 : (d1Tsmom > 0.2 ? 0.85 : 1.0));
      const ghMult = dir === 'LONG' ? (d1Pos90 >= 0.85 ? 1.15 : (d1Pos90 < 0.40 ? 0.85 : 1.0)) : (d1Pos90 <= 0.15 ? 1.15 : (d1Pos90 > 0.60 ? 0.85 : 1.0));
      const mult = Number((invVol * volMult * sqMult * erMult * tsMult * nrMult * ghMult * pvMult * chaseMult).toFixed(3));
      const entry = b.c, stop = dir === 'LONG' ? entry - initRisk : entry + initRisk;
      const stopPct = initRisk / entry;
      const sz = calcV77SizeAndCaps(acc, 0.8, mult, stopPct, dir, entry);
      if (sz) {
        const btcQty = Number((sz.notionalUsd / entry).toFixed(4));
        const effLev = Number((sz.notionalUsd / acc.equity).toFixed(2));
        acc.positions[trackId] = {
          track: trackId, riskWeight: 0.8, v6Mult: mult, dir,
          entry: Number(entry.toFixed(1)), stop: Number(stop.toFixed(1)), initRisk,
          stopPct: Number((stopPct * 100).toFixed(2)), riskUsd: sz.riskUsd, notionalUsd: sz.notionalUsd,
          btcQty, effLev, entryTime: b.closeTime, entryTimeStr: toBjtStr(b.closeTime),
          barsHeld: 0, maxFavR: 0, partialTaken: false, partialPx: 0, partialRealizedUsd: 0, pyramided: false,
          reason: `4h宏观CTA Donchian80${dir === 'LONG' ? '突破' : '破位'}(${accName}综合${mult}x·Park${invVol.toFixed(2)}x)${sz.note}`,
          entryLogic: null,
          liveTrail: { trailLineName: 'Donchian 40根通道', trailLineVal: Number(stop.toFixed(1)), lockedProfit: false, triggerDesc: `4h收盘穿破 40根通道(浮盈≥2R切20根)或触及 3ATR 止损 ${Number(stop.toFixed(1))}` }
        };
        actions.push({ acc: accName, type: 'OPEN', track: trackId, dir, entry: Number(entry.toFixed(1)), stop: Number(stop.toFixed(1)), notionalUsd: sz.notionalUsd, effLev, time: toBjtStr(b.closeTime) });
        logEvent({ acc: accName, type: 'OPEN', track: trackId, dir, entry: Number(entry.toFixed(1)), stop: Number(stop.toFixed(1)), notionalUsd: sz.notionalUsd, effLev, barClose: toBjtStr(b.closeTime) });
      }
    }
    acc.lastProcessedCloseTime[trackId] = b.closeTime;
  }
  return actions;
}

// Engine 4 (v8.0): 2h YTC BPB Track (#566/#582 Breakout -> Pullback Holding Outside Box -> Re-Breakout, Non-Crowding Idle Slot)
function advanceYtcBpb2h(accName, acc, b2h, i2h, b4h, i4h, m2h_4h, b1d, i1d, m2h_1d, endTime) {
  const trackId = '2h回踩BPB轨';
  const lastTs = acc.lastProcessedCloseTime[trackId] || 0;
  const actions = [];
  if (acc.cooldownBars[trackId] === undefined) acc.cooldownBars[trackId] = 0;
  if (acc.positions[trackId] === undefined) acc.positions[trackId] = null;
  for (let i = 80; i < b2h.length; i++) {
    const b = b2h[i];
    if (b.closeTime <= lastTs) continue;
    if (b.closeTime > endTime) break;
    let pos = acc.positions[trackId];
    if (pos) {
      pos.barsHeld = (pos.barsHeld || 0) + 1;
      const fav = pos.dir === 'LONG' ? (b.h - pos.entry) / pos.initRisk : (pos.entry - b.l) / pos.initRisk;
      if (fav > (pos.maxFavR || 0)) pos.maxFavR = Number(fav.toFixed(2));
      let exitPx = null, reason = null;
      if (pos.dir === 'LONG' ? (b.l <= pos.stop) : (b.h >= pos.stop)) { exitPx = pos.stop; reason = 'STOP_LOSS'; }
      else if ((pos.maxFavR || 0) >= 1.2 && pos.barsHeld >= 3 && (pos.dir === 'LONG' ? (b.h < i2h.ema20[i]) : (b.l > i2h.ema20[i]))) {
        exitPx = b.c; reason = 'EMA20_GAP_EXIT';
      } else {
        const tight = (pos.maxFavR || 0) >= 2.5;
        const tl = tight ? i2h.ema24[i] : i2h.ema52[i];
        const tn = tight ? 'TRAIL_EMA24_LOCK' : 'TRAIL_EMA52';
        if (pos.barsHeld >= 3 && (pos.dir === 'LONG' ? (b.c < tl) : (b.c > tl))) { exitPx = b.c; reason = tn; }
        else if (pos.barsHeld >= 80) { exitPx = b.c; reason = 'TIME'; }
        else {
          pos.liveTrail = {
            trailLineName: tight ? 'EMA24(2.5R锁利)' : 'EMA52',
            trailLineVal: Number(tl.toFixed(1)),
            lockedProfit: pos.dir === 'LONG' ? tl > pos.entry : tl < pos.entry,
            triggerDesc: pos.dir === 'LONG'
              ? `2h收盘跌破 ${tight ? 'EMA24' : 'EMA52'}(${tl.toFixed(1)}) / EMA20窟窿锁利 / 止损 ${pos.stop}`
              : `2h收盘站回 ${tight ? 'EMA24' : 'EMA52'}(${tl.toFixed(1)}) / EMA20窟窿锁利 / 止损 ${pos.stop}`
          };
        }
      }
      if (exitPx !== null) {
        const gross = pos.dir === 'LONG' ? (exitPx - pos.entry) : (pos.entry - exitPx);
        const netR = (gross - (pos.entry + exitPx) * COST_PER_SIDE) / pos.initRisk;
        const pnlUsd = pos.riskUsd * netR;
        const eqBefore = acc.equity;
        acc.equity = Number((acc.equity + pnlUsd).toFixed(2));
        if (pnlUsd < 0) acc.consecLoss = (acc.consecLoss || 0) + 1; else acc.consecLoss = 0;
        acc.recentCloses = (acc.recentCloses || []).filter(x => x.time >= b.closeTime - 24 * 3600000);
        acc.recentCloses.push({ time: b.closeTime, pnlUsd });
        if (acc.recentCloses.reduce((a, x) => a + x.pnlUsd, 0) <= -eqBefore * 0.06 && b.closeTime >= (acc.cbUntil || 0)) {
          acc.cbUntil = b.closeTime + 24 * 3600000;
        }
        acc.trades.push({
          track: trackId, dir: pos.dir, entryTimeStr: pos.entryTimeStr, exitTimeStr: toBjtStr(b.closeTime),
          entryPrice: pos.entry, stopPrice: pos.stop, exitPrice: Number(exitPx.toFixed(1)),
          riskUsd: Number(pos.riskUsd.toFixed(1)), notionalUsd: pos.notionalUsd, btcQty: pos.btcQty, effLev: pos.effLev,
          netR: Number(netR.toFixed(3)), pnlUsd: Number(pnlUsd.toFixed(2)), exitReason: reason, reason: pos.reason,
          entryLogic: null, exitLogic: { plainReason: `2h回踩BPB轨按 ${reason} 平仓`, reviewNote: '' }
        });
        actions.push({ acc: accName, type: 'CLOSE', track: trackId, dir: pos.dir, exitPx: Number(exitPx.toFixed(1)), netR: Number(netR.toFixed(3)), pnlUsd: Number(pnlUsd.toFixed(2)), reason, time: toBjtStr(b.closeTime) });
        logEvent({ acc: accName, type: 'CLOSE', track: trackId, dir: pos.dir, exitPx: Number(exitPx.toFixed(1)), netR: Number(netR.toFixed(3)), pnlUsd: Number(pnlUsd.toFixed(2)), reason, barClose: toBjtStr(b.closeTime) });
        acc.positions[trackId] = null;
        acc.cooldownBars[trackId] = 2;
        acc.bpbPend = null;
      }
      acc.lastProcessedCloseTime[trackId] = b.closeTime;
      continue;
    }
    if ((acc.cooldownBars[trackId] || 0) > 0) { acc.cooldownBars[trackId]--; acc.lastProcessedCloseTime[trackId] = b.closeTime; continue; }
    if (b.closeTime < (acc.cbUntil || 0)) { acc.lastProcessedCloseTime[trackId] = b.closeTime; continue; }
    let pend = acc.bpbPend || null;
    if (pend) {
      if (b.closeTime > pend.expireTime) { pend = null; acc.bpbPend = null; }
      else if (pend.dir === 'LONG') {
        if (b.c < pend.boxEdge - 0.3 * i2h.atr14Ema[i]) { pend = null; acc.bpbPend = null; }
        else {
          if (b.c < b.o || b.l < pend.boExt - 0.3 * i2h.atr14Ema[i]) { pend.pbSeen = true; if (b.l < pend.pbExt) pend.pbExt = b.l; }
          if (!pend.pbSeen && b.h > pend.boExt) pend.boExt = b.h;
          const utcDay = new Date(b.closeTime).getUTCDay();
          if (pend.pbSeen && utcDay >= 1 && utcDay <= 4 && b.c > pend.boExt && b.c > b.o) {
            const stop = pend.pbExt * 0.998, initRisk = b.c - stop, stopPct = initRisk / b.c;
            let curNetSigned = 0;
            for (const p0 of Object.values(acc.positions || {})) if (p0) curNetSigned += p0.dir === 'LONG' ? p0.notionalUsd : -p0.notionalUsd;
            const idleOk = !acc.positions['2h波段轨'] && Math.abs(curNetSigned) <= acc.equity * 0.5;
            if (idleOk && stopPct > 0.005 && stopPct < 0.03) {
              const invVol = Number(getParkInvVol(i2h, i).toFixed(3));
              const sz = calcV77SizeAndCaps(acc, 0.35, invVol, stopPct, 'LONG', b.c);
              if (sz) {
                const btcQty = Number((sz.notionalUsd / b.c).toFixed(4));
                const effLev = Number((sz.notionalUsd / acc.equity).toFixed(2));
                acc.positions[trackId] = {
                  track: trackId, riskWeight: 0.35, v6Mult: invVol, dir: 'LONG',
                  entry: Number(b.c.toFixed(1)), stop: Number(stop.toFixed(1)), initRisk,
                  stopPct: Number((stopPct * 100).toFixed(2)), riskUsd: sz.riskUsd, notionalUsd: sz.notionalUsd,
                  btcQty, effLev, entryTime: b.closeTime, entryTimeStr: toBjtStr(b.closeTime),
                  barsHeld: 0, maxFavR: 0, partialTaken: false, partialPx: 0, partialRealizedUsd: 0,
                  reason: `2h回踩BPB轨 YTC突破${pend.boxEdge.toFixed(0)}→回踩不破→二次突破${pend.boExt.toFixed(0)}(Park${invVol}x · 空窗补位)${sz.note}`,
                  entryLogic: null,
                  liveTrail: { trailLineName: 'EMA52', trailLineVal: Number(i2h.ema52[i].toFixed(1)), lockedProfit: false, triggerDesc: `2h收盘跌破 EMA52(${i2h.ema52[i].toFixed(1)}) / EMA20窟窿锁利 / 止损 ${Number(stop.toFixed(1))}` }
                };
                actions.push({ acc: accName, type: 'OPEN', track: trackId, dir: 'LONG', entry: Number(b.c.toFixed(1)), stop: Number(stop.toFixed(1)), notionalUsd: sz.notionalUsd, effLev, time: toBjtStr(b.closeTime) });
                logEvent({ acc: accName, type: 'OPEN', track: trackId, dir: 'LONG', entry: Number(b.c.toFixed(1)), stop: Number(stop.toFixed(1)), notionalUsd: sz.notionalUsd, effLev, barClose: toBjtStr(b.closeTime) });
              }
            }
            pend = null; acc.bpbPend = null; acc.lastProcessedCloseTime[trackId] = b.closeTime; continue;
          }
        }
      } else {
        if (b.c > pend.boxEdge + 0.3 * i2h.atr14Ema[i]) { pend = null; acc.bpbPend = null; }
        else {
          if (b.c > b.o || b.h > pend.boExt + 0.3 * i2h.atr14Ema[i]) { pend.pbSeen = true; if (b.h > pend.pbExt) pend.pbExt = b.h; }
          if (!pend.pbSeen && b.l < pend.boExt) pend.boExt = b.l;
          const utcDay = new Date(b.closeTime).getUTCDay();
          if (pend.pbSeen && utcDay >= 1 && utcDay <= 4 && b.c < pend.boExt && b.c < b.o) {
            const stop = pend.pbExt * 1.002, initRisk = stop - b.c, stopPct = initRisk / b.c;
            let curNetSigned = 0;
            for (const p0 of Object.values(acc.positions || {})) if (p0) curNetSigned += p0.dir === 'LONG' ? p0.notionalUsd : -p0.notionalUsd;
            const idleOk = !acc.positions['2h波段轨'] && Math.abs(curNetSigned) <= acc.equity * 0.5;
            if (idleOk && stopPct > 0.005 && stopPct < 0.03) {
              const invVol = Number(getParkInvVol(i2h, i).toFixed(3));
              const sz = calcV77SizeAndCaps(acc, 0.35, invVol, stopPct, 'SHORT', b.c);
              if (sz) {
                const btcQty = Number((sz.notionalUsd / b.c).toFixed(4));
                const effLev = Number((sz.notionalUsd / acc.equity).toFixed(2));
                acc.positions[trackId] = {
                  track: trackId, riskWeight: 0.35, v6Mult: invVol, dir: 'SHORT',
                  entry: Number(b.c.toFixed(1)), stop: Number(stop.toFixed(1)), initRisk,
                  stopPct: Number((stopPct * 100).toFixed(2)), riskUsd: sz.riskUsd, notionalUsd: sz.notionalUsd,
                  btcQty, effLev, entryTime: b.closeTime, entryTimeStr: toBjtStr(b.closeTime),
                  barsHeld: 0, maxFavR: 0, partialTaken: false, partialPx: 0, partialRealizedUsd: 0,
                  reason: `2h回踩BPB轨 YTC跌破${pend.boxEdge.toFixed(0)}→反抽不破→二次破位${pend.boExt.toFixed(0)}(Park${invVol}x · 空窗补位)${sz.note}`,
                  entryLogic: null,
                  liveTrail: { trailLineName: 'EMA52', trailLineVal: Number(i2h.ema52[i].toFixed(1)), lockedProfit: false, triggerDesc: `2h收盘站回 EMA52(${i2h.ema52[i].toFixed(1)}) / EMA20窟窿锁利 / 止损 ${Number(stop.toFixed(1))}` }
                };
                actions.push({ acc: accName, type: 'OPEN', track: trackId, dir: 'SHORT', entry: Number(b.c.toFixed(1)), stop: Number(stop.toFixed(1)), notionalUsd: sz.notionalUsd, effLev, time: toBjtStr(b.closeTime) });
                logEvent({ acc: accName, type: 'OPEN', track: trackId, dir: 'SHORT', entry: Number(b.c.toFixed(1)), stop: Number(stop.toFixed(1)), notionalUsd: sz.notionalUsd, effLev, barClose: toBjtStr(b.closeTime) });
              }
            }
            pend = null; acc.bpbPend = null; acc.lastProcessedCloseTime[trackId] = b.closeTime; continue;
          }
        }
      }
    }
    if (!pend) {
      let hi20 = -Infinity, lo20 = Infinity;
      for (let k = i - 20; k < i; k++) { if (b2h[k].h > hi20) hi20 = b2h[k].h; if (b2h[k].l < lo20) lo20 = b2h[k].l; }
      const br = Math.abs(b.c - b.o) / Math.max(1e-9, b.h - b.l);
      const d1 = m2h_1d[i], h4 = m2h_4h[i];
      const d1Bull = d1 >= 55 ? b1d[d1].c > i1d.ema52[d1] : true;
      const d1Bear = d1 >= 55 ? b1d[d1].c < i1d.ema52[d1] : true;
      const h4Bull = h4 >= 55 && b4h[h4].c > i4h.ema52[h4] && i4h.ema24[h4] > i4h.ema52[h4];
      const h4Bear = h4 >= 55 && b4h[h4].c < i4h.ema52[h4] && i4h.ema24[h4] < i4h.ema52[h4];
      if (d1Bull && h4Bull && b.c > hi20 && br >= 0.45 && b.c > b.o) {
        acc.bpbPend = { dir: 'LONG', boxEdge: hi20, boExt: b.h, pbExt: b.l, pbSeen: false, expireTime: b.closeTime + 12 * 2 * 3600000 };
      } else if (d1Bear && h4Bear && b.c < lo20 && br >= 0.45 && b.c < b.o) {
        acc.bpbPend = { dir: 'SHORT', boxEdge: lo20, boExt: b.l, pbExt: b.h, pbSeen: false, expireTime: b.closeTime + 12 * 2 * 3600000 };
      }
    }
    acc.lastProcessedCloseTime[trackId] = b.closeTime;
  }
  return actions;
}

// Engine 5 (v8.1/v8.2): 4h Asymmetric ATR Breakout Track (SMA200 +4.0/-2.5 ATR, 3.0 ATR SL, Strict Next-Bar BE @1.5R, 60-bar Timed Exit, Idle Slot)
function advanceAsymAtr4h(accName, acc, b4h, i4h, endTime) {
  const trackId = '4h非对称ATR轨';
  const lastTs = acc.lastProcessedCloseTime[trackId] || 0;
  const actions = [];
  if (acc.positions[trackId] === undefined) acc.positions[trackId] = null;
  const w = 0.40, slAtr = 3.0, timedBars = 60, beAtR = 1.5;
  for (let i = 205; i < b4h.length; i++) {
    const b = b4h[i], p = b4h[i - 1];
    if (b.closeTime <= lastTs) continue;
    if (b.closeTime > endTime) break;
    let pos = acc.positions[trackId];
    if (pos) {
      pos.barsHeld = (pos.barsHeld || 0) + 1;
      let exitPx = null, reason = null;
      if (pos.dir === 'LONG' ? (b.l <= pos.stop) : (b.h >= pos.stop)) {
        exitPx = pos.stop;
        reason = pos.beArmed ? 'BE_STOP_1.5R' : 'STOP_LOSS';
      } else if (pos.barsHeld >= timedBars) {
        exitPx = b.c; reason = 'TIME_60B';
      }
      if (exitPx !== null) {
        const gross = pos.dir === 'LONG' ? (exitPx - pos.entry) : (pos.entry - exitPx);
        const netR = (gross - (pos.entry + exitPx) * COST_PER_SIDE) / pos.initRisk;
        const pnlUsd = pos.riskUsd * netR;
        const eqBefore = acc.equity;
        acc.equity = Number((acc.equity + pnlUsd).toFixed(2));
        if (pnlUsd < 0) acc.consecLoss = (acc.consecLoss || 0) + 1; else acc.consecLoss = 0;
        acc.recentCloses = (acc.recentCloses || []).filter(x => x.time >= b.closeTime - 24 * 3600000);
        acc.recentCloses.push({ time: b.closeTime, pnlUsd });
        if (acc.recentCloses.reduce((a, x) => a + x.pnlUsd, 0) <= -eqBefore * 0.06 && b.closeTime >= (acc.cbUntil || 0)) {
          acc.cbUntil = b.closeTime + 24 * 3600000;
        }
        acc.trades.push({
          track: trackId, dir: pos.dir, entryTimeStr: pos.entryTimeStr, exitTimeStr: toBjtStr(b.closeTime),
          entryPrice: pos.entry, stopPrice: pos.initStop || pos.stop, exitPrice: Number(exitPx.toFixed(1)),
          riskUsd: Number(pos.riskUsd.toFixed(1)), notionalUsd: pos.notionalUsd, btcQty: pos.btcQty, effLev: pos.effLev,
          netR: Number(netR.toFixed(3)), pnlUsd: Number(pnlUsd.toFixed(2)), exitReason: reason, reason: pos.reason,
          entryLogic: null, exitLogic: { plainReason: `4h非对称ATR轨按 ${reason} 平仓`, reviewNote: '' }
        });
        actions.push({ acc: accName, type: 'CLOSE', track: trackId, dir: pos.dir, exitPx: Number(exitPx.toFixed(1)), netR: Number(netR.toFixed(3)), pnlUsd: Number(pnlUsd.toFixed(2)), reason, time: toBjtStr(b.closeTime) });
        logEvent({ acc: accName, type: 'CLOSE', track: trackId, dir: pos.dir, exitPx: Number(exitPx.toFixed(1)), netR: Number(netR.toFixed(3)), pnlUsd: Number(pnlUsd.toFixed(2)), reason, barClose: toBjtStr(b.closeTime) });
        acc.positions[trackId] = null;
      } else {
        // Strict Next-Bar BE
        const fav = pos.dir === 'LONG' ? (b.h - pos.entry) / pos.initRisk : (pos.entry - b.l) / pos.initRisk;
        if (fav > (pos.maxFavR || 0)) pos.maxFavR = Number(fav.toFixed(2));
        if (fav >= beAtR && !pos.beArmed) {
          pos.stop = pos.dir === 'LONG' ? Math.max(pos.stop, pos.entry) : Math.min(pos.stop, pos.entry);
          pos.beArmed = true;
        }
        pos.liveTrail = {
          trailLineName: pos.beArmed ? '保本止损(BE@1.5R)' : `定时平仓(${pos.barsHeld}/${timedBars}棒)`,
          trailLineVal: Number(pos.stop.toFixed(1)),
          lockedProfit: !!pos.beArmed,
          triggerDesc: `止损 ${pos.stop}${pos.beArmed ? ' (已移至保本)' : ' (浮盈≥1.5R次棒移保本)'} 或满 ${timedBars} 根 4h K 线平仓`
        };
      }
      acc.lastProcessedCloseTime[trackId] = b.closeTime;
      continue;
    }
    if (b.closeTime < (acc.cbUntil || 0)) { acc.lastProcessedCloseTime[trackId] = b.closeTime; continue; }
    const mid = i4h.sma200[i], up = mid + 4.0 * i4h.atr14Ema[i], dn = mid - 2.5 * i4h.atr14Ema[i];
    const prevMid = i4h.sma200[i - 1], prevUp = prevMid + 4.0 * i4h.atr14Ema[i - 1], prevDn = prevMid - 2.5 * i4h.atr14Ema[i - 1];
    const initRisk = slAtr * i4h.atr14Ema[i], stopPct = initRisk / b.c;
    if (stopPct > 0.008 && stopPct < 0.15) {
      let dir = null, stop = 0, bandDesc = '';
      if (b.c > up && p.c <= prevUp) { dir = 'LONG'; stop = b.c - initRisk; bandDesc = `突破SMA200+4.0ATR(${up.toFixed(0)})`; }
      else if (b.c < dn && p.c >= prevDn) { dir = 'SHORT'; stop = b.c + initRisk; bandDesc = `跌破SMA200-2.5ATR(${dn.toFixed(0)})`; }
      if (dir) {
        let curNetSigned = 0;
        for (const p0 of Object.values(acc.positions || {})) if (p0) curNetSigned += p0.dir === 'LONG' ? p0.notionalUsd : -p0.notionalUsd;
        const idleOk = !acc.positions['4h宏观CTA'] && Math.abs(curNetSigned) <= acc.equity * 0.5;
        if (idleOk) {
          const invVol = Number(getParkInvVol(i4h, i).toFixed(3));
          const sz = calcV77SizeAndCaps(acc, w, invVol, stopPct, dir, b.c);
          if (sz) {
            const btcQty = Number((sz.notionalUsd / b.c).toFixed(4));
            const effLev = Number((sz.notionalUsd / acc.equity).toFixed(2));
            acc.positions[trackId] = {
              track: trackId, riskWeight: w, v6Mult: invVol, dir,
              entry: Number(b.c.toFixed(1)), stop: Number(stop.toFixed(1)), initStop: Number(stop.toFixed(1)), initRisk,
              stopPct: Number((stopPct * 100).toFixed(2)), riskUsd: sz.riskUsd, notionalUsd: sz.notionalUsd,
              btcQty, effLev, entryTime: b.closeTime, entryTimeStr: toBjtStr(b.closeTime),
              barsHeld: 0, maxFavR: 0, beArmed: false, partialTaken: false, partialPx: 0, partialRealizedUsd: 0,
              reason: `4h非对称ATR轨 ${bandDesc}(Park${invVol}x · 空窗补位)${sz.note}`,
              entryLogic: null,
              liveTrail: { trailLineName: `定时平仓(0/${timedBars}棒)`, trailLineVal: Number(stop.toFixed(1)), lockedProfit: false, triggerDesc: `3.0ATR止损 ${Number(stop.toFixed(1))} / 浮盈≥1.5R次棒移保本 / 满${timedBars}棒平仓` }
            };
            actions.push({ acc: accName, type: 'OPEN', track: trackId, dir, entry: Number(b.c.toFixed(1)), stop: Number(stop.toFixed(1)), notionalUsd: sz.notionalUsd, effLev, time: toBjtStr(b.closeTime) });
            logEvent({ acc: accName, type: 'OPEN', track: trackId, dir, entry: Number(b.c.toFixed(1)), stop: Number(stop.toFixed(1)), notionalUsd: sz.notionalUsd, effLev, barClose: toBjtStr(b.closeTime) });
          }
        }
      }
    }
    acc.lastProcessedCloseTime[trackId] = b.closeTime;
  }
  return actions;
}

// Engine 6 (v8.2): 4h Weekly High/Low Breakout Track (Prev UTC Week HL + SMA200 Filter, 2.5 ATR SL, Strict Next-Bar BE @1.5R, 42-bar Timed Exit, Idle Slot)
function advanceWeeklyHL4h(accName, acc, b4h, i4h, endTime) {
  const trackId = '4h周高低突破轨';
  const lastTs = acc.lastProcessedCloseTime[trackId] || 0;
  const actions = [];
  if (acc.positions[trackId] === undefined) acc.positions[trackId] = null;
  const w = 0.30, slAtr = 2.5, beAtR = 1.5, maxHold = 42;
  let curWeekId = -1, curWHi = -Infinity, curWLo = Infinity, prevWHi = null, prevWLo = null;
  for (let i = 0; i < b4h.length; i++) {
    const b = b4h[i];
    const wId = Math.floor((b.openTime + 3 * 86400000) / (7 * 86400000));
    if (wId !== curWeekId) {
      if (curWeekId !== -1) { prevWHi = curWHi; prevWLo = curWLo; }
      curWeekId = wId; curWHi = b.h; curWLo = b.l;
    } else {
      if (b.h > curWHi) curWHi = b.h;
      if (b.l < curWLo) curWLo = b.l;
    }
    if (b.closeTime <= lastTs) continue;
    if (b.closeTime > endTime) break;
    let pos = acc.positions[trackId];
    if (pos) {
      pos.barsHeld = (pos.barsHeld || 0) + 1;
      let exitPx = null, reason = null;
      if (pos.dir === 'LONG' ? (b.l <= pos.stop) : (b.h >= pos.stop)) {
        exitPx = pos.stop;
        reason = pos.beArmed ? 'BE_STOP_1.5R' : 'STOP_LOSS';
      } else if (pos.barsHeld >= maxHold) {
        exitPx = b.c; reason = 'TIME_42B';
      }
      if (exitPx !== null) {
        const gross = pos.dir === 'LONG' ? (exitPx - pos.entry) : (pos.entry - exitPx);
        const netR = (gross - (pos.entry + exitPx) * COST_PER_SIDE) / pos.initRisk;
        const pnlUsd = pos.riskUsd * netR;
        const eqBefore = acc.equity;
        acc.equity = Number((acc.equity + pnlUsd).toFixed(2));
        if (pnlUsd < 0) acc.consecLoss = (acc.consecLoss || 0) + 1; else acc.consecLoss = 0;
        acc.recentCloses = (acc.recentCloses || []).filter(x => x.time >= b.closeTime - 24 * 3600000);
        acc.recentCloses.push({ time: b.closeTime, pnlUsd });
        if (acc.recentCloses.reduce((a, x) => a + x.pnlUsd, 0) <= -eqBefore * 0.06 && b.closeTime >= (acc.cbUntil || 0)) {
          acc.cbUntil = b.closeTime + 24 * 3600000;
        }
        acc.trades.push({
          track: trackId, dir: pos.dir, entryTimeStr: pos.entryTimeStr, exitTimeStr: toBjtStr(b.closeTime),
          entryPrice: pos.entry, stopPrice: pos.initStop || pos.stop, exitPrice: Number(exitPx.toFixed(1)),
          riskUsd: Number(pos.riskUsd.toFixed(1)), notionalUsd: pos.notionalUsd, btcQty: pos.btcQty, effLev: pos.effLev,
          netR: Number(netR.toFixed(3)), pnlUsd: Number(pnlUsd.toFixed(2)), exitReason: reason, reason: pos.reason,
          entryLogic: null, exitLogic: { plainReason: `4h周高低突破轨按 ${reason} 平仓`, reviewNote: '' }
        });
        actions.push({ acc: accName, type: 'CLOSE', track: trackId, dir: pos.dir, exitPx: Number(exitPx.toFixed(1)), netR: Number(netR.toFixed(3)), pnlUsd: Number(pnlUsd.toFixed(2)), reason, time: toBjtStr(b.closeTime) });
        logEvent({ acc: accName, type: 'CLOSE', track: trackId, dir: pos.dir, exitPx: Number(exitPx.toFixed(1)), netR: Number(netR.toFixed(3)), pnlUsd: Number(pnlUsd.toFixed(2)), reason, barClose: toBjtStr(b.closeTime) });
        acc.positions[trackId] = null;
      } else {
        // Strict Next-Bar BE
        const fav = pos.dir === 'LONG' ? (b.h - pos.entry) / pos.initRisk : (pos.entry - b.l) / pos.initRisk;
        if (fav > (pos.maxFavR || 0)) pos.maxFavR = Number(fav.toFixed(2));
        if (fav >= beAtR && !pos.beArmed) {
          pos.stop = pos.dir === 'LONG' ? Math.max(pos.stop, pos.entry) : Math.min(pos.stop, pos.entry);
          pos.beArmed = true;
        }
        pos.liveTrail = {
          trailLineName: pos.beArmed ? '保本止损(BE@1.5R)' : `定时平仓(${pos.barsHeld}/${maxHold}棒)`,
          trailLineVal: Number(pos.stop.toFixed(1)),
          lockedProfit: !!pos.beArmed,
          triggerDesc: `止损 ${pos.stop}${pos.beArmed ? ' (已移至保本)' : ' (浮盈≥1.5R次棒移保本)'} 或满 ${maxHold} 根 4h K 线平仓`
        };
      }
      acc.lastProcessedCloseTime[trackId] = b.closeTime;
      continue;
    }
    if (b.closeTime < (acc.cbUntil || 0)) { acc.lastProcessedCloseTime[trackId] = b.closeTime; continue; }
    if (i >= 225 && prevWHi !== null && acc.whlTradedWeekId !== wId) {
      const initRisk = slAtr * i4h.atr14Ema[i], stopPct = initRisk / b.c;
      if (stopPct > 0.008 && stopPct < 0.14) {
        let dir = null, stop = 0, trigDesc = '';
        if (b.c > prevWHi && b4h[i - 1].c <= prevWHi && b.c > i4h.sma200[i]) {
          dir = 'LONG'; stop = b.c - initRisk; trigDesc = `突破上周高点${prevWHi.toFixed(0)}且站上SMA200`;
        } else if (b.c < prevWLo && b4h[i - 1].c >= prevWLo && b.c < i4h.sma200[i]) {
          dir = 'SHORT'; stop = b.c + initRisk; trigDesc = `跌破上周低点${prevWLo.toFixed(0)}且低于SMA200`;
        }
        if (dir) {
          let curNetSigned = 0;
          for (const p0 of Object.values(acc.positions || {})) if (p0) curNetSigned += p0.dir === 'LONG' ? p0.notionalUsd : -p0.notionalUsd;
          const idleOk = !acc.positions['4h宏观CTA'] && !acc.positions['4h非对称ATR轨'] && Math.abs(curNetSigned) <= acc.equity * 0.5;
          if (idleOk) {
            const invVol = Number(getParkInvVol(i4h, i).toFixed(3));
            const sz = calcV77SizeAndCaps(acc, w, invVol, stopPct, dir, b.c);
            if (sz) {
              const btcQty = Number((sz.notionalUsd / b.c).toFixed(4));
              const effLev = Number((sz.notionalUsd / acc.equity).toFixed(2));
              acc.positions[trackId] = {
                track: trackId, riskWeight: w, v6Mult: invVol, dir,
                entry: Number(b.c.toFixed(1)), stop: Number(stop.toFixed(1)), initStop: Number(stop.toFixed(1)), initRisk,
                stopPct: Number((stopPct * 100).toFixed(2)), riskUsd: sz.riskUsd, notionalUsd: sz.notionalUsd,
                btcQty, effLev, entryTime: b.closeTime, entryTimeStr: toBjtStr(b.closeTime),
                barsHeld: 0, maxFavR: 0, beArmed: false, partialTaken: false, partialPx: 0, partialRealizedUsd: 0,
                reason: `4h周高低突破轨 ${trigDesc}(Park${invVol}x · 空窗补位)${sz.note}`,
                entryLogic: null,
                liveTrail: { trailLineName: `定时平仓(0/${maxHold}棒)`, trailLineVal: Number(stop.toFixed(1)), lockedProfit: false, triggerDesc: `2.5ATR止损 ${Number(stop.toFixed(1))} / 浮盈≥1.5R次棒移保本 / 满${maxHold}棒平仓` }
              };
              acc.whlTradedWeekId = wId;
              actions.push({ acc: accName, type: 'OPEN', track: trackId, dir, entry: Number(b.c.toFixed(1)), stop: Number(stop.toFixed(1)), notionalUsd: sz.notionalUsd, effLev, time: toBjtStr(b.closeTime) });
              logEvent({ acc: accName, type: 'OPEN', track: trackId, dir, entry: Number(b.c.toFixed(1)), stop: Number(stop.toFixed(1)), notionalUsd: sz.notionalUsd, effLev, barClose: toBjtStr(b.closeTime) });
            }
          }
        }
      }
    }
    acc.lastProcessedCloseTime[trackId] = b.closeTime;
  }
  return actions;
}

function backfillMissingLogic(state, tracksData) {
  const tdMap = Object.fromEntries(tracksData.map(td => [td.trackId, td]));
  for (const [verKey, acc] of [['v40', state.v40], ['v50', state.v50], ['v60', state.v60], ['v61', state.v61], ['v62', state.v62], ['v63', state.v63], ['v64', state.v64], ['v77', state.v77], ['v79', state.v79], ['v80', state.v80], ['v82', state.v82]]) {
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
      const v5Tight = (verKey === 'v50' || verKey === 'v60' || verKey === 'v61' || verKey === 'v62' || verKey === 'v63' || verKey === 'v64' || verKey === 'v77' || verKey === 'v79' || verKey === 'v80' || verKey === 'v82' || verKey === 'v83') && (pos.maxFavR || 0) >= 2.5;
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
    const uUsd = Number((pos.riskUsd * remainFrac * estNetR + (pos.openFee || 0)).toFixed(2));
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
  const m2h_1d = alignHTF(b2h, b1d), m1h_1d = alignHTF(b1h, b1d), m30_1d = alignHTF(b30, b1d), m4h_1d = alignHTF(b4h, b1d);

  const mkHtf = (map, m1, md) => (i) => {
    const h4 = map[i], d1 = md[i];
    if (h4 < 60) return { bull: false, bear: false, h4High: 0, h4Low: 0, h4Close: 0, h4Ema52: 0, h1Close: null, h1Ema52: null, h4EmaBull: false, h4EmaBear: false, d1Bull: true, d1Bear: true, h4MacdBull: false, h4MacdBear: false, d1Tsmom: 0, d1Pos90: 0.5, d1CloseBias: 0 };
    let h4High = -1e9, h4Low = 1e9;
    for (let k = h4 - 20; k <= h4; k++) { if (b4h[k].h > h4High) h4High = b4h[k].h; if (b4h[k].l < h4Low) h4Low = b4h[k].l; }
    let bull = b4h[h4].c > i4h.ema52[h4], bear = b4h[h4].c < i4h.ema52[h4];
    let h1Close = null, h1Ema52 = null;
    if (m1) {
      const h1 = m1[i];
      if (h1 < 60) return { bull: false, bear: false, h4High, h4Low, h4Close: b4h[h4].c, h4Ema52: i4h.ema52[h4], h1Close: null, h1Ema52: null, h4EmaBull: false, h4EmaBear: false, d1Bull: true, d1Bear: true, h4MacdBull: false, h4MacdBear: false, d1Tsmom: 0, d1Pos90: 0.5, d1CloseBias: 0 };
      h1Close = b1h[h1].c; h1Ema52 = i1h.ema52[h1];
      bull = bull && h1Close > h1Ema52; bear = bear && h1Close < h1Ema52;
    }
    const h4EmaBull = i4h.ema24[h4] > i4h.ema52[h4], h4EmaBear = i4h.ema24[h4] < i4h.ema52[h4];
    const d1Bull = d1 >= 55 ? b1d[d1].c > i1d.ema52[d1] : true;
    const d1Bear = d1 >= 55 ? b1d[d1].c < i1d.ema52[d1] : true;
    const h4MacdBull = i4h.dif[h4] > i4h.dea[h4], h4MacdBear = i4h.dif[h4] < i4h.dea[h4];
    const d1Tsmom = d1 >= 60 ? i1d.tsmom[d1] : 0;
    const d1Pos90 = d1 >= 90 ? i1d.pos90[d1] : 0.5;
    let d1CloseBias = 0;
    if (d1 >= 2) {
      if (b1d[d1].c > b1d[d1 - 1].h) d1CloseBias = 1;
      else if (b1d[d1].c < b1d[d1 - 1].l) d1CloseBias = -1;
    }
    return { bull, bear, h4High, h4Low, h4Close: b4h[h4].c, h4Ema52: i4h.ema52[h4], h1Close, h1Ema52, h4EmaBull, h4EmaBear, d1Bull, d1Bear, h4MacdBull, h4MacdBear, d1Tsmom, d1Pos90, d1CloseBias };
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
  } {
    if(!state)state=JSON.parse(fs.readFileSync(STATE_PATH,'utf8'));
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
    if (!state.v77) {
      state.v77 = mkAcc();
      state.v77.peakEquity = INITIAL_EQUITY;
      state.v77.consecLoss = 0;
      state.v77.positions['4h震荡轨'] = null;
      state.v77.positions['4h宏观CTA'] = null;
      state.v77.cooldownBars['4h震荡轨'] = 0;
      state.v77.lastProcessedCloseTime['4h震荡轨'] = b4h[b4h.length - 1].closeTime;
      state.v77.lastProcessedCloseTime['4h宏观CTA'] = b4h[b4h.length - 1].closeTime;
      logEvent({ type: 'UPGRADE_V71_TO_V77_ACCOUNT', livePrice, joinedAt: toBjtStr(now), initialEquity: INITIAL_EQUITY });
    }
    if (!state.v79) {
      state.v79 = mkAcc();
      state.v79.peakEquity = INITIAL_EQUITY;
      state.v79.consecLoss = 0;
      state.v79.positions['4h震荡轨'] = null;
      state.v79.positions['4h宏观CTA'] = null;
      state.v79.cooldownBars['4h震荡轨'] = 0;
      state.v79.lastProcessedCloseTime['4h震荡轨'] = b4h[b4h.length - 1].closeTime;
      state.v79.lastProcessedCloseTime['4h宏观CTA'] = b4h[b4h.length - 1].closeTime;
      logEvent({ type: 'UPGRADE_V78_TO_V79_ACCOUNT', livePrice, joinedAt: toBjtStr(now), initialEquity: INITIAL_EQUITY });
    }
    if (!state.v80) {
      state.v80 = mkAcc();
      state.v80.peakEquity = INITIAL_EQUITY;
      state.v80.consecLoss = 0;
      state.v80.positions['4h震荡轨'] = null;
      state.v80.positions['4h宏观CTA'] = null;
      state.v80.positions['2h回踩BPB轨'] = null;
      state.v80.cooldownBars['4h震荡轨'] = 0;
      state.v80.cooldownBars['2h回踩BPB轨'] = 0;
      state.v80.bpbPend = null;
      state.v80.lastProcessedCloseTime['4h震荡轨'] = b4h[b4h.length - 1].closeTime;
      state.v80.lastProcessedCloseTime['4h宏观CTA'] = b4h[b4h.length - 1].closeTime;
      state.v80.lastProcessedCloseTime['2h回踩BPB轨'] = b2h[b2h.length - 1].closeTime;
      logEvent({ type: 'ADD_V80_BPB_ACCOUNT', livePrice, joinedAt: toBjtStr(now), initialEquity: INITIAL_EQUITY });
    }
    if (!state.v82) {
      state.v82 = mkAcc();
      state.v82.peakEquity = INITIAL_EQUITY;
      state.v82.consecLoss = 0;
      state.v82.positions['4h震荡轨'] = null;
      state.v82.positions['4h宏观CTA'] = null;
      state.v82.positions['2h回踩BPB轨'] = null;
      state.v82.positions['4h非对称ATR轨'] = null;
      state.v82.positions['4h周高低突破轨'] = null;
      state.v82.cooldownBars['4h震荡轨'] = 0;
      state.v82.cooldownBars['2h回踩BPB轨'] = 0;
      state.v82.bpbPend = null;
      state.v82.whlTradedWeekId = -1;
      state.v82.lastProcessedCloseTime['4h震荡轨'] = b4h[b4h.length - 1].closeTime;
      state.v82.lastProcessedCloseTime['4h宏观CTA'] = b4h[b4h.length - 1].closeTime;
      state.v82.lastProcessedCloseTime['2h回踩BPB轨'] = b2h[b2h.length - 1].closeTime;
      state.v82.lastProcessedCloseTime['4h非对称ATR轨'] = b4h[b4h.length - 1].closeTime;
      state.v82.lastProcessedCloseTime['4h周高低突破轨'] = b4h[b4h.length - 1].closeTime;
      logEvent({ type: 'ADD_V82_WEEKLYHL_ACCOUNT', livePrice, joinedAt: toBjtStr(now), initialEquity: INITIAL_EQUITY });
    }
    if (!state.v83) {
      state.v83 = mkAcc();
      state.v83.peakEquity = INITIAL_EQUITY;
      state.v83.consecLoss = 0;
      state.v83.positions['4h震荡轨'] = null;
      state.v83.positions['4h宏观CTA'] = null;
      state.v83.positions['2h回踩BPB轨'] = null;
      state.v83.positions['4h非对称ATR轨'] = null;
      state.v83.positions['4h周高低突破轨'] = null;
      state.v83.cooldownBars['4h震荡轨'] = 0;
      state.v83.cooldownBars['2h回踩BPB轨'] = 0;
      state.v83.bpbPend = null;
      state.v83.whlTradedWeekId = -1;
      state.v83.lastProcessedCloseTime['4h震荡轨'] = b4h[b4h.length - 1].closeTime;
      state.v83.lastProcessedCloseTime['4h宏观CTA'] = b4h[b4h.length - 1].closeTime;
      state.v83.lastProcessedCloseTime['2h回踩BPB轨'] = b2h[b2h.length - 1].closeTime;
      state.v83.lastProcessedCloseTime['4h非对称ATR轨'] = b4h[b4h.length - 1].closeTime;
      state.v83.lastProcessedCloseTime['4h周高低突破轨'] = b4h[b4h.length - 1].closeTime;
      logEvent({ type: 'ADD_V83_D1CLOSEBIAS_ACCOUNT', livePrice, joinedAt: toBjtStr(now), initialEquity: INITIAL_EQUITY });
    }
    delete state.v78;
    delete state.v71;
    const targetEnd30d = state.startTime + 30 * 86400000;
    if (state.endTime < targetEnd30d) {
      state.endTime = targetEnd30d;
      state.endTimeStr = toBjtStr(targetEnd30d);
      logEvent({ type: 'EXTEND_30D_CHALLENGE', newEndTimeStr: state.endTimeStr, extendedAt: toBjtStr(now) });
    }
    state.challengeName = '30 天前瞻实时模拟实战（v4.0 ~ v8.3-Audit 十三账户同步）';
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
    ...advanceChanHub4h('v6.4', state.v64, b4h, i4h, state.endTime, 'v64')
  ];
  const a77 = [
    ...advanceAccount('v7.7', state.v77, tracksData, state.endTime, 'v77'),
    ...advanceChanHub4h('v7.7', state.v77, b4h, i4h, state.endTime, 'v77'),
    ...advanceDonchian4h('v7.7', state.v77, b4h, i4h, state.endTime, i1d, m4h_1d)
  ];
  const a79 = [
    ...advanceAccount('v7.9', state.v79, tracksData, state.endTime, 'v79'),
    ...advanceChanHub4h('v7.9', state.v79, b4h, i4h, state.endTime, 'v79'),
    ...advanceDonchian4h('v7.9', state.v79, b4h, i4h, state.endTime, i1d, m4h_1d)
  ];
  const a80 = [
    ...advanceAccount('v8.0-BPB', state.v80, tracksData, state.endTime, 'v80'),
    ...advanceChanHub4h('v8.0-BPB', state.v80, b4h, i4h, state.endTime, 'v80'),
    ...advanceDonchian4h('v8.0-BPB', state.v80, b4h, i4h, state.endTime, i1d, m4h_1d),
    ...advanceYtcBpb2h('v8.0-BPB', state.v80, b2h, i2h, b4h, i4h, m2h_4h, b1d, i1d, m2h_1d, state.endTime)
  ];
  const a82 = [
    ...advanceAccount('v8.2-WeeklyHL', state.v82, tracksData, state.endTime, 'v82'),
    ...advanceChanHub4h('v8.2-WeeklyHL', state.v82, b4h, i4h, state.endTime, 'v82'),
    ...advanceDonchian4h('v8.2-WeeklyHL', state.v82, b4h, i4h, state.endTime, i1d, m4h_1d),
    ...advanceYtcBpb2h('v8.2-WeeklyHL', state.v82, b2h, i2h, b4h, i4h, m2h_4h, b1d, i1d, m2h_1d, state.endTime),
    ...advanceAsymAtr4h('v8.2-WeeklyHL', state.v82, b4h, i4h, state.endTime),
    ...advanceWeeklyHL4h('v8.2-WeeklyHL', state.v82, b4h, i4h, state.endTime)
  ];
  const a83 = [
    ...advanceAccount('v8.3-D1CloseBias', state.v83, tracksData, state.endTime, 'v83'),
    ...advanceChanHub4h('v8.3-D1CloseBias', state.v83, b4h, i4h, state.endTime, 'v83'),
    ...advanceDonchian4h('v8.3-D1CloseBias', state.v83, b4h, i4h, state.endTime, i1d, m4h_1d),
    ...advanceYtcBpb2h('v8.3-D1CloseBias', state.v83, b2h, i2h, b4h, i4h, m2h_4h, b1d, i1d, m2h_1d, state.endTime),
    ...advanceAsymAtr4h('v8.3-D1CloseBias', state.v83, b4h, i4h, state.endTime),
    ...advanceWeeklyHL4h('v8.3-D1CloseBias', state.v83, b4h, i4h, state.endTime)
  ];
  const a83Audit = advanceAudit(state, {'30m':b30,'1h':b1h,'4h':b4h,'1d':b1d}, logEvent, 'v83Audit', { risk: 0.0185, legacySize: true, partialTrim: true });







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
    v64: summarizeLive(state.v64, livePrice),
    v77: summarizeLive(state.v77, livePrice),
    v79: summarizeLive(state.v79, livePrice),
    v80: summarizeLive(state.v80, livePrice),
    v82: summarizeLive(state.v82, livePrice),
    v83: summarizeLive(state.v83, livePrice),
    v83Audit: summarizeLive(state.v83Audit, livePrice)
  };
  if (state.v77 && state.summary.v77) {
    state.v77.peakEquity = Math.max(state.v77.peakEquity || INITIAL_EQUITY, state.summary.v77.totalEquity);
  }
  if (state.v79 && state.summary.v79) {
    state.v79.peakEquity = Math.max(state.v79.peakEquity || INITIAL_EQUITY, state.summary.v79.totalEquity);
  }
  if (state.v80 && state.summary.v80) {
    state.v80.peakEquity = Math.max(state.v80.peakEquity || INITIAL_EQUITY, state.summary.v80.totalEquity);
  }
  if (state.v82 && state.summary.v82) {
    state.v82.peakEquity = Math.max(state.v82.peakEquity || INITIAL_EQUITY, state.summary.v82.totalEquity);
  }
  if (state.v83 && state.summary.v83) {
    state.v83.peakEquity = Math.max(state.v83.peakEquity || INITIAL_EQUITY, state.summary.v83.totalEquity);
  }
  // v83Audit peak is updated by closed bars only.




  logEvent({ type: 'SCAN', scanCount: state.scanCount, livePrice, v40Eq: state.summary.v40.totalEquity, v50Eq: state.summary.v50.totalEquity, v60Eq: state.summary.v60.totalEquity, v61Eq: state.summary.v61.totalEquity, v62Eq: state.summary.v62.totalEquity, v63Eq: state.summary.v63.totalEquity, v64Eq: state.summary.v64.totalEquity, v77Eq: state.summary.v77.totalEquity, v79Eq: state.summary.v79.totalEquity, v80Eq: state.summary.v80.totalEquity, v82Eq: state.summary.v82.totalEquity, v83Eq: state.summary.v83.totalEquity, v83AuditEq: state.summary.v83Audit.totalEquity, actions: a40.length + a50.length + a60.length + a61.length + a62.length + a63.length + a64.length + a77.length + a79.length + a80.length + a82.length + a83.length + a83Audit.length });
  commit(state);
  console.log(`[30D LIVE PAPER #${state.scanCount}] ${state.lastScanStr} | BTC=${livePrice} | 1d=${state.marketSnapshot.d1Bias} | 4h=${state.marketSnapshot.h4Bias} | 1h=${state.marketSnapshot.h1Bias}`);
  console.log(`  v4.0 四法融合: 净值 ${state.summary.v40.totalEquity}U (${state.summary.v40.returnPct >= 0 ? '+' : ''}${state.summary.v40.returnPct}%) | 持仓 ${state.summary.v40.openPositions.length} | 已平 ${state.summary.v40.closedCount}`);
  console.log(`  v5.0 趋势锁利: 净值 ${state.summary.v50.totalEquity}U (${state.summary.v50.returnPct >= 0 ? '+' : ''}${state.summary.v50.returnPct}%) | 持仓 ${state.summary.v50.openPositions.length} | 已平 ${state.summary.v50.closedCount}`);
  console.log(`  v6.0 终极融合: 净值 ${state.summary.v60.totalEquity}U (${state.summary.v60.returnPct >= 0 ? '+' : ''}${state.summary.v60.returnPct}%) | 持仓 ${state.summary.v60.openPositions.length} | 已平 ${state.summary.v60.closedCount}`);
  console.log(`  v6.1 趋势进化: 净值 ${state.summary.v61.totalEquity}U (${state.summary.v61.returnPct >= 0 ? '+' : ''}${state.summary.v61.returnPct}%) | 持仓 ${state.summary.v61.openPositions.length} | 已平 ${state.summary.v61.closedCount}`);
  console.log(`  v6.2 机构流波: 净值 ${state.summary.v62.totalEquity}U (${state.summary.v62.returnPct >= 0 ? '+' : ''}${state.summary.v62.returnPct}%) | 持仓 ${state.summary.v62.openPositions.length} | 已平 ${state.summary.v62.closedCount}`);
  console.log(`  v6.3 双引擎版: 净值 ${state.summary.v63.totalEquity}U (${state.summary.v63.returnPct >= 0 ? '+' : ''}${state.summary.v63.returnPct}%) | 持仓 ${state.summary.v63.openPositions.length} | 已平 ${state.summary.v63.closedCount}`);
  console.log(`  v6.4 精控双引擎: 净值 ${state.summary.v64.totalEquity}U (${state.summary.v64.returnPct >= 0 ? '+' : ''}${state.summary.v64.returnPct}%) | 持仓 ${state.summary.v64.openPositions.length} | 已平 ${state.summary.v64.closedCount}`);
  console.log(`  v7.7 机构量化旗舰: 净值 ${state.summary.v77.totalEquity}U (${state.summary.v77.returnPct >= 0 ? '+' : ''}${state.summary.v77.returnPct}%) | 持仓 ${state.summary.v77.openPositions.length} | 已平 ${state.summary.v77.closedCount}`);
  console.log(`  v7.9 全天候冠军(EMA20窟窿): 净值 ${state.summary.v79.totalEquity}U (${state.summary.v79.returnPct >= 0 ? '+' : ''}${state.summary.v79.returnPct}%) | 持仓 ${state.summary.v79.openPositions.length} | 已平 ${state.summary.v79.closedCount}`);
  console.log(`  v8.0-BPB 六轨旗舰(+YTC BPB): 净值 ${state.summary.v80.totalEquity}U (${state.summary.v80.returnPct >= 0 ? '+' : ''}${state.summary.v80.returnPct}%) | 持仓 ${state.summary.v80.openPositions.length} | 已平 ${state.summary.v80.closedCount}`);
  console.log(`  v8.2-WeeklyHL 八轨总擂主(+AsymATR+WeeklyHL): 净值 ${state.summary.v82.totalEquity}U (${state.summary.v82.returnPct >= 0 ? '+' : ''}${state.summary.v82.returnPct}%) | 持仓 ${state.summary.v82.openPositions.length} | 已平 ${state.summary.v82.closedCount}`);
  console.log(`  v8.3-D1CloseBias 八轨新擂主(+1D收盘偏向刹车): 净值 ${state.summary.v83.totalEquity}U (${state.summary.v83.returnPct >= 0 ? '+' : ''}${state.summary.v83.returnPct}%) | 持仓 ${state.summary.v83.openPositions.length} | 已平 ${state.summary.v83.closedCount}`);
  console.log(`  v8.3-Audit 第13版进取严审版(1.85%+legacySize+精确部分减仓): 净值 ${state.summary.v83Audit.totalEquity}U (${state.summary.v83Audit.returnPct >= 0 ? '+' : ''}${state.summary.v83Audit.returnPct}%) | 持仓 ${state.summary.v83Audit.openPositions.length} | 已平 ${state.summary.v83Audit.closedCount}`);
  if (a40.length || a50.length || a60.length || a61.length || a62.length || a63.length || a64.length || a77.length || a79.length || a80.length || a82.length || a83.length || a83Audit.length) console.log('  New Actions:', JSON.stringify([...a40, ...a50, ...a60, ...a61, ...a62, ...a63, ...a64, ...a77, ...a79, ...a80, ...a82, ...a83, ...a83Audit]));
}

function atomic(file,data){
 const tmp=file+'.'+process.pid+'.tmp'
 fs.writeFileSync(tmp,data,{flush:true})
 fs.renameSync(tmp,file)
}
function flushLog(batch){
 if(!batch?.length)return
 const prior=fs.existsSync(LOG_PATH)?fs.readFileSync(LOG_PATH,'utf8'):''
 const ids=new Set(prior.split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line).eventId))
 const extra=batch.filter(e=>!ids.has(e.eventId)).map(e=>JSON.stringify(e)+'\n').join('')
 if(extra)atomic(LOG_PATH,prior+(prior&&!prior.endsWith('\n')?'\n':'')+extra)
}
function commit(state){
 const outbox=buffer.map((e,i)=>({...e,eventId:state.startTime+'-'+state.scanCount+'-'+i}))
 state.auditOutbox=outbox
 atomic(STATE_PATH,JSON.stringify(state))
 flushLog(outbox)
}
async function locked(){
 const lock=STATE_PATH+'.lock'
 fs.mkdirSync(DATA_DIR,{recursive:true})
 const fd=fs.openSync(lock,'wx')
 try{
  fs.writeFileSync(fd,String(process.pid))
  if(fs.existsSync(STATE_PATH))flushLog(JSON.parse(fs.readFileSync(STATE_PATH,'utf8')).auditOutbox)
  await main()
 }finally{fs.closeSync(fd);fs.unlinkSync(lock)}
}
locked().catch(e=>{console.error(e);process.exitCode=1})
