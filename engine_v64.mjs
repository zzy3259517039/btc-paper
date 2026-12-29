import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORK_DIR = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(WORK_DIR, 'data');
const COST_PER_SIDE = 0.0007;        // 0.14% round-trip
const STRESS_COST_PER_SIDE = 0.0010; // 0.20% stress test
const INITIAL_EQUITY = 10000;

function toBjtStr(ms) { return new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' '); }
function toBjtDay(ms) { return new Date(ms + 8 * 3600000).toISOString().slice(0, 10); }
function synthPeriod(srcBars, hours, reqCount) {
  const out = [], msPeriod = hours * 3600000;
  let cur = null;
  for (const b of srcBars) {
    const bucket = Math.floor(b.openTime / msPeriod) * msPeriod;
    if (!cur || cur.openTime !== bucket) {
      if (cur && cur.count === reqCount) out.push(cur);
      cur = { openTime: bucket, closeTime: b.closeTime, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0, closed: true, count: 1 };
    } else {
      cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; cur.v += (b.v || 0); cur.closeTime = b.closeTime; cur.count++;
    }
  }
  if (cur && cur.count === reqCount) out.push(cur);
  return out;
}
function calcEMA(vals, period) {
  const k = 2 / (period + 1), out = new Float64Array(vals.length);
  let ema = vals[0]; out[0] = ema;
  for (let i = 1; i < vals.length; i++) { ema = (vals[i] - ema) * k + ema; out[i] = ema; }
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
function calcATR(bars, period = 14) {
  const tr = new Float64Array(bars.length);
  for (let i = 0; i < bars.length; i++) {
    tr[i] = i === 0 ? bars[i].h - bars[i].l : Math.max(bars[i].h - bars[i].l, Math.abs(bars[i].h - bars[i - 1].c), Math.abs(bars[i].l - bars[i - 1].c));
  }
  return calcEMA(tr, period);
}
function calcIndicators(bars) {
  const cl = bars.map(b => b.c), vol = bars.map(b => b.v || 0);
  const ema12 = calcEMA(cl, 12), ema26 = calcEMA(cl, 26);
  const ema24 = calcEMA(cl, 24), ema52 = calcEMA(cl, 52), ema60 = calcEMA(cl, 60);
  const dif = new Float64Array(cl.length);
  for (let i = 0; i < cl.length; i++) dif[i] = ema12[i] - ema26[i];
  const dea = calcEMA(dif, 9), macd = new Float64Array(cl.length);
  for (let i = 0; i < cl.length; i++) macd[i] = 2 * (dif[i] - dea[i]);
  const atr14 = calcATR(bars, 14);
  const atrPct = new Float64Array(bars.length);
  for (let i = 0; i < bars.length; i++) atrPct[i] = atr14[i] / Math.max(1e-9, cl[i]);
  const atrPctBase = calcSMA(atrPct, 100);
  return { ema24, ema52, ema60, dif, dea, macd, atr14, volMa20: calcSMA(vol, 20), atrPct, atrPctBase };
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

// Engine 1: v6.2 Trend Tracks (2h / 1h / 30m)
function runTrendTrack(trackId, bars, ind, sw, htfFn, cfg) {
  const trades = [];
  let pos = null, cd = -1;
  for (let i = 80; i < bars.length; i++) {
    const b = bars[i], p = bars[i - 1];
    if (pos) {
      const fav = pos.dir === 'LONG' ? (b.h - pos.entry) / pos.initRisk : (pos.entry - b.l) / pos.initRisk;
      if (fav > pos.maxFavR) pos.maxFavR = fav;

      let exitPx = null, reason = null;
      const stopHit = pos.dir === 'LONG' ? (b.l <= pos.stop) : (b.h >= pos.stop);
      if (stopHit) { exitPx = pos.stop; reason = 'STOP_LOSS'; }
      else {
        let stlHit = false;
        if (pos.maxFavR >= 1.2 && i - pos.entryIdx >= 3) {
          const rng = Math.max(1e-9, b.h - b.l);
          const br = Math.abs(b.c - b.o) / rng;
          const vr = ind.volMa20[i] > 0 ? (b.v || 0) / ind.volMa20[i] : 1;
          if (pos.dir === 'LONG' && b.c < b.o && b.c < ind.ema24[i] && br >= 0.55 && vr >= 1.5) stlHit = true;
          if (pos.dir === 'SHORT' && b.c > b.o && b.c > ind.ema24[i] && br >= 0.55 && vr >= 1.5) stlHit = true;
        }
        if (stlHit) {
          exitPx = b.c; reason = 'STL_GUARD_EMA24';
        } else {
          const tightened = pos.maxFavR >= 2.5;
          const trailLine = tightened ? ind.ema24[i] : (cfg.trail === 'ema60' ? ind.ema60[i] : ind.ema52[i]);
          const trailName = tightened ? 'TRAIL_EMA24_LOCK' : (cfg.trail === 'ema60' ? 'TRAIL_EMA60' : 'TRAIL_EMA52');
          if (pos.dir === 'LONG') {
            if (b.c < trailLine && i - pos.entryIdx >= 3) { exitPx = b.c; reason = trailName; }
            else if (i - pos.entryIdx >= cfg.maxBars) { exitPx = b.c; reason = 'TIME'; }
          } else {
            if (b.c > trailLine && i - pos.entryIdx >= 3) { exitPx = b.c; reason = trailName; }
            else if (i - pos.entryIdx >= cfg.maxBars) { exitPx = b.c; reason = 'TIME'; }
          }
        }
      }
      if (exitPx !== null) {
        const gross = pos.dir === 'LONG' ? (exitPx - pos.entry) : (pos.entry - exitPx);
        const netR = (gross - (pos.entry + exitPx) * COST_PER_SIDE) / pos.initRisk;
        const stressNetR = (gross - (pos.entry + exitPx) * STRESS_COST_PER_SIDE) / pos.initRisk;
        trades.push({
          track: trackId, riskWeight: cfg.riskWeight, v6Mult: pos.v6Mult, dir: pos.dir,
          entryTime: pos.entryTime, exitTime: b.closeTime,
          entryTimeStr: toBjtStr(pos.entryTime), exitTimeStr: toBjtStr(b.closeTime),
          entryPrice: Number(pos.entry.toFixed(1)), stopPrice: Number(pos.stop.toFixed(1)), exitPrice: Number(exitPx.toFixed(1)),
          stopPct: Number(((pos.initRisk / pos.entry) * 100).toFixed(2)),
          netR: Number(netR.toFixed(3)), stressNetR: Number(stressNetR.toFixed(3)), exitReason: reason, reason: pos.reason
        });
        pos = null; cd = i + 2;
      }
      continue;
    }
    if (i < cd) continue;
    const utcDay = new Date(b.closeTime).getUTCDay();
    if (utcDay === 0 || utcDay === 6) continue;

    const swH = sw.swingH[i], swL = sw.swingL[i];
    if (!swH || !swL) continue;
    const { bull, bear, h4High, h4Low, h4EmaBull, h4EmaBear, d1Bull, d1Bear, h4MacdBull, h4MacdBear } = htfFn(i);
    const rng = Math.max(1e-9, b.h - b.l);
    const bodyRatio = Math.abs(b.c - b.o) / rng;
    let sweptLow = false, sweptHigh = false;
    for (let k = Math.max(80, i - 6); k <= i; k++) {
      const kSwL = sw.swingL[k - 1];
      if (kSwL && bars[k].l < kSwL.price && bars[k].c > kSwL.price) sweptLow = true;
      const kSwH = sw.swingH[k - 1];
      if (kSwH && bars[k].h > kSwH.price && bars[k].c < kSwH.price) sweptHigh = true;
    }
    const volRatioLocal = ind.atrPctBase[i] > 0 ? ind.atrPct[i] / ind.atrPctBase[i] : 1;
    const invVolMult = Number(Math.max(0.75, Math.min(1.25, 1 / Math.max(0.5, volRatioLocal))).toFixed(3));

    let sig = null;
    if (bull && h4EmaBull && b.c > swH.price && p.c <= swH.price && b.c > ind.ema52[i] && ind.dif[i] > ind.dea[i] && b.c > b.o && ind.macd[i] > ind.macd[i - 1]) {
      const zOk = !cfg.zeroAxis || ind.dif[i] > 0 || ind.ema24[i] > ind.ema52[i];
      const pdOk = !(h4High > h4Low && (b.c - h4Low) / (h4High - h4Low) > 0.78);
      const d1Ok = !cfg.d1Gate || d1Bull;
      const distAtr = (b.c - ind.ema52[i]) / Math.max(1e-9, ind.atr14[i]);
      if (zOk && pdOk && d1Ok && distAtr <= 3.5) {
        const stop = Math.min(...bars.slice(i - cfg.stopLookback, i + 1).map(x => x.l)) * (1 - cfg.stopBuf);
        const dif3 = ind.dif[i] > 0 && ind.dif[i - 1] > 0 && ind.dif[i - 2] > 0;
        const kMult = (dif3 && h4MacdBull) ? 1.3 : ((dif3 || h4MacdBull) ? 1.0 : 0.65);
        const paMult = bodyRatio >= 0.50 ? 1.10 : 0.90;
        const smcMult = sweptLow ? 1.20 : 0.95;
        const baseMult = Number((kMult * paMult * smcMult).toFixed(3));
        const v6Mult = Number((baseMult * invVolMult).toFixed(3));
        sig = { dir: 'LONG', stop, v6Mult, reason: `${trackId} v6.4精控趋势引擎(基础${baseMult}x × 逆波动${invVolMult}x = ${v6Mult}x)` };
      }
    } else if (bear && h4EmaBear && b.c < swL.price && p.c >= swL.price && b.c < ind.ema52[i] && ind.dif[i] < ind.dea[i] && b.c < b.o && ind.macd[i] < ind.macd[i - 1]) {
      const zOk = !cfg.zeroAxis || ind.dif[i] < 0 || ind.ema24[i] < ind.ema52[i];
      const pdOk = !(h4High > h4Low && (b.c - h4Low) / (h4High - h4Low) < 0.22);
      const d1Ok = !cfg.d1Gate || d1Bear;
      const distAtr = (ind.ema52[i] - b.c) / Math.max(1e-9, ind.atr14[i]);
      if (zOk && pdOk && d1Ok && distAtr <= 3.5) {
        const stop = Math.max(...bars.slice(i - cfg.stopLookback, i + 1).map(x => x.h)) * (1 + cfg.stopBuf);
        const dif3 = ind.dif[i] < 0 && ind.dif[i - 1] < 0 && ind.dif[i - 2] < 0;
        const kMult = (dif3 && h4MacdBear) ? 1.3 : ((dif3 || h4MacdBear) ? 1.0 : 0.65);
        const paMult = bodyRatio >= 0.50 ? 1.10 : 0.90;
        const smcMult = sweptHigh ? 1.20 : 0.95;
        const baseMult = Number((kMult * paMult * smcMult).toFixed(3));
        const v6Mult = Number((baseMult * invVolMult).toFixed(3));
        sig = { dir: 'SHORT', stop, v6Mult, reason: `${trackId} v6.4精控趋势引擎(基础${baseMult}x × 逆波动${invVolMult}x = ${v6Mult}x)` };
      }
    }
    if (sig) {
      const entry = b.c, initRisk = Math.abs(entry - sig.stop);
      if (initRisk > entry * cfg.minStop && initRisk < entry * cfg.maxStop) {
        pos = { dir: sig.dir, entry, stop: sig.stop, initRisk, entryIdx: i, entryTime: b.closeTime, reason: sig.reason, maxFavR: 0, v6Mult: sig.v6Mult };
      }
    }
  }
  const lastB = bars[bars.length - 1];
  const livePos = pos ? {
    track: trackId, riskWeight: cfg.riskWeight, v6Mult: pos.v6Mult, dir: pos.dir,
    entryTimeStr: toBjtStr(pos.entryTime), entryPrice: Number(pos.entry.toFixed(1)),
    stopPrice: Number(pos.stop.toFixed(1)), stopPct: Number(((pos.initRisk / pos.entry) * 100).toFixed(2)),
    currentPrice: lastB.c, unrealizedR: Number((((pos.dir === 'LONG' ? lastB.c - pos.entry : pos.entry - lastB.c) / pos.initRisk)).toFixed(2)),
    reason: pos.reason
  } : null;
  return { trades, livePos };
}

// Engine 2: 4H Chan Hub Oscillation Sweep Mean-Reversion Track (7x24)
function runChanHub4hTrack(bars, ind, cfg) {
  const trades = [];
  let pos = null, cd = -1;
  for (let i = 60; i < bars.length; i++) {
    const b = bars[i];
    if (pos) {
      let exitPx = null, reason = null;
      const stopHit = pos.dir === 'LONG' ? (b.l <= pos.stop) : (b.h >= pos.stop);
      if (stopHit) { exitPx = pos.stop; reason = 'STOP_LOSS'; }
      else if (pos.dir === 'LONG' && b.h >= pos.tpPx) { exitPx = pos.tpPx; reason = 'TP_2R_HUB'; }
      else if (pos.dir === 'SHORT' && b.l <= pos.tpPx) { exitPx = pos.tpPx; reason = 'TP_2R_HUB'; }
      else if (i - pos.entryIdx >= cfg.maxBars) { exitPx = b.c; reason = 'TIME'; }

      if (exitPx !== null) {
        const gross = pos.dir === 'LONG' ? (exitPx - pos.entry) : (pos.entry - exitPx);
        const netR = (gross - (pos.entry + exitPx) * COST_PER_SIDE) / pos.initRisk;
        const stressNetR = (gross - (pos.entry + exitPx) * STRESS_COST_PER_SIDE) / pos.initRisk;
        trades.push({
          track: '4h震荡轨', riskWeight: cfg.riskWeight, v6Mult: pos.v6Mult, dir: pos.dir,
          entryTime: pos.entryTime, exitTime: b.closeTime,
          entryTimeStr: toBjtStr(pos.entryTime), exitTimeStr: toBjtStr(b.closeTime),
          entryPrice: Number(pos.entry.toFixed(1)), stopPrice: Number(pos.stop.toFixed(1)), exitPrice: Number(exitPx.toFixed(1)),
          stopPct: Number(((pos.initRisk / pos.entry) * 100).toFixed(2)),
          netR: Number(netR.toFixed(3)), stressNetR: Number(stressNetR.toFixed(3)), exitReason: reason, reason: pos.reason
        });
        pos = null; cd = i + 1;
      }
      continue;
    }
    if (i < cd) continue;

    // 1. Chan Hub Non-Runaway Filter: |EMA24 - EMA52| <= 1.5 * ATR14
    const spreadAtr = Math.abs(ind.ema24[i] - ind.ema52[i]) / Math.max(1e-9, ind.atr14[i]);
    if (spreadAtr > cfg.maxSpreadAtr) continue;

    // 2. Causal 20-bar (3.3d) Box Sweep & Reclaim
    let hiN = -Infinity, loN = Infinity;
    for (let k = i - cfg.boxN; k < i; k++) {
      if (bars[k].h > hiN) hiN = bars[k].h;
      if (bars[k].l < loN) loN = bars[k].l;
    }
    const rng = Math.max(1e-9, b.h - b.l);
    const lowerWick = (Math.min(b.o, b.c) - b.l) / rng;
    const upperWick = (b.h - Math.max(b.o, b.c)) / rng;
    const volRatio = ind.atrPctBase[i] > 0 ? ind.atrPct[i] / ind.atrPctBase[i] : 1;
    const invVolMult = Number(Math.max(0.75, Math.min(1.25, 1 / Math.max(0.5, volRatio))).toFixed(3));

    let sig = null;
    if (b.l < loN && b.c > loN && b.c >= b.o && lowerWick >= cfg.minWick) {
      const stop = b.l - ind.atr14[i] * cfg.atrBuf;
      sig = { dir: 'LONG', stop, v6Mult: invVolMult, reason: `4h缠论中枢震荡轨(刺破20根箱底${loN.toFixed(1)}阳线收回+下影${Math.round(lowerWick * 100)}%+0.5ATR防二探止损+2R止盈, 逆波动${invVolMult}x)` };
    } else if (b.h > hiN && b.c < hiN && b.c <= b.o && upperWick >= cfg.minWick) {
      const stop = b.h + ind.atr14[i] * cfg.atrBuf;
      sig = { dir: 'SHORT', stop, v6Mult: invVolMult, reason: `4h缠论中枢震荡轨(刺破20根箱顶${hiN.toFixed(1)}阴线收回+上影${Math.round(upperWick * 100)}%+0.5ATR防二探止损+2R止盈, 逆波动${invVolMult}x)` };
    }
    if (sig) {
      const entry = b.c, initRisk = Math.abs(entry - sig.stop);
      if (initRisk > entry * cfg.minStop && initRisk < entry * cfg.maxStop) {
        const tpPx = sig.dir === 'LONG' ? entry + initRisk * cfg.tpR : entry - initRisk * cfg.tpR;
        pos = { dir: sig.dir, entry, stop: sig.stop, tpPx, initRisk, entryIdx: i, entryTime: b.closeTime, reason: sig.reason, v6Mult: sig.v6Mult };
      }
    }
  }
  const lastB = bars[bars.length - 1];
  const livePos = pos ? {
    track: '4h震荡轨', riskWeight: cfg.riskWeight, v6Mult: pos.v6Mult, dir: pos.dir,
    entryTimeStr: toBjtStr(pos.entryTime), entryPrice: Number(pos.entry.toFixed(1)),
    stopPrice: Number(pos.stop.toFixed(1)), tpPrice: Number(pos.tpPx.toFixed(1)),
    stopPct: Number(((pos.initRisk / pos.entry) * 100).toFixed(2)),
    currentPrice: lastB.c, unrealizedR: Number((((pos.dir === 'LONG' ? lastB.c - pos.entry : pos.entry - lastB.c) / pos.initRisk)).toFixed(2)),
    reason: pos.reason
  } : null;
  return { trades, livePos };
}

function summarize(trades) {
  const n = trades.length;
  if (!n) return { count: 0, wins: 0, losses: 0, winRate: 0, maxConsecLoss: 0, totalNetR: 0, weightedR: 0, stressWeightedR: 0, pf: 0 };
  let w = 0, sumR = 0, wSumR = 0, swSumR = 0, winR = 0, lossR = 0, maxL = 0, curL = 0;
  for (const t of trades) {
    const wt = t.riskWeight * (t.v6Mult || 1);
    sumR += t.netR; wSumR += t.netR * wt; swSumR += t.stressNetR * wt;
    if (t.netR > 0) { w++; winR += t.netR * wt; curL = 0; }
    else { lossR += Math.abs(t.netR * wt); curL++; if (curL > maxL) maxL = curL; }
  }
  return {
    count: n, wins: w, losses: n - w, winRate: Number(((w / n) * 100).toFixed(1)), maxConsecLoss: maxL,
    totalNetR: Number(sumR.toFixed(2)), weightedR: Number(wSumR.toFixed(2)), stressWeightedR: Number(swSumR.toFixed(2)),
    pf: lossR > 0 ? Number((winR / lossR).toFixed(2)) : 99
  };
}

function simPortfolio(trades, baseRiskPct, useStress = false) {
  const DAILY_CB_PCT = 0.04;
  const MAX_TOTAL_LEV = 2.0;
  const events = [];
  trades.forEach((t, id) => {
    events.push({ time: t.entryTime, type: 'OPEN', id, t });
    events.push({ time: t.exitTime, type: 'CLOSE', id, t });
  });
  events.sort((a, b) => a.time - b.time || (a.type === 'CLOSE' ? -1 : 1));
  let eq = INITIAL_EQUITY, pk = INITIAL_EQUITY, maxDD = 0, sumLev = 0, maxLev = 0;
  let cbUntil = 0, cbTriggers = 0, cbBlocked = 0, levCapped = 0;
  const recentCloses = [], openMap = new Map();
  const curve = [{ time: events[0]?.time || Date.now(), equity: INITIAL_EQUITY }];
  const enriched = [];
  for (const e of events) {
    if (e.type === 'OPEN') {
      if (e.time < cbUntil) { cbBlocked++; continue; }
      const t = e.t;
      let riskUsd = eq * (baseRiskPct * t.riskWeight * (t.v6Mult || 1));
      let notionalUsd = riskUsd / (t.stopPct / 100);
      let curNotional = 0;
      for (const v of openMap.values()) curNotional += v.notionalUsd;
      const capNotional = Math.max(0, eq * MAX_TOTAL_LEV - curNotional);
      if (notionalUsd > capNotional) {
        if (capNotional < eq * 0.1) { levCapped++; continue; }
        const scale = capNotional / notionalUsd;
        notionalUsd = capNotional;
        riskUsd *= scale;
        levCapped++;
      }
      const effLev = notionalUsd / eq, btcQty = notionalUsd / t.entryPrice;
      const totalLev = (curNotional + notionalUsd) / eq;
      if (totalLev > maxLev) maxLev = totalLev;
      sumLev += effLev;
      openMap.set(e.id, { riskUsd, notionalUsd, effLev, btcQty });
    } else {
      const t = e.t, sz = openMap.get(e.id); if (!sz) continue; openMap.delete(e.id);
      const eqBefore = eq;
      const pnlUsd = sz.riskUsd * (useStress ? t.stressNetR : t.netR);
      eq += pnlUsd;
      if (eq > pk) pk = eq;
      const dd = (pk - eq) / pk; if (dd > maxDD) maxDD = dd;
      curve.push({ time: t.exitTime, equity: Number(eq.toFixed(2)) });
      enriched.push({ ...t, riskUsd: Number(sz.riskUsd.toFixed(1)), notionalUsd: Number(sz.notionalUsd.toFixed(0)), btcQty: Number(sz.btcQty.toFixed(4)), effLev: Number(sz.effLev.toFixed(2)) });
      recentCloses.push({ time: e.time, pnlUsd });
      const cutoff = e.time - 24 * 3600000;
      while (recentCloses.length && recentCloses[0].time < cutoff) recentCloses.shift();
      const sum24h = recentCloses.reduce((a, x) => a + x.pnlUsd, 0);
      if (sum24h <= -eqBefore * DAILY_CB_PCT && e.time >= cbUntil) {
        cbUntil = e.time + 24 * 3600000;
        cbTriggers++;
      }
    }
  }
  return {
    baseRiskPct, finalEquity: Number(eq.toFixed(2)),
    returnPct: Number((((eq - INITIAL_EQUITY) / INITIAL_EQUITY) * 100).toFixed(2)),
    maxDrawdownPct: Number((maxDD * 100).toFixed(2)),
    avgLev: Number((sumLev / Math.max(1, enriched.length)).toFixed(2)),
    maxLev: Number(maxLev.toFixed(2)), cbTriggers, cbBlocked, levCapped, curve, enriched
  };
}

function main() {
  const raw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'klines_540d.json'), 'utf8'));
  const b30 = raw.klines['30m'].filter(b => b.closed), b1h = raw.klines['1h'].filter(b => b.closed), b2h = synthPeriod(b1h, 2, 2), b4h = raw.klines['4h'].filter(b => b.closed);
  const b1d = raw.klines['1d'] ? raw.klines['1d'].filter(b => b.closed) : synthPeriod(b4h, 24, 6);
  const i30 = calcIndicators(b30), i1h = calcIndicators(b1h), i2h = calcIndicators(b2h), i4h = calcIndicators(b4h), i1d = calcIndicators(b1d);
  const sw30 = buildCausalSwings(b30, 2), sw1h = buildCausalSwings(b1h, 2), sw2h = buildCausalSwings(b2h, 2);
  const m2h_4h = alignHTF(b2h, b4h), m1h_4h = alignHTF(b1h, b4h), m30_1h = alignHTF(b30, b1h), m30_4h = alignHTF(b30, b4h);
  const m2h_1d = alignHTF(b2h, b1d), m1h_1d = alignHTF(b1h, b1d), m30_1d = alignHTF(b30, b1d);

  const mkHtf = (m4, m1, md) => (i) => {
    const h4 = m4[i], d1 = md[i];
    if (h4 < 60) return { bull: false, bear: false, h4High: 0, h4Low: 0, h4EmaBull: false, h4EmaBear: false, d1Bull: false, d1Bear: false, h4MacdBull: false, h4MacdBear: false };
    let h4High = -1e9, h4Low = 1e9;
    for (let k = h4 - 20; k <= h4; k++) { if (b4h[k].h > h4High) h4High = b4h[k].h; if (b4h[k].l < h4Low) h4Low = b4h[k].l; }
    let bull = b4h[h4].c > i4h.ema52[h4], bear = b4h[h4].c < i4h.ema52[h4];
    if (m1) { const h1 = m1[i]; if (h1 < 60) return { bull: false, bear: false, h4High, h4Low, h4EmaBull: false, h4EmaBear: false, d1Bull: false, d1Bear: false, h4MacdBull: false, h4MacdBear: false }; bull = bull && b1h[h1].c > i1h.ema52[h1]; bear = bear && b1h[h1].c < i1h.ema52[h1]; }
    return {
      bull, bear, h4High, h4Low,
      h4EmaBull: i4h.ema24[h4] > i4h.ema52[h4], h4EmaBear: i4h.ema24[h4] < i4h.ema52[h4],
      d1Bull: d1 >= 55 ? b1d[d1].c > i1d.ema52[d1] : true, d1Bear: d1 >= 55 ? b1d[d1].c < i1d.ema52[d1] : true,
      h4MacdBull: i4h.dif[h4] > i4h.dea[h4], h4MacdBear: i4h.dif[h4] < i4h.dea[h4]
    };
  };

  const r2h = runTrendTrack('2h波段轨', b2h, i2h, sw2h, mkHtf(m2h_4h, null, m2h_1d), { maxBars: 120, minStop: 0.005, maxStop: 0.025, stopLookback: 6, stopBuf: 0.002, trail: 'ema52', zeroAxis: false, d1Gate: false, riskWeight: 1.0 });
  const r1h = runTrendTrack('1h主轨', b1h, i1h, sw1h, mkHtf(m1h_4h, null, m1h_1d), { maxBars: 168, minStop: 0.004, maxStop: 0.025, stopLookback: 8, stopBuf: 0.0015, trail: 'ema60', zeroAxis: true, d1Gate: false, riskWeight: 1.0 });
  const r30 = runTrendTrack('30m短轨', b30, i30, sw30, mkHtf(m30_4h, m30_1h, m30_1d), { maxBars: 200, minStop: 0.005, maxStop: 0.025, stopLookback: 8, stopBuf: 0.0015, trail: 'ema60', zeroAxis: true, d1Gate: true, riskWeight: 0.6 });
  const r4hHub = runChanHub4hTrack(b4h, i4h, { boxN: 20, maxSpreadAtr: 1.5, atrBuf: 0.5, tpR: 2.0, minWick: 0.25, maxBars: 42, minStop: 0.005, maxStop: 0.08, riskWeight: 0.8 });

  const allTrades = [...r2h.trades, ...r1h.trades, ...r30.trades, ...r4hHub.trades].sort((a, b) => a.exitTime - b.exitTime);
  const t0 = b1h[80].openTime, tEnd = b1h[b1h.length - 1].closeTime;
  const e1End = t0 + Math.floor((tEnd - t0) / 3), e2End = t0 + Math.floor((tEnd - t0) * 2 / 3);

  const p1 = simPortfolio(allTrades, 0.01), p15 = simPortfolio(allTrades, 0.015), p2 = simPortfolio(allTrades, 0.02), p15Stress = simPortfolio(allTrades, 0.015, true);
  const executedTrades = p15.enriched;
  const result = {
    version: 'v6.4 精控双引擎（趋势3轨止损≤2.5% + 4h缠论中枢震荡轨）',
    strategyName: 'v6.4 趋势3轨(工作日+止损≤2.5%) + 4h缠论中枢震荡扫损回归轨(7x24/0.5ATR防二探/2R止盈/权重0.8) + CTA逆波动率缩放 + 防黑天鹅双盾',
    generatedAt: toBjtStr(Date.now()),
    range: `${toBjtStr(t0)} .. ${toBjtStr(tEnd)}`,
    eraLabels: { era1: `${toBjtDay(t0)} ~ ${toBjtDay(e1End)}`, era2: `${toBjtDay(e1End)} ~ ${toBjtDay(e2End)}`, era3: `${toBjtDay(e2End)} ~ ${toBjtDay(tEnd)}` },
    overall: summarize(executedTrades),
    track2h: summarize(executedTrades.filter(t => t.track === '2h波段轨')),
    track1h: summarize(executedTrades.filter(t => t.track === '1h主轨')),
    track30m: summarize(executedTrades.filter(t => t.track === '30m短轨')),
    track4hHub: summarize(executedTrades.filter(t => t.track === '4h震荡轨')),
    eras: {
      era1: summarize(executedTrades.filter(t => t.entryTime < e1End)),
      era2: summarize(executedTrades.filter(t => t.entryTime >= e1End && t.entryTime < e2End)),
      era3: summarize(executedTrades.filter(t => t.entryTime >= e2End))
    },
    curves: {
      c10: { finalEquity: p1.finalEquity, returnPct: p1.returnPct, maxDrawdownPct: p1.maxDrawdownPct, avgLev: p1.avgLev, maxLev: p1.maxLev, curve: p1.curve },
      c15: { finalEquity: p15.finalEquity, returnPct: p15.returnPct, maxDrawdownPct: p15.maxDrawdownPct, avgLev: p15.avgLev, maxLev: p15.maxLev, curve: p15.curve },
      c20: { finalEquity: p2.finalEquity, returnPct: p2.returnPct, maxDrawdownPct: p2.maxDrawdownPct, avgLev: p2.avgLev, maxLev: p2.maxLev, curve: p2.curve },
      c15Stress: { finalEquity: p15Stress.finalEquity, returnPct: p15Stress.returnPct, maxDrawdownPct: p15Stress.maxDrawdownPct, curve: p15Stress.curve }
    },
    livePositions: [r2h.livePos, r1h.livePos, r30.livePos, r4hHub.livePos].filter(Boolean),
    latestPrice: b30[b30.length - 1].c, scanTimeBjt: toBjtStr(b30[b30.length - 1].closeTime),
    recentTrades: p15.enriched.slice(-40).reverse()
  };

  fs.writeFileSync(path.join(DATA_DIR, 'backtest_v64_result.json'), JSON.stringify(result, null, 2));
  console.log(`BTC v6.4 Full Result Saved: n=${result.overall.count}, WR=${result.overall.winRate}%, PF=${result.overall.pf}, MaxL=${result.overall.maxConsecLoss}, wNet=+${result.overall.weightedR}R | 1.5%: ${p15.finalEquity}U (+${p15.returnPct}%, DD ${p15.maxDrawdownPct}%) | Stress: ${p15Stress.finalEquity}U`);
  console.log(`Eras: E1=${result.eras.era1.weightedR}R (PF ${result.eras.era1.pf}), E2=${result.eras.era2.weightedR}R (PF ${result.eras.era2.pf}), E3=${result.eras.era3.weightedR}R (PF ${result.eras.era3.pf})`);
  console.log(`Tracks: 2h=${result.track2h.weightedR}R (${result.track2h.count}), 1h=${result.track1h.weightedR}R (${result.track1h.count}), 30m=${result.track30m.weightedR}R (${result.track30m.count}), 4hHub=${result.track4hHub.weightedR}R (${result.track4hHub.count})`);
}
main();
