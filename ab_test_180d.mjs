import fs from 'node:fs';
import path from 'node:path';

const WORK_DIR = 'c:/Users/32595/.local/shared-recall/demo/btc-paper-workbench';
const DATA_DIR = path.join(WORK_DIR, 'data');

const FEE_PER_SIDE = 0.0005;
const SLIPPAGE_PER_SIDE = 0.0002;
const INITIAL_EQUITY = 10000;
const DAILY_MAX_TRADES = 2;

function toBjtStr(ms) { return new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' '); }
function toBjtDay(ms) { return new Date(ms + 8 * 3600000).toISOString().slice(0, 10); }

function calcEMA(vals, period) {
  const k = 2 / (period + 1);
  const out = new Float64Array(vals.length);
  let ema = vals[0];
  out[0] = ema;
  for (let i = 1; i < vals.length; i++) {
    ema = (vals[i] - ema) * k + ema;
    out[i] = ema;
  }
  return out;
}

function calcIndicators(bars) {
  const cl = bars.map(b => b.c);
  const ema12 = calcEMA(cl, 12), ema26 = calcEMA(cl, 26);
  const ema24 = calcEMA(cl, 24), ema52 = calcEMA(cl, 52), ema60 = calcEMA(cl, 60);
  const dif = new Float64Array(cl.length);
  for (let i = 0; i < cl.length; i++) dif[i] = ema12[i] - ema26[i];
  const dea = calcEMA(dif, 9);
  const macd = new Float64Array(cl.length);
  for (let i = 0; i < cl.length; i++) macd[i] = 2 * (dif[i] - dea[i]);
  return { ema24, ema52, ema60, dif, dea, macd };
}

