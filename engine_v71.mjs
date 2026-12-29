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

// Engine 1: v7.1 Trend Tracks (Mon-Thu, <=2.5% stop, Volume Breakout Weighting, +0.5x Pyramid @ >=2.0R)
function runTrendTrack(trackId, bars, ind, sw, htfFn, cfg) {
  const trades = [];
  let pos = null, cd = -1;
  for (let i = 80; i < bars.length; i++) {
    const b = bars[i], p = bars[i - 1];
    if (pos) {
      const fav = pos.dir === 'LONG' ? (b.h - pos.entry) / pos.initRisk : (pos.entry - b.l) / pos.initRisk;
      if (fav > pos.maxFavR) pos.maxFavR = fav;

      if (pos.pyramided && !pos.pyrClosed) {
        const pStopHit = pos.dir === 'LONG' ? (b.l <= pos.pyrStop) : (b.h >= pos.pyrStop);
        if (pStopHit) {
          const pGross = pos.dir === 'LONG' ? (pos.pyrStop - pos.pyrEntry) : (pos.pyrEntry - pos.pyrStop);
          trades.push({
            track: trackId + '(滚仓)', riskWeight: cfg.riskWeight * pos.pyrAdd, v6Mult: pos.v6Mult, dir: pos.dir,
            entryTime: pos.pyrTime, exitTime: b.closeTime,
            entryTimeStr: toBjtStr(pos.pyrTime), exitTimeStr: toBjtStr(b.closeTime),
            entryPrice: Number(pos.pyrEntry.toFixed(1)), stopPrice: Number(pos.pyrStop.toFixed(1)), exitPrice: Number(pos.pyrStop.toFixed(1)),
            initRisk: pos.initRisk, stopPct: Number(((pos.initRisk / pos.pyrEntry) * 100).toFixed(2)),
            netR: Number(((pGross - (pos.pyrEntry + pos.pyrStop) * COST_PER_SIDE) / pos.initRisk).toFixed(3)),
            stressNetR: Number(((pGross - (pos.pyrEntry + pos.pyrStop) * STRESS_COST_PER_SIDE) / pos.initRisk).toFixed(3)),
            exitReason: 'PYR_STOP_AT_ENTRY', reason: `${trackId} 肥宅/比特皇浮盈≥2.0R金字塔滚仓(+0.5x)`
          });
          pos.pyrClosed = true;
        }
      }

      if (!pos.pyramided && i - pos.entryIdx >= 2) {
        const curCloseR = pos.dir === 'LONG' ? (b.c - pos.entry) / pos.initRisk : (pos.entry - b.c) / pos.initRisk;
        const contBar = pos.dir === 'LONG' ? (b.c > b.o && b.c > ind.ema24[i]) : (b.c < b.o && b.c < ind.ema24[i]);
        if (curCloseR >= 2.0 && contBar) {
          pos.pyramided = true; pos.pyrClosed = false;
          pos.pyrEntry = b.c; pos.pyrTime = b.closeTime; pos.pyrAdd = 0.5;
          pos.pyrStop = pos.entry;
        }
      }

      let exitPx = null, reason = null;
      if (pos.dir === 'LONG' ? (b.l <= pos.stop) : (b.h >= pos.stop)) { exitPx = pos.stop; reason = 'STOP_LOSS'; }
      else {
        let stlHit = false;
        if (pos.maxFavR >= 1.2 && i - pos.entryIdx >= 3) {
          const br = Math.abs(b.c - b.o) / Math.max(1e-9, b.h - b.l), vr = ind.volMa20[i] > 0 ? (b.v || 0) / ind.volMa20[i] : 1;
          if (pos.dir === 'LONG' && b.c < b.o && b.c < ind.ema24[i] && br >= 0.55 && vr >= 1.5) stlHit = true;
          if (pos.dir === 'SHORT' && b.c > b.o && b.c > ind.ema24[i] && br >= 0.55 && vr >= 1.5) stlHit = true;
        }
        if (stlHit) { exitPx = b.c; reason = 'STL_GUARD_EMA24'; }
        else {
          const tightened = pos.maxFavR >= 2.5;
          const tl = tightened ? ind.ema24[i] : (cfg.trail === 'ema60' ? ind.ema60[i] : ind.ema52[i]);
          const tn = tightened ? 'TRAIL_EMA24_LOCK' : (cfg.trail === 'ema60' ? 'TRAIL_EMA60' : 'TRAIL_EMA52');
          if (pos.dir === 'LONG') {
            if (b.c < tl && i - pos.entryIdx >= 3) { exitPx = b.c; reason = tn; }
            else if (i - pos.entryIdx >= cfg.maxBars) { exitPx = b.c; reason = 'TIME'; }
          } else {
            if (b.c > tl && i - pos.entryIdx >= 3) { exitPx = b.c; reason = tn; }
            else if (i - pos.entryIdx >= cfg.maxBars) { exitPx = b.c; reason = 'TIME'; }
          }
        }
      }
      if (exitPx !== null) {
        const gross = pos.dir === 'LONG' ? (exitPx - pos.entry) : (pos.entry - exitPx);
        trades.push({
          track: trackId, riskWeight: cfg.riskWeight, v6Mult: pos.v6Mult, dir: pos.dir,
          entryTime: pos.entryTime, exitTime: b.closeTime,
          entryTimeStr: toBjtStr(pos.entryTime), exitTimeStr: toBjtStr(b.closeTime),
          entryPrice: Number(pos.entry.toFixed(1)), stopPrice: Number(pos.stop.toFixed(1)), exitPrice: Number(exitPx.toFixed(1)),
          initRisk: pos.initRisk, stopPct: Number(((pos.initRisk / pos.entry) * 100).toFixed(2)),
          netR: Number(((gross - (pos.entry + exitPx) * COST_PER_SIDE) / pos.initRisk).toFixed(3)),
          stressNetR: Number(((gross - (pos.entry + exitPx) * STRESS_COST_PER_SIDE) / pos.initRisk).toFixed(3)),
          exitReason: reason, reason: pos.reason
        });
        if (pos.pyramided && !pos.pyrClosed) {
          const pGross = pos.dir === 'LONG' ? (exitPx - pos.pyrEntry) : (pos.pyrEntry - exitPx);
          trades.push({
            track: trackId + '(滚仓)', riskWeight: cfg.riskWeight * pos.pyrAdd, v6Mult: pos.v6Mult, dir: pos.dir,
            entryTime: pos.pyrTime, exitTime: b.closeTime,
            entryTimeStr: toBjtStr(pos.pyrTime), exitTimeStr: toBjtStr(b.closeTime),
            entryPrice: Number(pos.pyrEntry.toFixed(1)), stopPrice: Number(pos.pyrStop.toFixed(1)), exitPrice: Number(exitPx.toFixed(1)),
            initRisk: pos.initRisk, stopPct: Number(((pos.initRisk / pos.pyrEntry) * 100).toFixed(2)),
            netR: Number(((pGross - (pos.pyrEntry + exitPx) * COST_PER_SIDE) / pos.initRisk).toFixed(3)),
            stressNetR: Number(((pGross - (pos.pyrEntry + exitPx) * STRESS_COST_PER_SIDE) / pos.initRisk).toFixed(3)),
            exitReason: 'PYR_' + reason, reason: `${trackId} 肥宅/比特皇浮盈≥2.0R金字塔滚仓(+0.5x)`
          });
        }
        pos = null; cd = i + 2;
      }
      continue;
    }
    if (i < cd) continue;
    const utcDay = new Date(b.closeTime).getUTCDay();
    if (utcDay === 0 || utcDay === 6 || utcDay === 5) continue;
    const swH = sw.swingH[i], swL = sw.swingL[i];
    if (!swH || !swL) continue;
    const { bull, bear, h4High, h4Low, h4EmaBull, h4EmaBear, d1Bull, d1Bear, h4MacdBull, h4MacdBear } = htfFn(i);
    const bodyRatio = Math.abs(b.c - b.o) / Math.max(1e-9, b.h - b.l);
    let sweptLow = false, sweptHigh = false;
    for (let k = Math.max(80, i - 6); k <= i; k++) {
      if (sw.swingL[k - 1] && bars[k].l < sw.swingL[k - 1].price && bars[k].c > sw.swingL[k - 1].price) sweptLow = true;
      if (sw.swingH[k - 1] && bars[k].h > sw.swingH[k - 1].price && bars[k].c < sw.swingH[k - 1].price) sweptHigh = true;
    }
    const invVol = Math.max(0.75, Math.min(1.25, 1 / Math.max(0.5, ind.atrPctBase[i] > 0 ? ind.atrPct[i] / ind.atrPctBase[i] : 1)));
    const vr = ind.volMa20[i] > 0 ? (b.v || 0) / ind.volMa20[i] : 1;
    const volMult = vr >= 1.5 ? 1.20 : (vr < 0.8 ? 0.80 : 1.0);

    let sig = null;
    if (bull && h4EmaBull && b.c > swH.price && p.c <= swH.price && b.c > ind.ema52[i] && ind.dif[i] > ind.dea[i] && b.c > b.o && ind.macd[i] > ind.macd[i - 1]) {
      if ((!cfg.zeroAxis || ind.dif[i] > 0 || ind.ema24[i] > ind.ema52[i]) && !(h4High > h4Low && (b.c - h4Low) / (h4High - h4Low) > 0.78) && (!cfg.d1Gate || d1Bull) && (b.c - ind.ema52[i]) / Math.max(1e-9, ind.atr14[i]) <= 3.5) {
        const stop = Math.min(...bars.slice(i - cfg.stopLookback, i + 1).map(x => x.l)) * (1 - cfg.stopBuf);
        const dif3 = ind.dif[i] > 0 && ind.dif[i - 1] > 0 && ind.dif[i - 2] > 0;
        const v6Mult = Number((((dif3 && h4MacdBull) ? 1.3 : ((dif3 || h4MacdBull) ? 1.0 : 0.65)) * (bodyRatio >= 0.5 ? 1.1 : 0.9) * (sweptLow ? 1.2 : 0.95) * invVol * volMult).toFixed(3));
        sig = { dir: 'LONG', stop, v6Mult, reason: `${trackId} v7.1大佬融合趋势引擎(量能${volMult}x · 综合${v6Mult}x · Mon-Thu)` };
      }
    } else if (bear && h4EmaBear && b.c < swL.price && p.c >= swL.price && b.c < ind.ema52[i] && ind.dif[i] < ind.dea[i] && b.c < b.o && ind.macd[i] < ind.macd[i - 1]) {
      if ((!cfg.zeroAxis || ind.dif[i] < 0 || ind.ema24[i] < ind.ema52[i]) && !(h4High > h4Low && (b.c - h4Low) / (h4High - h4Low) < 0.22) && (!cfg.d1Gate || d1Bear) && (ind.ema52[i] - b.c) / Math.max(1e-9, ind.atr14[i]) <= 3.5) {
        const stop = Math.max(...bars.slice(i - cfg.stopLookback, i + 1).map(x => x.h)) * (1 + cfg.stopBuf);
        const dif3 = ind.dif[i] < 0 && ind.dif[i - 1] < 0 && ind.dif[i - 2] < 0;
        const v6Mult = Number((((dif3 && h4MacdBear) ? 1.3 : ((dif3 || h4MacdBear) ? 1.0 : 0.65)) * (bodyRatio >= 0.5 ? 1.1 : 0.9) * (sweptHigh ? 1.2 : 0.95) * invVol * volMult).toFixed(3));
        sig = { dir: 'SHORT', stop, v6Mult, reason: `${trackId} v7.1大佬融合趋势引擎(量能${volMult}x · 综合${v6Mult}x · Mon-Thu)` };
      }
    }
    if (sig) {
      const initRisk = Math.abs(b.c - sig.stop);
      if (initRisk > b.c * cfg.minStop && initRisk < b.c * 0.025) {
        pos = { dir: sig.dir, entry: b.c, stop: sig.stop, initRisk, entryIdx: i, entryTime: b.closeTime, maxFavR: 0, v6Mult: sig.v6Mult, reason: sig.reason, pyramided: false };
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

// Engine 2: 4h Chan Hub Oscillation Track (7x24 + SFP Volume Weighting)
function runChanHub4hTrack(bars, ind) {
  const trades = []; let pos = null, cd = -1;
  for (let i = 60; i < bars.length; i++) {
    const b = bars[i];
    if (pos) {
      let exitPx = null, reason = null;
      if (pos.dir === 'LONG' ? (b.l <= pos.stop) : (b.h >= pos.stop)) { exitPx = pos.stop; reason = 'STOP_LOSS'; }
      else if (pos.dir === 'LONG' && b.h >= pos.tpPx) { exitPx = pos.tpPx; reason = 'TP_2R_HUB'; }
      else if (pos.dir === 'SHORT' && b.l <= pos.tpPx) { exitPx = pos.tpPx; reason = 'TP_2R_HUB'; }
      else if (i - pos.entryIdx >= 42) { exitPx = b.c; reason = 'TIME'; }
      if (exitPx !== null) {
        const gross = pos.dir === 'LONG' ? (exitPx - pos.entry) : (pos.entry - exitPx);
        trades.push({
          track: '4h震荡轨', riskWeight: 0.8, v6Mult: pos.v6Mult, dir: pos.dir,
          entryTime: pos.entryTime, exitTime: b.closeTime,
          entryTimeStr: toBjtStr(pos.entryTime), exitTimeStr: toBjtStr(b.closeTime),
          entryPrice: Number(pos.entry.toFixed(1)), stopPrice: Number(pos.stop.toFixed(1)), exitPrice: Number(exitPx.toFixed(1)),
          initRisk: pos.initRisk, stopPct: Number(((pos.initRisk / pos.entry) * 100).toFixed(2)),
          netR: Number(((gross - (pos.entry + exitPx) * COST_PER_SIDE) / pos.initRisk).toFixed(3)),
          stressNetR: Number(((gross - (pos.entry + exitPx) * STRESS_COST_PER_SIDE) / pos.initRisk).toFixed(3)),
          exitReason: reason, reason: pos.reason
        });
        pos = null; cd = i + 1;
      }
      continue;
    }
    if (i < cd) continue;
    if (Math.abs(ind.ema24[i] - ind.ema52[i]) / Math.max(1e-9, ind.atr14[i]) > 1.5) continue;
    let hiN = -Infinity, loN = Infinity;
    for (let k = i - 20; k < i; k++) { if (bars[k].h > hiN) hiN = bars[k].h; if (bars[k].l < loN) loN = bars[k].l; }
    const rng = Math.max(1e-9, b.h - b.l);
    const invVol = Math.max(0.75, Math.min(1.25, 1 / Math.max(0.5, ind.atrPctBase[i] > 0 ? ind.atrPct[i] / ind.atrPctBase[i] : 1)));
    const vr = ind.volMa20[i] > 0 ? (b.v || 0) / ind.volMa20[i] : 1;
    const sfpVol = vr >= 1.3 ? 1.25 : (vr < 0.8 ? 0.80 : 1.0);
    let sig = null;
    if (b.l < loN && b.c > loN && b.c >= b.o && (Math.min(b.o, b.c) - b.l) / rng >= 0.25) {
      sig = { dir: 'LONG', stop: b.l - ind.atr14[i] * 0.5, v6Mult: Number((invVol * sfpVol).toFixed(3)), reason: `4h震荡轨 SFP放量猎杀(${sfpVol}x · 逆波动${invVol.toFixed(2)}x)` };
    } else if (b.h > hiN && b.c < hiN && b.c <= b.o && (b.h - Math.max(b.o, b.c)) / rng >= 0.25) {
      sig = { dir: 'SHORT', stop: b.h + ind.atr14[i] * 0.5, v6Mult: Number((invVol * sfpVol).toFixed(3)), reason: `4h震荡轨 SFP放量猎杀(${sfpVol}x · 逆波动${invVol.toFixed(2)}x)` };
    }
    if (sig) {
      const initRisk = Math.abs(b.c - sig.stop);
      if (initRisk > b.c * 0.005 && initRisk < b.c * 0.08) {
        const tpPx = sig.dir === 'LONG' ? b.c + initRisk * 2.0 : b.c - initRisk * 2.0;
        pos = { dir: sig.dir, entry: b.c, stop: sig.stop, tpPx, initRisk, entryIdx: i, entryTime: b.closeTime, v6Mult: sig.v6Mult, reason: sig.reason };
      }
    }
  }
  const lastB = bars[bars.length - 1];
  const livePos = pos ? {
    track: '4h震荡轨', riskWeight: 0.8, v6Mult: pos.v6Mult, dir: pos.dir,
    entryTimeStr: toBjtStr(pos.entryTime), entryPrice: Number(pos.entry.toFixed(1)),
    stopPrice: Number(pos.stop.toFixed(1)), tpPrice: Number(pos.tpPx.toFixed(1)),
    stopPct: Number(((pos.initRisk / pos.entry) * 100).toFixed(2)),
    currentPrice: lastB.c, unrealizedR: Number((((pos.dir === 'LONG' ? lastB.c - pos.entry : pos.entry - lastB.c) / pos.initRisk)).toFixed(2)),
    reason: pos.reason
  } : null;
  return { trades, livePos };
}

// Engine 3: 4h Macro CTA Donchian 80/40->20 (7x24 + Volume Weighting + >=1.5R Pyramid)
function runDonchian4hTrack(bars, ind) {
  const trades = []; let pos = null;
  for (let i = 100; i < bars.length; i++) {
    const b = bars[i];
    if (pos) {
      const fav = pos.dir === 'LONG' ? (b.h - pos.entry) / pos.initRisk : (pos.entry - b.l) / pos.initRisk;
      if (fav > pos.maxFavR) pos.maxFavR = fav;
      if (pos.pyramided && !pos.pyrClosed) {
        const pStopHit = pos.dir === 'LONG' ? (b.l <= pos.pyrStop) : (b.h >= pos.pyrStop);
        if (pStopHit) {
          const pGross = pos.dir === 'LONG' ? (pos.pyrStop - pos.pyrEntry) : (pos.pyrEntry - pos.pyrStop);
          trades.push({
            track: '4h宏观CTA(滚仓)', riskWeight: 0.8 * pos.pyrAdd, v6Mult: pos.v6Mult, dir: pos.dir,
            entryTime: pos.pyrTime, exitTime: b.closeTime,
            entryTimeStr: toBjtStr(pos.pyrTime), exitTimeStr: toBjtStr(b.closeTime),
            entryPrice: Number(pos.pyrEntry.toFixed(1)), stopPrice: Number(pos.pyrStop.toFixed(1)), exitPrice: Number(pos.pyrStop.toFixed(1)),
            initRisk: pos.initRisk, stopPct: Number(((pos.initRisk / pos.pyrEntry) * 100).toFixed(2)),
            netR: Number(((pGross - (pos.pyrEntry + pos.pyrStop) * COST_PER_SIDE) / pos.initRisk).toFixed(3)),
            stressNetR: Number(((pGross - (pos.pyrEntry + pos.pyrStop) * STRESS_COST_PER_SIDE) / pos.initRisk).toFixed(3)),
            exitReason: 'PYR_STOP_AT_ENTRY', reason: '4h宏观CTA 浮盈≥1.5R金字塔滚仓(+0.5x)'
          });
          pos.pyrClosed = true;
        }
      }
      if (!pos.pyramided && i - pos.entryIdx >= 3) {
        const curCloseR = pos.dir === 'LONG' ? (b.c - pos.entry) / pos.initRisk : (pos.entry - b.c) / pos.initRisk;
        if (curCloseR >= 1.5) {
          pos.pyramided = true; pos.pyrClosed = false; pos.pyrEntry = b.c; pos.pyrTime = b.closeTime; pos.pyrAdd = 0.5;
          pos.pyrStop = pos.entry;
        }
      }
      const useExitN = pos.maxFavR >= 2.0 ? 20 : 40;
      let exHi = -Infinity, exLo = Infinity;
      for (let k = i - useExitN; k < i; k++) { if (bars[k].h > exHi) exHi = bars[k].h; if (bars[k].l < exLo) exLo = bars[k].l; }
      let exitPx = null, reason = null;
      if (pos.dir === 'LONG' ? (b.l <= pos.stop) : (b.h >= pos.stop)) { exitPx = pos.stop; reason = 'STOP_LOSS'; }
      else if (pos.dir === 'LONG' && b.c < exLo) { exitPx = b.c; reason = `DONCHIAN_${useExitN}_EXIT`; }
      else if (pos.dir === 'SHORT' && b.c > exHi) { exitPx = b.c; reason = `DONCHIAN_${useExitN}_EXIT`; }
      if (exitPx !== null) {
        const gross = pos.dir === 'LONG' ? (exitPx - pos.entry) : (pos.entry - exitPx);
        trades.push({
          track: '4h宏观CTA', riskWeight: 0.8, v6Mult: pos.v6Mult, dir: pos.dir,
          entryTime: pos.entryTime, exitTime: b.closeTime,
          entryTimeStr: toBjtStr(pos.entryTime), exitTimeStr: toBjtStr(b.closeTime),
          entryPrice: Number(pos.entry.toFixed(1)), stopPrice: Number(pos.stop.toFixed(1)), exitPrice: Number(exitPx.toFixed(1)),
          initRisk: pos.initRisk, stopPct: Number(((pos.initRisk / pos.entry) * 100).toFixed(2)),
          netR: Number(((gross - (pos.entry + exitPx) * COST_PER_SIDE) / pos.initRisk).toFixed(3)),
          stressNetR: Number(((gross - (pos.entry + exitPx) * STRESS_COST_PER_SIDE) / pos.initRisk).toFixed(3)),
          exitReason: reason, reason: pos.reason
        });
        if (pos.pyramided && !pos.pyrClosed) {
          const pGross = pos.dir === 'LONG' ? (exitPx - pos.pyrEntry) : (pos.pyrEntry - exitPx);
          trades.push({
            track: '4h宏观CTA(滚仓)', riskWeight: 0.8 * pos.pyrAdd, v6Mult: pos.v6Mult, dir: pos.dir,
            entryTime: pos.pyrTime, exitTime: b.closeTime,
            entryTimeStr: toBjtStr(pos.pyrTime), exitTimeStr: toBjtStr(b.closeTime),
            entryPrice: Number(pos.pyrEntry.toFixed(1)), stopPrice: Number(pos.pyrStop.toFixed(1)), exitPrice: Number(exitPx.toFixed(1)),
            initRisk: pos.initRisk, stopPct: Number(((pos.initRisk / pos.pyrEntry) * 100).toFixed(2)),
            netR: Number(((pGross - (pos.pyrEntry + exitPx) * COST_PER_SIDE) / pos.initRisk).toFixed(3)),
            stressNetR: Number(((pGross - (pos.pyrEntry + exitPx) * STRESS_COST_PER_SIDE) / pos.initRisk).toFixed(3)),
            exitReason: 'PYR_' + reason, reason: '4h宏观CTA 浮盈≥1.5R金字塔滚仓(+0.5x)'
          });
        }
        pos = null;
      }
      continue;
    }
    let enHi = -Infinity, enLo = Infinity;
    for (let k = i - 80; k < i; k++) { if (bars[k].h > enHi) enHi = bars[k].h; if (bars[k].l < enLo) enLo = bars[k].l; }
    const invVol = Math.max(0.75, Math.min(1.25, 1 / Math.max(0.5, ind.atrPctBase[i] > 0 ? ind.atrPct[i] / ind.atrPctBase[i] : 1)));
    const vr = ind.volMa20[i] > 0 ? (b.v || 0) / ind.volMa20[i] : 1;
    const volMult = vr >= 1.5 ? 1.20 : (vr < 0.8 ? 0.80 : 1.0);
    const initRisk = ind.atr14[i] * 3.0;
    if (b.c > enHi && initRisk > b.c * 0.01 && initRisk < b.c * 0.12) {
      pos = { dir: 'LONG', entry: b.c, stop: b.c - initRisk, initRisk, entryIdx: i, entryTime: b.closeTime, maxFavR: 0, v6Mult: Number((invVol * volMult).toFixed(3)), reason: `4h宏观CTA Donchian80突破(量能${volMult}x · 逆波动${invVol.toFixed(2)}x)`, pyramided: false };
    } else if (b.c < enLo && initRisk > b.c * 0.01 && initRisk < b.c * 0.12) {
      pos = { dir: 'SHORT', entry: b.c, stop: b.c + initRisk, initRisk, entryIdx: i, entryTime: b.closeTime, maxFavR: 0, v6Mult: Number((invVol * volMult).toFixed(3)), reason: `4h宏观CTA Donchian80破位(量能${volMult}x · 逆波动${invVol.toFixed(2)}x)`, pyramided: false };
    }
  }
  const lastB = bars[bars.length - 1];
  const livePos = pos ? {
    track: '4h宏观CTA', riskWeight: 0.8, v6Mult: pos.v6Mult, dir: pos.dir,
    entryTimeStr: toBjtStr(pos.entryTime), entryPrice: Number(pos.entry.toFixed(1)),
    stopPrice: Number(pos.stop.toFixed(1)), stopPct: Number(((pos.initRisk / pos.entry) * 100).toFixed(2)),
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

function simPortfolioV71(b30, trades, baseRiskPct, useStress = false) {
  const maxGrossLev = 4.5, maxNetLev = 3.5, cbPct = 0.06, ddStart = 0.12, ddSlope = 2.0, ddFloor = 0.45;
  const opensByTime = new Map(), closesByTime = new Map();
  trades.forEach((t, id) => {
    if (!opensByTime.has(t.entryTime)) opensByTime.set(t.entryTime, []);
    opensByTime.get(t.entryTime).push({ id, t });
    if (!closesByTime.has(t.exitTime)) closesByTime.set(t.exitTime, []);
    closesByTime.get(t.exitTime).push({ id, t });
  });
  let eq = INITIAL_EQUITY, pkClose = INITIAL_EQUITY, pkMtm = INITIAL_EQUITY, pkWick = INITIAL_EQUITY;
  let maxDDClose = 0, maxDDMtm = 0, maxDDWick = 0, sumLev = 0, maxGross = 0, maxNet = 0, cbUntil = 0;
  const recentCloses = [], openMap = new Map();
  const curve = [{ time: b30[0]?.closeTime || Date.now(), equity: INITIAL_EQUITY }];
  const enriched = [];

  for (let i = 0; i < b30.length; i++) {
    const bar = b30[i], t = bar.closeTime;
    if (openMap.size > 0) {
      let unrlWorst = 0;
      for (const v of openMap.values()) {
        const wPx = v.dir === 'LONG' ? Math.max(v.stop, bar.l) : Math.min(v.stop, bar.h);
        unrlWorst += v.dir === 'LONG' ? (wPx - v.entry) * v.qty : (v.entry - wPx) * v.qty;
      }
      const wickEq = eq + unrlWorst;
      if (wickEq > pkWick) pkWick = wickEq;
      const ddW = (pkWick - wickEq) / pkWick;
      if (ddW > maxDDWick) maxDDWick = ddW;
    }
    const cl = closesByTime.get(t);
    if (cl) {
      for (const { id, t: tr } of cl) {
        const sz = openMap.get(id); if (!sz) continue; openMap.delete(id);
        const eqBefore = eq, pnlUsd = sz.riskUsd * (useStress ? tr.stressNetR : tr.netR);
        eq += pnlUsd;
        if (eq > pkClose) pkClose = eq;
        const ddC = (pkClose - eq) / pkClose; if (ddC > maxDDClose) maxDDClose = ddC;
        curve.push({ time: tr.exitTime, equity: Number(eq.toFixed(2)) });
        enriched.push({ ...tr, riskUsd: Number(sz.riskUsd.toFixed(1)), notionalUsd: Number(sz.notionalUsd.toFixed(0)), btcQty: Number(sz.qty.toFixed(4)), effLev: Number(sz.effLev.toFixed(2)) });
        recentCloses.push({ time: t, pnlUsd });
        const cutoff = t - 24 * 3600000;
        while (recentCloses.length && recentCloses[0].time < cutoff) recentCloses.shift();
        const sum24h = recentCloses.reduce((a, x) => a + x.pnlUsd, 0);
        if (sum24h <= -eqBefore * cbPct && t >= cbUntil) cbUntil = t + 24 * 3600000;
      }
    }
    const op = opensByTime.get(t);
    if (op) {
      for (const { id, t: tr } of op) {
        if (t < cbUntil) continue;
        let curUnrl = 0, curGross = 0, curNetSigned = 0;
        for (const v of openMap.values()) {
          curUnrl += v.dir === 'LONG' ? (bar.c - v.entry) * v.qty : (v.entry - bar.c) * v.qty;
          curGross += v.notionalUsd;
          curNetSigned += v.dir === 'LONG' ? v.notionalUsd : -v.notionalUsd;
        }
        const curMtm = eq + curUnrl;
        const curDD = Math.max(0, (Math.max(pkMtm, curMtm) - curMtm) / Math.max(pkMtm, curMtm));
        const th = curDD <= ddStart ? 1.0 : Math.max(ddFloor, 1.0 - ddSlope * (curDD - ddStart));
        let riskUsd = eq * (baseRiskPct * th * tr.riskWeight * (tr.v6Mult || 1));
        let notionalUsd = riskUsd / (tr.stopPct / 100);
        const capGross = Math.max(0, eq * maxGrossLev - curGross);
        const dirSign = tr.dir === 'LONG' ? 1 : -1;
        const capNet = dirSign === 1 ? Math.max(0, eq * maxNetLev - curNetSigned) : Math.max(0, eq * maxNetLev + curNetSigned);
        const capNotional = Math.min(capGross, capNet);
        if (notionalUsd > capNotional) {
          if (capNotional < eq * 0.1) continue;
          const scale = capNotional / notionalUsd;
          notionalUsd = capNotional; riskUsd *= scale;
        }
        const effLev = notionalUsd / eq;
        const newGross = (curGross + notionalUsd) / eq, newNet = Math.abs(curNetSigned + dirSign * notionalUsd) / eq;
        if (newGross > maxGross) maxGross = newGross;
        if (newNet > maxNet) maxNet = newNet;
        sumLev += effLev;
        openMap.set(id, { track: tr.track, riskUsd, notionalUsd, effLev, qty: notionalUsd / tr.entryPrice, entry: tr.entryPrice, stop: tr.stopPrice, dir: tr.dir });
      }
    }
    let unrl = 0;
    for (const v of openMap.values()) unrl += v.dir === 'LONG' ? (bar.c - v.entry) * v.qty : (v.entry - bar.c) * v.qty;
    const mtmEq = eq + unrl;
    if (mtmEq > pkMtm) pkMtm = mtmEq;
    if (mtmEq > pkWick) pkWick = mtmEq;
    const ddMtm = (pkMtm - mtmEq) / pkMtm;
    if (ddMtm > maxDDMtm) maxDDMtm = ddMtm;
  }
  return {
    baseRiskPct, finalEquity: Number(eq.toFixed(2)),
    returnPct: Number((((eq - INITIAL_EQUITY) / INITIAL_EQUITY) * 100).toFixed(2)),
    maxDrawdownPct: Number((maxDDClose * 100).toFixed(2)),
    maxDrawdownMtmPct: Number((maxDDMtm * 100).toFixed(2)),
    maxDrawdownWickPct: Number((maxDDWick * 100).toFixed(2)),
    avgLev: Number((sumLev / Math.max(1, enriched.length)).toFixed(2)),
    maxLev: Number(maxGross.toFixed(2)), maxNetLev: Number(maxNet.toFixed(2)), curve, enriched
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

  const r2h = runTrendTrack('2h波段轨', b2h, i2h, sw2h, mkHtf(m2h_4h, null, m2h_1d), { maxBars: 120, minStop: 0.005, stopLookback: 6, stopBuf: 0.002, trail: 'ema52', zeroAxis: false, d1Gate: false, riskWeight: 1.0 });
  const r1h = runTrendTrack('1h主轨', b1h, i1h, sw1h, mkHtf(m1h_4h, null, m1h_1d), { maxBars: 168, minStop: 0.004, stopLookback: 8, stopBuf: 0.0015, trail: 'ema60', zeroAxis: true, d1Gate: false, riskWeight: 1.0 });
  const r30 = runTrendTrack('30m短轨', b30, i30, sw30, mkHtf(m30_4h, m30_1h, m30_1d), { maxBars: 200, minStop: 0.005, stopLookback: 8, stopBuf: 0.0015, trail: 'ema60', zeroAxis: true, d1Gate: true, riskWeight: 0.6 });
  const r4hHub = runChanHub4hTrack(b4h, i4h);
  const r4hCta = runDonchian4hTrack(b4h, i4h);

  const allTrades = [...r2h.trades, ...r1h.trades, ...r30.trades, ...r4hHub.trades, ...r4hCta.trades].sort((a, b) => a.exitTime - b.exitTime);
  const t0 = b1h[80].openTime, tEnd = b1h[b1h.length - 1].closeTime;
  const e1End = t0 + Math.floor((tEnd - t0) / 3), e2End = t0 + Math.floor((tEnd - t0) * 2 / 3);

  // c10 = 1.2% conservative, c15 = 1.7% official champion (F5), c20 = 2.0% aggressive, c15Stress = 1.7% @ 0.20% stress
  const p12 = simPortfolioV71(b30, allTrades, 0.012), p17 = simPortfolioV71(b30, allTrades, 0.017), p20 = simPortfolioV71(b30, allTrades, 0.020), p17Stress = simPortfolioV71(b30, allTrades, 0.017, true);
  const executedTrades = p17.enriched;
  const result = {
    version: 'v7.1 币圈大佬精华融合版（1.7%风控 · 5轨三引擎 + 金字塔滚仓 + 放量加权 + 3.5x净/4.5x总杠杆帽）',
    strategyName: 'v7.1 趋势3轨(周一~四+止损≤2.5%+放量真突破+≥2R金字塔滚仓) + 4h缠论震荡轨(SFP放量猎杀) + 4h宏观CTA Donchian 80/40→20(≥1.5R滚仓) + 平滑DD>12%刹车 + 6%熔断',
    generatedAt: toBjtStr(Date.now()),
    range: `${toBjtStr(t0)} .. ${toBjtStr(tEnd)}`,
    eraLabels: { era1: `${toBjtDay(t0)} ~ ${toBjtDay(e1End)}`, era2: `${toBjtDay(e1End)} ~ ${toBjtDay(e2End)}`, era3: `${toBjtDay(e2End)} ~ ${toBjtDay(tEnd)}` },
    overall: summarize(executedTrades),
    track2h: summarize(executedTrades.filter(t => t.track === '2h波段轨' || t.track === '2h波段轨(滚仓)')),
    track1h: summarize(executedTrades.filter(t => t.track === '1h主轨' || t.track === '1h主轨(滚仓)')),
    track30m: summarize(executedTrades.filter(t => t.track === '30m短轨' || t.track === '30m短轨(滚仓)')),
    track4hHub: summarize(executedTrades.filter(t => t.track === '4h震荡轨')),
    track4hCta: summarize(executedTrades.filter(t => t.track === '4h宏观CTA' || t.track === '4h宏观CTA(滚仓)')),
    trackPyramid: summarize(executedTrades.filter(t => t.track.includes('(滚仓)'))),
    eras: {
      era1: summarize(executedTrades.filter(t => t.entryTime < e1End)),
      era2: summarize(executedTrades.filter(t => t.entryTime >= e1End && t.entryTime < e2End)),
      era3: summarize(executedTrades.filter(t => t.entryTime >= e2End))
    },
    curves: {
      c10: { finalEquity: p12.finalEquity, returnPct: p12.returnPct, maxDrawdownPct: p12.maxDrawdownPct, avgLev: p12.avgLev, maxLev: p12.maxLev, curve: p12.curve },
      c15: { finalEquity: p17.finalEquity, returnPct: p17.returnPct, maxDrawdownPct: p17.maxDrawdownPct, maxDrawdownMtmPct: p17.maxDrawdownMtmPct, maxDrawdownWickPct: p17.maxDrawdownWickPct, avgLev: p17.avgLev, maxLev: p17.maxLev, maxNetLev: p17.maxNetLev, curve: p17.curve },
      c20: { finalEquity: p20.finalEquity, returnPct: p20.returnPct, maxDrawdownPct: p20.maxDrawdownPct, avgLev: p20.avgLev, maxLev: p20.maxLev, curve: p20.curve },
      c15Stress: { finalEquity: p17Stress.finalEquity, returnPct: p17Stress.returnPct, maxDrawdownPct: p17Stress.maxDrawdownPct, curve: p17Stress.curve }
    },
    livePositions: [r2h.livePos, r1h.livePos, r30.livePos, r4hHub.livePos, r4hCta.livePos].filter(Boolean),
    latestPrice: b30[b30.length - 1].c, scanTimeBjt: toBjtStr(b30[b30.length - 1].closeTime),
    recentTrades: p17.enriched.slice(-40).reverse()
  };

  fs.writeFileSync(path.join(DATA_DIR, 'backtest_v71_result.json'), JSON.stringify(result, null, 2));
  console.log(`BTC v7.1 Full Result Saved: n=${result.overall.count}, WR=${result.overall.winRate}%, PF=${result.overall.pf}, MaxL=${result.overall.maxConsecLoss}, wNet=+${result.overall.weightedR}R | 1.7% (F5): ${p17.finalEquity}U (+${p17.returnPct}%, ClDD ${p17.maxDrawdownPct}% / WkDD ${p17.maxDrawdownWickPct}%) | Stress: ${p17Stress.finalEquity}U (+${p17Stress.returnPct}%)`);
  console.log(`Eras: E1=${result.eras.era1.weightedR}R (PF ${result.eras.era1.pf}), E2=${result.eras.era2.weightedR}R (PF ${result.eras.era2.pf}), E3=${result.eras.era3.weightedR}R (PF ${result.eras.era3.pf})`);
  console.log(`Tracks: 2h=${result.track2h.weightedR}R (${result.track2h.count}), 1h=${result.track1h.weightedR}R (${result.track1h.count}), 30m=${result.track30m.weightedR}R (${result.track30m.count}), 4hHub=${result.track4hHub.weightedR}R (${result.track4hHub.count}), 4hCTA=${result.track4hCta.weightedR}R (${result.track4hCta.count}), Pyr=${result.trackPyramid.weightedR}R (${result.trackPyramid.count})`);
}
main();