function buildKMomentumStates(bars, ind) {
  const n = bars.length;
  const states = new Array(n);
  let segSign = ind.dea[0] >= 0 ? 1 : -1;
  let cycles = [];
  let curCycle = {
    startIdx: 0, extremePrice: segSign < 0 ? bars[0].l : bars[0].h, extremePriceIdx: 0,
    extremeDif: ind.dif[0], extremeDifIdx: 0, returnedNearZero: false, histExtrema: [],
    inSameSideHist: false, curHistExtreme: 0, curHistPrice: segSign < 0 ? bars[0].l : bars[0].h, curHistIdx: 0
  };
  for (let i = 0; i < n; i++) {
    const b = bars[i], dif = ind.dif[i], dea = ind.dea[i], macd = ind.macd[i], e52 = ind.ema52[i];
    const newSign = dea >= 0 ? 1 : -1;
    if (i > 0 && newSign !== segSign) {
      segSign = newSign;
      cycles = [];
      curCycle = {
        startIdx: i, extremePrice: segSign < 0 ? b.l : b.h, extremePriceIdx: i,
        extremeDif: dif, extremeDifIdx: i, returnedNearZero: false, histExtrema: [],
        inSameSideHist: false, curHistExtreme: 0, curHistPrice: segSign < 0 ? b.l : b.h, curHistIdx: i
      };
    }
    const absDif = Math.abs(dif), absExtDif = Math.abs(curCycle.extremeDif);
    const nearEma52 = Math.abs(b.c - e52) / b.c <= 0.0022;
    const nearZero = absExtDif > 0 && (absDif <= 0.35 * absExtDif || absDif / b.c <= 0.0008);
    const histOpposite = (segSign < 0 && macd > 0) || (segSign > 0 && macd < 0);
    const histSame = (segSign < 0 && macd < 0) || (segSign > 0 && macd > 0);
    if (i - curCycle.startIdx >= 3 && (nearZero || (nearEma52 && histOpposite))) curCycle.returnedNearZero = true;
    if (curCycle.returnedNearZero && histSame && (i > 0 && ((segSign < 0 && macd < ind.macd[i - 1]) || (segSign > 0 && macd > ind.macd[i - 1])))) {
      cycles.push({ ...curCycle });
      curCycle = {
        startIdx: i, extremePrice: segSign < 0 ? b.l : b.h, extremePriceIdx: i,
        extremeDif: dif, extremeDifIdx: i, returnedNearZero: false, histExtrema: [],
        inSameSideHist: true, curHistExtreme: macd, curHistPrice: segSign < 0 ? b.l : b.h, curHistIdx: i
      };
    } else {
      if (segSign < 0) {
        if (b.l < curCycle.extremePrice) { curCycle.extremePrice = b.l; curCycle.extremePriceIdx = i; }
        if (dif < curCycle.extremeDif) { curCycle.extremeDif = dif; curCycle.extremeDifIdx = i; }
      } else {
        if (b.h > curCycle.extremePrice) { curCycle.extremePrice = b.h; curCycle.extremePriceIdx = i; }
        if (dif > curCycle.extremeDif) { curCycle.extremeDif = dif; curCycle.extremeDifIdx = i; }
      }
      if (histSame) {
        if (!curCycle.inSameSideHist) {
          curCycle.inSameSideHist = true; curCycle.curHistExtreme = macd;
          curCycle.curHistPrice = segSign < 0 ? b.l : b.h; curCycle.curHistIdx = i;
        } else {
          if (segSign < 0) {
            if (macd < curCycle.curHistExtreme) { curCycle.curHistExtreme = macd; curCycle.curHistIdx = i; }
            if (b.l < curCycle.curHistPrice) curCycle.curHistPrice = b.l;
          } else {
            if (macd > curCycle.curHistExtreme) { curCycle.curHistExtreme = macd; curCycle.curHistIdx = i; }
            if (b.h > curCycle.curHistPrice) curCycle.curHistPrice = b.h;
          }
        }
      } else if (curCycle.inSameSideHist) {
        curCycle.histExtrema.push({ price: curCycle.curHistPrice, hist: curCycle.curHistExtreme, idx: curCycle.curHistIdx });
        curCycle.inSameSideHist = false;
      }
    }
    let intraBull = false, intraBear = false;
    const allHeaps = curCycle.inSameSideHist
      ? curCycle.histExtrema.concat([{ price: curCycle.curHistPrice, hist: curCycle.curHistExtreme, idx: curCycle.curHistIdx }])
      : curCycle.histExtrema;
    if (allHeaps.length >= 2) {
      const prevH = allHeaps[allHeaps.length - 2], lastH = allHeaps[allHeaps.length - 1];
      if (segSign < 0 && lastH.price < prevH.price && Math.abs(lastH.hist) < 0.85 * Math.abs(prevH.hist)) intraBull = true;
      if (segSign > 0 && lastH.price > prevH.price && Math.abs(lastH.hist) < 0.85 * Math.abs(prevH.hist)) intraBear = true;
    }
    if (!intraBull && segSign < 0 && allHeaps.length >= 1) {
      const peakH = allHeaps[0];
      if (b.l < peakH.price && i - peakH.idx >= 3 && macd > peakH.hist * 0.70 && macd < 0) intraBull = true;
    }
    if (!intraBear && segSign > 0 && allHeaps.length >= 1) {
      const peakH = allHeaps[0];
      if (b.h > peakH.price && i - peakH.idx >= 3 && macd < peakH.hist * 0.70 && macd > 0) intraBear = true;
    }
    let interBull = false, interBear = false;
    if (cycles.length >= 1) {
      const prevC = cycles[cycles.length - 1];
      if (segSign < 0 && curCycle.extremePrice < prevC.extremePrice && Math.abs(curCycle.extremeDif) < 0.90 * Math.abs(prevC.extremeDif)) interBull = true;
      if (segSign > 0 && curCycle.extremePrice > prevC.extremePrice && Math.abs(curCycle.extremeDif) < 0.90 * Math.abs(prevC.extremeDif)) interBear = true;
    }
    const zeroReturnBull = segSign < 0 && dif < 0 && i >= 2 && (macd > ind.macd[i - 1] && ind.macd[i - 1] > ind.macd[i - 2]);
    const zeroReturnBear = segSign > 0 && dif > 0 && i >= 2 && (macd < ind.macd[i - 1] && ind.macd[i - 1] < ind.macd[i - 2]);
    states[i] = { segSign, intraBull, intraBear, interBull, interBear, zeroReturnBull, zeroReturnBear };
  }
  return states;
}

function alignHTF(bars5m, htfBars) {
  const idxMap = new Int32Array(bars5m.length).fill(-1);
  let h = 0;
  for (let i = 0; i < bars5m.length; i++) {
    const t = bars5m[i].closeTime;
    while (h + 1 < htfBars.length && htfBars[h + 1].closeTime <= t) h++;
    if (htfBars[h].closeTime <= t) idxMap[i] = h;
  }
  return idxMap;
}

function buildCausalSwings(bars) {
  const n = bars.length;
  const swingH = new Array(n).fill(null);
  const swingL = new Array(n).fill(null);
  let curH = null, curL = null;
  for (let i = 0; i < n; i++) {
    const p = i - 2;
    if (p >= 2) {
      if (bars[p].h > bars[p - 1].h && bars[p].h > bars[p - 2].h && bars[p].h >= bars[p + 1].h && bars[p].h > bars[p + 2].h) {
        curH = { price: bars[p].h, idx: p, time: bars[p].openTime };
      }
      if (bars[p].l < bars[p - 1].l && bars[p].l < bars[p - 2].l && bars[p].l <= bars[p + 1].l && bars[p].l < bars[p + 2].l) {
        curL = { price: bars[p].l, idx: p, time: bars[p].openTime };
      }
    }
    swingH[i] = curH;
    swingL[i] = curL;
  }
  return { swingH, swingL };
}

function simulateCurve(trades, riskPct) {
  let equity = INITIAL_EQUITY, peak = INITIAL_EQUITY, maxDD = 0, curL = 0, maxL = 0;
  for (const tr of trades) {
    equity += equity * riskPct * tr.netR;
    if (equity > peak) peak = equity;
    const dd = (peak - equity) / peak;
    if (dd > maxDD) maxDD = dd;
    if (tr.netR < 0) { curL++; if (curL > maxL) maxL = curL; } else curL = 0;
  }
  return {
    finalEquity: Number(equity.toFixed(2)),
    returnPct: Number((((equity - INITIAL_EQUITY) / INITIAL_EQUITY) * 100).toFixed(2)),
    maxDDPct: Number((maxDD * 100).toFixed(2)),
    maxLossStreak: maxL
  };
}

function summarize(trades) {
  const count = trades.length;
  if (!count) return { count: 0, wins: 0, losses: 0, winRate: 0, totalNetR: 0, avgNetR: 0, pf: 0 };
  let wins = 0, sumR = 0, winR = 0, lossR = 0;
  for (const t of trades) {
    sumR += t.netR;
    if (t.netR > 0) { wins++; winR += t.netR; } else lossR += Math.abs(t.netR);
  }
  return {
    count,
    wins,
    losses: count - wins,
    winRate: Number(((wins / count) * 100).toFixed(1)),
    totalNetR: Number(sumR.toFixed(2)),
    avgNetR: Number((sumR / count).toFixed(3)),
    pf: lossR > 0 ? Number((winR / lossR).toFixed(2)) : (winR > 0 ? 99 : 0)
  };
}

function runVariant(ctx, cfg) {
  const { b5, b15, b1h, b4h, ind15, ind30, ind1h, ind4h, km5, km15, km30, km1h, map15, map30, map1h, map4h, sw5, sw15, midTime } = ctx;
  const trades = [];
  const dailyCounts = {};
  const allDays = new Set();
  let openTrade = null;
  let pendingOrder = null;
  let cooldownUntil = -1;
  let lastProcessed15 = -1;

  const win5 = cfg.win5 || 6;

  function openPosition(cand, fillPrice, i, bar, day) {
    const entryPrice = cand.dir === 'LONG' ? fillPrice * (1 + SLIPPAGE_PER_SIDE) : fillPrice * (1 - SLIPPAGE_PER_SIDE);
    openTrade = {
      model: cand.model, dir: cand.dir, day,
      entryIdx: i, entryTime: bar.closeTime, entryPrice,
      stopPrice: cand.stop, targetPrice: cand.target,
      maxHoldBars: cand.maxHoldBars || 72,
      mfeR: 0, maeR: 0
    };
    dailyCounts[day] = (dailyCounts[day] || 0) + 1;
  }

  function closeTrade(tr, rawExit, exitTime, reason, idx) {
    const exitPrice = tr.dir === 'LONG' ? rawExit * (1 - SLIPPAGE_PER_SIDE) : rawExit * (1 + SLIPPAGE_PER_SIDE);
    const riskDist = Math.abs(tr.entryPrice - tr.stopPrice);
    const gross = tr.dir === 'LONG' ? (exitPrice - tr.entryPrice) : (tr.entryPrice - exitPrice);
    const fee = (tr.entryPrice + exitPrice) * FEE_PER_SIDE;
    tr.netR = Number(((gross - fee) / riskDist).toFixed(3));
    tr.exitTime = exitTime;
    tr.exitReason = reason;
    trades.push(tr);
    openTrade = null;
    cooldownUntil = idx + 6;
  }

  for (let i = 120; i < b5.length; i++) {
    const bar = b5[i];
    const day = toBjtDay(bar.openTime);
    allDays.add(day);

    // 1. Manage open position
    if (openTrade) {
      const tr = openTrade;
      if (tr.dir === 'LONG') {
        if (bar.l <= tr.stopPrice) closeTrade(tr, tr.stopPrice, bar.closeTime, 'SL', i);
        else if (bar.h >= tr.targetPrice) closeTrade(tr, tr.targetPrice, bar.closeTime, 'TP', i);
        else if (i - tr.entryIdx >= tr.maxHoldBars) closeTrade(tr, bar.c, bar.closeTime, 'TIME', i);
      } else {
        if (bar.h >= tr.stopPrice) closeTrade(tr, tr.stopPrice, bar.closeTime, 'SL', i);
        else if (bar.l <= tr.targetPrice) closeTrade(tr, tr.targetPrice, bar.closeTime, 'TP', i);
        else if (i - tr.entryIdx >= tr.maxHoldBars) closeTrade(tr, bar.c, bar.closeTime, 'TIME', i);
      }
      continue;
    }

    // 2. Check causal pending pullback limit order (Variant 2)
    if (pendingOrder) {
      if (i > pendingOrder.expiresAt || (dailyCounts[day] || 0) >= DAILY_MAX_TRADES || i < cooldownUntil) {
        pendingOrder = null;
      } else {
        const po = pendingOrder;
        const stopViolated = po.dir === 'LONG' ? bar.l <= po.stop : bar.h >= po.stop;
        const touched = po.dir === 'LONG' ? bar.l <= po.limitPrice : bar.h >= po.limitPrice;
        if (touched) {
          if (stopViolated) {
            // Conservative: filled and stopped on same bar -> immediate SL
            openPosition(po, po.limitPrice, i, bar, day);
            closeTrade(openTrade, po.stop, bar.closeTime, 'SL_SAMEBAR', i);
          } else {
            openPosition(po, po.limitPrice, i, bar, day);
          }
          pendingOrder = null;
          continue;
        } else if (stopViolated) {
          pendingOrder = null;
        }
      }
    }

    if (i < cooldownUntil || (dailyCounts[day] || 0) >= DAILY_MAX_TRADES) continue;

    const i15 = map15[i], i30 = map30[i], i1h = map1h[i], i4h = map4h[i];
    if (i15 < 60 || i30 < 60 || i1h < 60 || i4h < 60) continue;
    const lastSwingH = sw5.swingH[i], lastSwingL = sw5.swingL[i];
    if (!lastSwingH || !lastSwingL) continue;

    const has5m = (fn) => { for (let k = 0; k < win5 && i - k >= 0; k++) if (fn(km5[i - k])) return true; return false; };
    const has15m = (fn, w = 4) => { for (let k = 0; k < w && i15 - k >= 0; k++) if (fn(km15[i15 - k])) return true; return false; };
    const has30m = (fn, w = 4) => { for (let k = 0; k < w && i30 - k >= 0; k++) if (fn(km30[i30 - k])) return true; return false; };
    const has1h = (fn, w = 4) => { for (let k = 0; k < w && i1h - k >= 0; k++) if (fn(km1h[i1h - k])) return true; return false; };

    const s5InterBull = has5m(x => x.interBull), s5InterBear = has5m(x => x.interBear);
    const s5IntraBull = has5m(x => x.intraBull), s5IntraBear = has5m(x => x.intraBear);
    const s15InterBull = has15m(x => x.interBull), s15InterBear = has15m(x => x.interBear);
    const s15IntraBull = has15m(x => x.intraBull), s15IntraBear = has15m(x => x.intraBear);

    const c15 = b15[i15].c, e52_15 = ind15.ema52[i15], e52_30 = ind30.ema52[i30];
    const c1h = b1h[i1h].c, e52_1h = ind1h.ema52[i1h], c4h = b4h[i4h].c, e52_4h = ind4h.ema52[i4h];

    const bullChoch = bar.c > lastSwingH.price && b5[i - 1].c <= lastSwingH.price && (i - lastSwingH.idx <= 36);
    const bearChoch = bar.c < lastSwingL.price && b5[i - 1].c >= lastSwingL.price && (i - lastSwingL.idx <= 36);

    let candidate = null;
    let retestCand = null;

    // 1) Model_A (5m inter + 15m div + 5m CHoCH)
    if (bullChoch && s5InterBull && (s15IntraBull || s15InterBull)) {
      const stop = Math.min(...b5.slice(i - 12, i + 1).map(x => x.l)) * (1 - 0.0008);
      const risk = bar.c - stop;
      const obstacle = Math.max(e52_15, e52_30);
      const target = obstacle > bar.c + risk * 1.5 ? Math.min(obstacle, bar.c + risk * 2.5) : bar.c + risk * 2.0;
      if (risk > bar.c * 0.0018 && risk < bar.c * 0.02) {
        if ((obstacle - bar.c) >= risk * 1.2) {
          candidate = { model: 'Model_A', dir: 'LONG', stop, target };
        } else if (cfg.enableRetest) {
          const lim = lastSwingH.price;
          const rRisk = lim - stop;
          if (rRisk > lim * 0.0015 && (obstacle - lim) >= rRisk * 1.2) {
            retestCand = { model: 'Model_A_Retest', dir: 'LONG', stop, limitPrice: lim, target: Math.min(obstacle, lim + rRisk * 2.5), expiresAt: i + 6 };
          }
        }
      }
    } else if (bearChoch && s5InterBear && (s15IntraBear || s15InterBear)) {
      const stop = Math.max(...b5.slice(i - 12, i + 1).map(x => x.h)) * (1 + 0.0008);
      const risk = stop - bar.c;
      const obstacle = Math.min(e52_15, e52_30);
      const target = obstacle < bar.c - risk * 1.5 ? Math.max(obstacle, bar.c - risk * 2.5) : bar.c - risk * 2.0;
      if (risk > bar.c * 0.0018 && risk < bar.c * 0.02) {
        if ((bar.c - obstacle) >= risk * 1.2) {
          candidate = { model: 'Model_A', dir: 'SHORT', stop, target };
        } else if (cfg.enableRetest) {
          const lim = lastSwingL.price;
          const rRisk = stop - lim;
          if (rRisk > lim * 0.0015 && (lim - obstacle) >= rRisk * 1.2) {
            retestCand = { model: 'Model_A_Retest', dir: 'SHORT', stop, limitPrice: lim, target: Math.max(obstacle, lim - rRisk * 2.5), expiresAt: i + 6 };
          }
        }
      }
    }

    // 2) Model_EMA52
    if (!candidate) {
      const htfBear = c1h < e52_1h && c4h < e52_4h;
      const htfBull = c1h > e52_1h && c4h > e52_4h;
      const recent15High = Math.max(b15[i15].h, b15[i15 - 1].h, b15[i15 - 2].h);
      const recent15Low = Math.min(b15[i15].l, b15[i15 - 1].l, b15[i15 - 2].l);
      let nearBear = htfBear && recent15High >= e52_15 * 0.995 && c15 <= e52_15 * 1.003;
      let nearBull = htfBull && recent15Low <= e52_15 * 1.005 && c15 >= e52_15 * 0.997;
      if (cfg.ema52NoDiv) {
        nearBear = nearBear || (htfBear && ((recent15High >= e52_30 * 0.995 && c15 <= e52_30 * 1.004) || (recent15High >= e52_1h * 0.995 && c15 <= e52_1h * 1.004)));
        nearBull = nearBull || (htfBull && ((recent15Low <= e52_30 * 1.005 && c15 >= e52_30 * 0.996) || (recent15Low <= e52_1h * 1.005 && c15 >= e52_1h * 0.996)));
      }
      const needDiv = !cfg.ema52NoDiv;
      if (bearChoch && nearBear && (!needDiv || s5IntraBear || s5InterBear)) {
        const stop = Math.max(...b5.slice(i - 12, i + 1).map(x => x.h)) * (1 + 0.0008);
        const risk = stop - bar.c;
        const obstacle = Math.min(...b15.slice(i15 - 24, i15 + 1).map(x => x.l));
        const modelName = (s5IntraBear || s5InterBear) ? 'Model_EMA52' : 'Model_EMA52_NoDiv';
        if (risk > bar.c * 0.0018 && risk < bar.c * 0.018) {
          if ((bar.c - obstacle) >= risk * 1.4) {
            candidate = { model: modelName, dir: 'SHORT', stop, target: bar.c - risk * 2.0 };
          } else if (cfg.enableRetest && !retestCand) {
            const lim = lastSwingL.price;
            const rRisk = stop - lim;
            if (rRisk > lim * 0.0015 && (lim - obstacle) >= rRisk * 1.4) {
              retestCand = { model: modelName + '_Retest', dir: 'SHORT', stop, limitPrice: lim, target: lim - rRisk * 2.0, expiresAt: i + 6 };
            }
          }
        }
      } else if (bullChoch && nearBull && (!needDiv || s5IntraBull || s5InterBull)) {
        const stop = Math.min(...b5.slice(i - 12, i + 1).map(x => x.l)) * (1 - 0.0008);
        const risk = bar.c - stop;
        const obstacle = Math.max(...b15.slice(i15 - 24, i15 + 1).map(x => x.h));
        const modelName = (s5IntraBull || s5InterBull) ? 'Model_EMA52' : 'Model_EMA52_NoDiv';
        if (risk > bar.c * 0.0018 && risk < bar.c * 0.018) {
          if ((obstacle - bar.c) >= risk * 1.4) {
            candidate = { model: modelName, dir: 'LONG', stop, target: bar.c + risk * 2.0 };
          } else if (cfg.enableRetest && !retestCand) {
            const lim = lastSwingH.price;
            const rRisk = lim - stop;
            if (rRisk > lim * 0.0015 && (obstacle - lim) >= rRisk * 1.4) {
              retestCand = { model: modelName + '_Retest', dir: 'LONG', stop, limitPrice: lim, target: lim + rRisk * 2.0, expiresAt: i + 6 };
            }
          }
        }
      }
    }

    // 3) Model_A_15m (Variant 3: 30m/1h div + 15m inter div + 15m closed CHoCH)
    if (!candidate && cfg.enable15mExec && i15 !== lastProcessed15) {
      lastProcessed15 = i15;
      const sw15H = sw15.swingH[i15], sw15L = sw15.swingL[i15];
      if (sw15H && sw15L) {
        const b15c = b15[i15], b15p = b15[i15 - 1];
        const bull15 = b15c.c > sw15H.price && b15p.c <= sw15H.price && (i15 - sw15H.idx <= 30);
        const bear15 = b15c.c < sw15L.price && b15p.c >= sw15L.price && (i15 - sw15L.idx <= 30);
        const s15IB = has15m(x => x.interBull, 6), s15IS = has15m(x => x.interBear, 6);
        const htfBullDiv = has30m(x => x.intraBull || x.interBull) || has1h(x => x.intraBull || x.interBull);
        const htfBearDiv = has30m(x => x.intraBear || x.interBear) || has1h(x => x.intraBear || x.interBear);
        if (bull15 && s15IB && htfBullDiv) {
          const stop = Math.min(...b15.slice(i15 - 10, i15 + 1).map(x => x.l)) * (1 - 0.001);
          const risk = bar.c - stop;
          const obstacle = Math.max(e52_30, e52_1h);
          if (risk > bar.c * 0.0025 && risk < bar.c * 0.035 && (obstacle - bar.c) >= risk * 1.2) {
            const target = obstacle > bar.c + risk * 1.5 ? Math.min(obstacle, bar.c + risk * 2.5) : bar.c + risk * 2.0;
            candidate = { model: 'Model_A_15m', dir: 'LONG', stop, target, maxHoldBars: 288 };
          }
        } else if (bear15 && s15IS && htfBearDiv) {
          const stop = Math.max(...b15.slice(i15 - 10, i15 + 1).map(x => x.h)) * (1 + 0.001);
          const risk = stop - bar.c;
          const obstacle = Math.min(e52_30, e52_1h);
          if (risk > bar.c * 0.0025 && risk < bar.c * 0.035 && (bar.c - obstacle) >= risk * 1.2) {
            const target = obstacle < bar.c - risk * 1.5 ? Math.max(obstacle, bar.c - risk * 2.5) : bar.c - risk * 2.0;
            candidate = { model: 'Model_A_15m', dir: 'SHORT', stop, target, maxHoldBars: 288 };
          }
        }
      }
    }

    // 4) Model_B (Counter-trend experiment)
    if (!candidate && bullChoch && c1h < e52_1h && s5IntraBull && !s5InterBull && !s15IntraBull && !s15InterBull && km15[i15].zeroReturnBull) {
      const stop = Math.min(...b5.slice(i - 12, i + 1).map(x => x.l)) * (1 - 0.0008);
      const risk = bar.c - stop;
      const target30_1h = Math.max(e52_30, e52_1h);
      if (risk > bar.c * 0.0018 && risk < bar.c * 0.018 && (target30_1h - bar.c) >= risk * 2.0) {
        candidate = { model: 'Model_B', dir: 'LONG', stop, target: Math.min(target30_1h, bar.c + risk * 2.5) };
      }
    }

    if (candidate) {
      openPosition(candidate, bar.c, i, bar, day);
      pendingOrder = null;
    } else if (retestCand && !pendingOrder) {
      pendingOrder = retestCand;
    }
  }

  if (openTrade) {
    const lastB = b5[b5.length - 1];
    closeTrade(openTrade, lastB.c, lastB.closeTime, 'EOD', b5.length - 1);
  }

  const isTrades = trades.filter(t => t.entryTime < midTime);
  const oosTrades = trades.filter(t => t.entryTime >= midTime);
  const byModel = {};
  for (const t of trades) {
    if (!byModel[t.model]) byModel[t.model] = [];
    byModel[t.model].push(t);
  }
  const modelSummary = {};
  for (const [m, arr] of Object.entries(byModel)) modelSummary[m] = summarize(arr);

  return {
    name: cfg.name,
    label: cfg.label,
    totalDays: allDays.size,
    activeDays: Object.keys(dailyCounts).length,
    overall: summarize(trades),
    inSample90d: summarize(isTrades),
    outOfSample90d: summarize(oosTrades),
    curve1pct: simulateCurve(trades, 0.01),
    curve5pct: simulateCurve(trades, 0.05),
    byModel: modelSummary
  };
}

function main() {
  const raw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'klines_180d.json'), 'utf8'));
  const b5 = raw.klines['5m'].filter(b => b.closed);
  const b15 = raw.klines['15m'].filter(b => b.closed);
  const b30 = raw.klines['30m'].filter(b => b.closed);
  const b1h = raw.klines['1h'].filter(b => b.closed);
  const b4h = raw.klines['4h'].filter(b => b.closed);

  const ind5 = calcIndicators(b5), ind15 = calcIndicators(b15), ind30 = calcIndicators(b30), ind1h = calcIndicators(b1h), ind4h = calcIndicators(b4h);
  const km5 = buildKMomentumStates(b5, ind5), km15 = buildKMomentumStates(b15, ind15), km30 = buildKMomentumStates(b30, ind30), km1h = buildKMomentumStates(b1h, ind1h);
  const map15 = alignHTF(b5, b15), map30 = alignHTF(b5, b30), map1h = alignHTF(b5, b1h), map4h = alignHTF(b5, b4h);
  const sw5 = buildCausalSwings(b5), sw15 = buildCausalSwings(b15);

  const startTime = b5[120].openTime;
  const endTime = b5[b5.length - 1].closeTime;
  const midTime = Math.floor((startTime + endTime) / 2);

  const ctx = { b5, b15, b30, b1h, b4h, ind5, ind15, ind30, ind1h, ind4h, km5, km15, km30, km1h, map15, map30, map1h, map4h, sw5, sw15, midTime };

  const variants = [
    { name: 'V0_Baseline', label: 'v1.0 原版（冻结基准）' },
    { name: 'V1_EMA52_NoDiv', label: '改动①：顺势52EMA去5m背离+含30m/1h', ema52NoDiv: true },
    { name: 'V2_Retest', label: '改动②：突破回踩二次入场', enableRetest: true },
    { name: 'V3_HTF_15m', label: '改动③：补全大一档(30m/1h+15m)', enable15mExec: true },
    { name: 'V4_Win60m', label: '改动④：5m背离窗 30m→60m', win5: 12 },
    { name: 'V6_Combo_Strict', label: '严选组合（②回踩+③15m+④60m，保留背离）', enableRetest: true, enable15mExec: true, win5: 12 },
    { name: 'V5_Combo_All', label: '全组合（①+②+③+④）', ema52NoDiv: true, enableRetest: true, enable15mExec: true, win5: 12 }
  ];

  const results = variants.map(v => runVariant(ctx, v));
  const out = {
    range: `${toBjtStr(startTime)} .. ${toBjtStr(endTime)}`,
    splitPoint: toBjtStr(midTime),
    bars5m: b5.length,
    results
  };
  fs.writeFileSync(path.join(DATA_DIR, 'ab_180d_result.json'), JSON.stringify(out, null, 2));

  console.log(`=== 180天对照回测 (${out.range}, 样本切分点: ${out.splitPoint}) ===`);
  for (const r of results) {
    console.log(`\n[${r.name}] ${r.label}`);
    console.log(`  总计: ${r.overall.count}笔 (有单日${r.activeDays}/${r.totalDays}天) | 胜率 ${r.overall.winRate}% | 总净R ${r.overall.totalNetR}R | 笔均 ${r.overall.avgNetR}R | PF ${r.overall.pf}`);
    console.log(`  前90天(IS): ${r.inSample90d.count}笔, 胜率 ${r.inSample90d.winRate}%, 净R ${r.inSample90d.totalNetR}R | 后90天(OOS): ${r.outOfSample90d.count}笔, 胜率 ${r.outOfSample90d.winRate}%, 净R ${r.outOfSample90d.totalNetR}R`);
    console.log(`  1%稳健: ${r.curve1pct.finalEquity}U (${r.curve1pct.returnPct}%, DD ${r.curve1pct.maxDDPct}%) | 5%激进: ${r.curve5pct.finalEquity}U (${r.curve5pct.returnPct}%, DD ${r.curve5pct.maxDDPct}%)`);
    console.log(`  分模型: ${JSON.stringify(r.byModel)}`);
  }
}

main();
