import fs from 'node:fs';
import path from 'node:path';

const WORK_DIR = path.resolve('c:/Users/32595/.local/shared-recall/demo/btc-paper-workbench');
const DATA_DIR = path.join(WORK_DIR, 'data');

const FEE_PER_SIDE = 0.0005;      // 0.05% Binance Futures Taker
const SLIPPAGE_PER_SIDE = 0.0002; // 0.02% slippage per side (0.14% round-trip)
const INITIAL_EQUITY = 10000;
const DAILY_MAX_TRADES = 2;

function toBjtStr(ms) {
  return new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
}
function toBjtDay(ms) {
  return new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
}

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
  const ema12 = calcEMA(cl, 12);
  const ema26 = calcEMA(cl, 26);
  const ema24 = calcEMA(cl, 24);
  const ema52 = calcEMA(cl, 52);
  const ema60 = calcEMA(cl, 60);
  const dif = new Float64Array(cl.length);
  for (let i = 0; i < cl.length; i++) dif[i] = ema12[i] - ema26[i];
  const dea = calcEMA(dif, 9);
  const macd = new Float64Array(cl.length);
  for (let i = 0; i < cl.length; i++) macd[i] = 2 * (dif[i] - dea[i]);
  return { ema24, ema52, ema60, dif, dea, macd };
}

// Point-in-time K-Momentum state tracker (DEA zero-crossings per PDF 125)
function buildKMomentumStates(bars, ind) {
  const n = bars.length;
  const states = new Array(n);

  let segSign = ind.dea[0] >= 0 ? 1 : -1;
  let segStart = 0;
  let cycles = [];
  let curCycle = {
    startIdx: 0,
    extremePrice: segSign < 0 ? bars[0].l : bars[0].h,
    extremePriceIdx: 0,
    extremeDif: ind.dif[0],
    extremeDifIdx: 0,
    returnedNearZero: false,
    histExtrema: [], // { price, hist, idx }
    inSameSideHist: false,
    curHistExtreme: 0,
    curHistPrice: segSign < 0 ? bars[0].l : bars[0].h,
    curHistIdx: 0
  };

  for (let i = 0; i < n; i++) {
    const b = bars[i];
    const dif = ind.dif[i];
    const dea = ind.dea[i];
    const macd = ind.macd[i];
    const e52 = ind.ema52[i];

    const newSign = dea >= 0 ? 1 : -1;
    if (i > 0 && newSign !== segSign) {
      segSign = newSign;
      segStart = i;
      cycles = [];
      curCycle = {
        startIdx: i,
        extremePrice: segSign < 0 ? b.l : b.h,
        extremePriceIdx: i,
        extremeDif: dif,
        extremeDifIdx: i,
        returnedNearZero: false,
        histExtrema: [],
        inSameSideHist: false,
        curHistExtreme: 0,
        curHistPrice: segSign < 0 ? b.l : b.h,
        curHistIdx: i
      };
    }

    // Check return near zero or EMA52 inside current segment
    const absDif = Math.abs(dif);
    const absExtDif = Math.abs(curCycle.extremeDif);
    const nearEma52 = Math.abs(b.c - e52) / b.c <= 0.0022;
    const nearZero = absExtDif > 0 && (absDif <= 0.35 * absExtDif || absDif / b.c <= 0.0008);
    const histOpposite = (segSign < 0 && macd > 0) || (segSign > 0 && macd < 0);
    const histSame = (segSign < 0 && macd < 0) || (segSign > 0 && macd > 0);

    if (i - curCycle.startIdx >= 3 && (nearZero || (nearEma52 && histOpposite))) {
      curCycle.returnedNearZero = true;
    }

    // Start new unit cycle if returned near zero and momentum expands again in segment direction
    if (curCycle.returnedNearZero && histSame && (i > 0 && ((segSign < 0 && macd < ind.macd[i - 1]) || (segSign > 0 && macd > ind.macd[i - 1])))) {
      cycles.push({ ...curCycle });
      curCycle = {
        startIdx: i,
        extremePrice: segSign < 0 ? b.l : b.h,
        extremePriceIdx: i,
        extremeDif: dif,
        extremeDifIdx: i,
        returnedNearZero: false,
        histExtrema: [],
        inSameSideHist: true,
        curHistExtreme: macd,
        curHistPrice: segSign < 0 ? b.l : b.h,
        curHistIdx: i
      };
    } else {
      // Update current cycle extremes
      if (segSign < 0) {
        if (b.l < curCycle.extremePrice) { curCycle.extremePrice = b.l; curCycle.extremePriceIdx = i; }
        if (dif < curCycle.extremeDif) { curCycle.extremeDif = dif; curCycle.extremeDifIdx = i; }
      } else {
        if (b.h > curCycle.extremePrice) { curCycle.extremePrice = b.h; curCycle.extremePriceIdx = i; }
        if (dif > curCycle.extremeDif) { curCycle.extremeDif = dif; curCycle.extremeDifIdx = i; }
      }

      // Track histogram heaps inside current cycle (for intra-cycle divergence)
      if (histSame) {
        if (!curCycle.inSameSideHist) {
          curCycle.inSameSideHist = true;
          curCycle.curHistExtreme = macd;
          curCycle.curHistPrice = segSign < 0 ? b.l : b.h;
          curCycle.curHistIdx = i;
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
        curCycle.histExtrema.push({
          price: curCycle.curHistPrice,
          hist: curCycle.curHistExtreme,
          idx: curCycle.curHistIdx
        });
        curCycle.inSameSideHist = false;
      }
    }

    // Evaluate intra-cycle divergence (comparing current or last two heaps within same unit cycle)
    let intraBull = false, intraBear = false;
    const allHeaps = curCycle.inSameSideHist
      ? curCycle.histExtrema.concat([{ price: curCycle.curHistPrice, hist: curCycle.curHistExtreme, idx: curCycle.curHistIdx }])
      : curCycle.histExtrema;

    if (allHeaps.length >= 2) {
      const prevH = allHeaps[allHeaps.length - 2];
      const lastH = allHeaps[allHeaps.length - 1];
      if (segSign < 0 && lastH.price < prevH.price && Math.abs(lastH.hist) < 0.85 * Math.abs(prevH.hist)) {
        intraBull = true;
      }
      if (segSign > 0 && lastH.price > prevH.price && Math.abs(lastH.hist) < 0.85 * Math.abs(prevH.hist)) {
        intraBear = true;
      }
    }
    // Also detect continuous-jump intra-cycle divergence (price makes new extreme while histogram stays weaker than earlier peak in same cycle)
    if (!intraBull && segSign < 0 && allHeaps.length >= 1) {
      const peakH = allHeaps[0];
      if (b.l < peakH.price && i - peakH.idx >= 3 && macd > peakH.hist * 0.70 && macd < 0) {
        intraBull = true;
      }
    }
    if (!intraBear && segSign > 0 && allHeaps.length >= 1) {
      const peakH = allHeaps[0];
      if (b.h > peakH.price && i - peakH.idx >= 3 && macd < peakH.hist * 0.70 && macd > 0) {
        intraBear = true;
      }
    }

    // Evaluate inter-cycle divergence (between previous unit cycle and current unit cycle in same DEA segment)
    let interBull = false, interBear = false;
    if (cycles.length >= 1) {
      const prevC = cycles[cycles.length - 1];
      if (segSign < 0 && curCycle.extremePrice < prevC.extremePrice && Math.abs(curCycle.extremeDif) < 0.90 * Math.abs(prevC.extremeDif)) {
        interBull = true;
      }
      if (segSign > 0 && curCycle.extremePrice > prevC.extremePrice && Math.abs(curCycle.extremeDif) < 0.90 * Math.abs(prevC.extremeDif)) {
        interBear = true;
      }
    }

    const zeroReturnBull = segSign < 0 && dif < 0 && i >= 2 && (macd > ind.macd[i - 1] && ind.macd[i - 1] > ind.macd[i - 2]);
    const zeroReturnBear = segSign > 0 && dif > 0 && i >= 2 && (macd < ind.macd[i - 1] && ind.macd[i - 1] < ind.macd[i - 2]);

    states[i] = {
      segSign,
      cycleCount: cycles.length + 1,
      curExtremePrice: curCycle.extremePrice,
      curExtremeDif: curCycle.extremeDif,
      intraBull,
      intraBear,
      interBull,
      interBear,
      zeroReturnBull,
      zeroReturnBear
    };
  }
  return states;
}

// Find latest closed HTF index at or before targetCloseTime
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

function simulateCurve(trades, riskPct) {
  let equity = INITIAL_EQUITY;
  let peak = INITIAL_EQUITY;
  let maxDD = 0;
  let curLossStreak = 0;
  let maxLossStreak = 0;
  const curve = [{ time: trades[0]?.entryTime || Date.now(), equity: INITIAL_EQUITY, label: 'Start' }];

  for (const tr of trades) {
    const riskUsd = equity * riskPct;
    const pnlUsd = riskUsd * tr.netR;
    equity += pnlUsd;
    if (equity > peak) peak = equity;
    const dd = (peak - equity) / peak;
    if (dd > maxDD) maxDD = dd;
    if (tr.netR < 0) {
      curLossStreak++;
      if (curLossStreak > maxLossStreak) maxLossStreak = curLossStreak;
    } else {
      curLossStreak = 0;
    }
    curve.push({
      time: tr.exitTime,
      equity: Number(equity.toFixed(2)),
      label: toBjtStr(tr.exitTime)
    });
  }
  return {
    riskPct,
    finalEquity: Number(equity.toFixed(2)),
    returnPct: Number((((equity - INITIAL_EQUITY) / INITIAL_EQUITY) * 100).toFixed(2)),
    maxDrawdownPct: Number((maxDD * 100).toFixed(2)),
    maxLossStreak,
    curve
  };
}

function summarizeModel(trades) {
  const count = trades.length;
  if (count === 0) {
    return { count: 0, wins: 0, losses: 0, winRate: 0, avgNetR: 0, totalNetR: 0, avgMfeR: 0, avgMaeR: 0, profitFactor: 0 };
  }
  let wins = 0, losses = 0, sumR = 0, sumWinR = 0, sumLossR = 0, sumMfe = 0, sumMae = 0;
  for (const t of trades) {
    sumR += t.netR;
    sumMfe += t.mfeR;
    sumMae += t.maeR;
    if (t.netR > 0) { wins++; sumWinR += t.netR; }
    else { losses++; sumLossR += Math.abs(t.netR); }
  }
  return {
    count,
    wins,
    losses,
    winRate: Number(((wins / count) * 100).toFixed(1)),
    avgNetR: Number((sumR / count).toFixed(3)),
    totalNetR: Number(sumR.toFixed(2)),
    avgMfeR: Number((sumMfe / count).toFixed(2)),
    avgMaeR: Number((sumMae / count).toFixed(2)),
    profitFactor: sumLossR > 0 ? Number((sumWinR / sumLossR).toFixed(2)) : (sumWinR > 0 ? 99 : 0)
  };
}

function main() {
  const raw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'klines.json'), 'utf8'));
  const b5 = raw.klines['5m'].filter(b => b.closed);
  const b15 = raw.klines['15m'].filter(b => b.closed);
  const b30 = raw.klines['30m'].filter(b => b.closed);
  const b1h = raw.klines['1h'].filter(b => b.closed);
  const b4h = raw.klines['4h'].filter(b => b.closed);

  const ind5 = calcIndicators(b5);
  const ind15 = calcIndicators(b15);
  const ind30 = calcIndicators(b30);
  const ind1h = calcIndicators(b1h);
  const ind4h = calcIndicators(b4h);

  const km5 = buildKMomentumStates(b5, ind5);
  const km15 = buildKMomentumStates(b15, ind15);

  const map15 = alignHTF(b5, b15);
  const map30 = alignHTF(b5, b30);
  const map1h = alignHTF(b5, b1h);
  const map4h = alignHTF(b5, b4h);

  // Track zero-lookahead pivot=2 swing highs & lows on 5m
  let lastSwingH = null;
  let lastSwingL = null;

  const trades = [];
  const dailyCounts = {};
  const allDays = new Set();
  let openTrade = null;
  let cooldownUntil = -1;

  // Start after warmup (bar 120 of 5m)
  for (let i = 120; i < b5.length; i++) {
    const bar = b5[i];
    const day = toBjtDay(bar.openTime);
    allDays.add(day);

    // Update confirmed pivot (p = i - 2, strictly known at bar i close)
    const p = i - 2;
    if (p >= 2) {
      if (b5[p].h > b5[p - 1].h && b5[p].h > b5[p - 2].h && b5[p].h >= b5[p + 1].h && b5[p].h > b5[p + 2].h) {
        lastSwingH = { price: b5[p].h, idx: p, time: b5[p].openTime };
      }
      if (b5[p].l < b5[p - 1].l && b5[p].l < b5[p - 2].l && b5[p].l <= b5[p + 1].l && b5[p].l < b5[p + 2].l) {
        lastSwingL = { price: b5[p].l, idx: p, time: b5[p].openTime };
      }
    }

    // Manage open trade first
    if (openTrade) {
      const tr = openTrade;
      const riskDist = Math.abs(tr.entryPrice - tr.stopPrice);
      if (tr.dir === 'LONG') {
        const fav = (bar.h - tr.entryPrice) / riskDist;
        const adv = (tr.entryPrice - bar.l) / riskDist;
        if (fav > tr.mfeR) tr.mfeR = fav;
        if (adv > tr.maeR) tr.maeR = adv;

        const stopHit = bar.l <= tr.stopPrice;
        const tpHit = bar.h >= tr.targetPrice;
        // Conservative: if both hit in same bar, stop wins
        if (stopHit) {
          closeTrade(tr, tr.stopPrice, bar.closeTime, 'STOP_LOSS', i);
        } else if (tpHit) {
          closeTrade(tr, tr.targetPrice, bar.closeTime, 'TAKE_PROFIT', i);
        } else if (i - tr.entryIdx >= 72) { // 6-hour time stop for 5m/15m swing
          closeTrade(tr, bar.c, bar.closeTime, 'TIME_STOP_6H', i);
        }
      } else {
        const fav = (tr.entryPrice - bar.l) / riskDist;
        const adv = (bar.h - tr.entryPrice) / riskDist;
        if (fav > tr.mfeR) tr.mfeR = fav;
        if (adv > tr.maeR) tr.maeR = adv;

        const stopHit = bar.h >= tr.stopPrice;
        const tpHit = bar.l <= tr.targetPrice;
        if (stopHit) {
          closeTrade(tr, tr.stopPrice, bar.closeTime, 'STOP_LOSS', i);
        } else if (tpHit) {
          closeTrade(tr, tr.targetPrice, bar.closeTime, 'TAKE_PROFIT', i);
        } else if (i - tr.entryIdx >= 72) {
          closeTrade(tr, bar.c, bar.closeTime, 'TIME_STOP_6H', i);
        }
      }
      continue;
    }

    if (i < cooldownUntil) continue;
    const todayTrades = dailyCounts[day] || 0;
    if (todayTrades >= DAILY_MAX_TRADES) continue;

    const i15 = map15[i], i30 = map30[i], i1h = map1h[i], i4h = map4h[i];
    if (i15 < 60 || i30 < 60 || i1h < 60 || i4h < 60) continue;
    if (!lastSwingH || !lastSwingL) continue;

    const s5 = km5[i];
    const s15 = km15[i15];
    // Causal validity window (no lookahead): divergence formed within last 6 bars on 5m (30m) or last 4 bars on 15m (60m)
    const has5m = (fn) => { for (let k = 0; k < 6 && i - k >= 0; k++) if (fn(km5[i - k])) return true; return false; };
    const has15m = (fn) => { for (let k = 0; k < 4 && i15 - k >= 0; k++) if (fn(km15[i15 - k])) return true; return false; };
    const s5InterBull = has5m(x => x.interBull), s5InterBear = has5m(x => x.interBear);
    const s5IntraBull = has5m(x => x.intraBull), s5IntraBear = has5m(x => x.intraBear);
    const s15InterBull = has15m(x => x.interBull), s15InterBear = has15m(x => x.interBear);
    const s15IntraBull = has15m(x => x.intraBull), s15IntraBear = has15m(x => x.intraBear);
    const c15 = b15[i15].c, e52_15 = ind15.ema52[i15];
    const e52_30 = ind30.ema52[i30];
    const c1h = b1h[i1h].c, e52_1h = ind1h.ema52[i1h];
    const c4h = b4h[i4h].c, e52_4h = ind4h.ema52[i4h];

    // Check strict closed-candle CHoCH (body close beyond protected swing, previous bar inside)
    const bullChoch = bar.c > lastSwingH.price && b5[i - 1].c <= lastSwingH.price && (i - lastSwingH.idx <= 36);
    const bearChoch = bar.c < lastSwingL.price && b5[i - 1].c >= lastSwingL.price && (i - lastSwingL.idx <= 36);

    let candidate = null;

    // 1) Model_A: 5m inter-cycle divergence + 15m same-direction divergence + 5m closed CHoCH
    if (bullChoch && s5InterBull && (s15IntraBull || s15InterBull)) {
      const stop = Math.min(...b5.slice(i - 12, i + 1).map(x => x.l)) * (1 - 0.0008);
      const risk = bar.c - stop;
      const obstacle = Math.max(e52_15, e52_30);
      const target = obstacle > bar.c + risk * 1.5 ? Math.min(obstacle, bar.c + risk * 2.5) : bar.c + risk * 2.0;
      if (risk > bar.c * 0.0018 && risk < bar.c * 0.02 && (obstacle - bar.c) >= risk * 1.2) {
        candidate = {
          model: 'Model_A', dir: 'LONG', stop, target, obstacle,
          reason: `5m单间底背离 + 15m${s15InterBull ? '单间' : '单内'}底背离 + 5m实体破前高 ${lastSwingH.price}`,
          swingPrice: lastSwingH.price, swingTime: toBjtStr(lastSwingH.time)
        };
      }
    } else if (bearChoch && s5InterBear && (s15IntraBear || s15InterBear)) {
      const stop = Math.max(...b5.slice(i - 12, i + 1).map(x => x.h)) * (1 + 0.0008);
      const risk = stop - bar.c;
      const obstacle = Math.min(e52_15, e52_30);
      const target = obstacle < bar.c - risk * 1.5 ? Math.max(obstacle, bar.c - risk * 2.5) : bar.c - risk * 2.0;
      if (risk > bar.c * 0.0018 && risk < bar.c * 0.02 && (bar.c - obstacle) >= risk * 1.2) {
        candidate = {
          model: 'Model_A', dir: 'SHORT', stop, target, obstacle,
          reason: `5m单间顶背离 + 15m${s15InterBear ? '单间' : '单内'}顶背离 + 5m实体破前低 ${lastSwingL.price}`,
          swingPrice: lastSwingL.price, swingTime: toBjtStr(lastSwingL.time)
        };
      }
    }

    // 2) Model_EMA52: Trend-following 15m EMA52 pullback + 5m exhaustion + 5m CHoCH
    if (!candidate) {
      const htfBear = c1h < e52_1h && c4h < e52_4h;
      const htfBull = c1h > e52_1h && c4h > e52_4h;
      const recent15High = Math.max(b15[i15].h, b15[i15 - 1].h, b15[i15 - 2].h);
      const recent15Low = Math.min(b15[i15].l, b15[i15 - 1].l, b15[i15 - 2].l);
      const near15Ema52FromBelow = recent15High >= e52_15 * 0.995 && c15 <= e52_15 * 1.003;
      const near15Ema52FromAbove = recent15Low <= e52_15 * 1.005 && c15 >= e52_15 * 0.997;

      if (bearChoch && htfBear && near15Ema52FromBelow && (s5IntraBear || s5InterBear)) {
        const recent5H = Math.max(...b5.slice(i - 12, i + 1).map(x => x.h));
        const stop = recent5H * (1 + 0.0008);
        const risk = stop - bar.c;
        const recent15SwingL = Math.min(...b15.slice(i15 - 24, i15 + 1).map(x => x.l));
        const obstacle = recent15SwingL;
        const target = bar.c - risk * 2.0;
        if (risk > bar.c * 0.0018 && risk < bar.c * 0.018 && (bar.c - obstacle) >= risk * 1.4) {
          candidate = {
            model: 'Model_EMA52', dir: 'SHORT', stop, target, obstacle,
            reason: `4h/1h空头背景 + 15m反抽EMA52(${e52_15.toFixed(1)})受阻 + 5m${s5InterBear ? '单间' : '单内'}顶背离破低 ${lastSwingL.price}`,
            swingPrice: lastSwingL.price, swingTime: toBjtStr(lastSwingL.time)
          };
        }
      } else if (bullChoch && htfBull && near15Ema52FromAbove && (s5IntraBull || s5InterBull)) {
        const recent5L = Math.min(...b5.slice(i - 12, i + 1).map(x => x.l));
        const stop = recent5L * (1 - 0.0008);
        const risk = bar.c - stop;
        const recent15SwingH = Math.max(...b15.slice(i15 - 24, i15 + 1).map(x => x.h));
        const obstacle = recent15SwingH;
        const target = bar.c + risk * 2.0;
        if (risk > bar.c * 0.0018 && risk < bar.c * 0.018 && (obstacle - bar.c) >= risk * 1.4) {
          candidate = {
            model: 'Model_EMA52', dir: 'LONG', stop, target, obstacle,
            reason: `4h/1h多头背景 + 15m回踩EMA52(${e52_15.toFixed(1)})承接 + 5m${s5InterBull ? '单间' : '单内'}底背离破高 ${lastSwingH.price}`,
            swingPrice: lastSwingH.price, swingTime: toBjtStr(lastSwingH.time)
          };
        }
      }
    }

    // 3) Model_B: Counter-trend bounce experiment (5m intra-only + 15m zero-return need, no 5m inter / no 15m div)
    if (!candidate) {
      if (bullChoch && c1h < e52_1h && s5IntraBull && !s5InterBull && !s15IntraBull && !s15InterBull && s15.zeroReturnBull) {
        const recent5L = Math.min(...b5.slice(i - 12, i + 1).map(x => x.l));
        const stop = recent5L * (1 - 0.0008);
        const risk = bar.c - stop;
        const target30_1h = Math.max(e52_30, e52_1h);
        const obstacle = e52_15;
        if (risk > bar.c * 0.0018 && risk < bar.c * 0.018 && (target30_1h - bar.c) >= risk * 2.0) {
          candidate = {
            model: 'Model_B', dir: 'LONG', stop, target: Math.min(target30_1h, bar.c + risk * 2.5), obstacle,
            reason: `B类实验: 1h空头背景 + 5m仅单内底背离 + 15m归零需求 + 破内部高点 ${lastSwingH.price} (看30m/1h EMA52)`,
            swingPrice: lastSwingH.price, swingTime: toBjtStr(lastSwingH.time)
          };
        }
      }
    }

    if (candidate) {
      const entryPrice = candidate.dir === 'LONG'
        ? bar.c * (1 + SLIPPAGE_PER_SIDE)
        : bar.c * (1 - SLIPPAGE_PER_SIDE);
      openTrade = {
        id: trades.length + 1,
        day,
        model: candidate.model,
        dir: candidate.dir,
        entryIdx: i,
        entryTime: bar.closeTime,
        entryTimeStr: toBjtStr(bar.closeTime),
        entryPrice: Number(entryPrice.toFixed(1)),
        stopPrice: Number(candidate.stop.toFixed(1)),
        targetPrice: Number(candidate.target.toFixed(1)),
        obstaclePrice: Number(candidate.obstacle.toFixed(1)),
        swingPrice: candidate.swingPrice,
        swingTime: candidate.swingTime,
        reason: candidate.reason,
        mfeR: 0,
        maeR: 0
      };
      dailyCounts[day] = todayTrades + 1;
    }
  }

  function closeTrade(tr, rawExit, exitTime, exitReason, idx) {
    const exitPrice = tr.dir === 'LONG'
      ? rawExit * (1 - SLIPPAGE_PER_SIDE)
      : rawExit * (1 + SLIPPAGE_PER_SIDE);
    const riskDist = Math.abs(tr.entryPrice - tr.stopPrice);
    const grossPnlPerUnit = tr.dir === 'LONG' ? (exitPrice - tr.entryPrice) : (tr.entryPrice - exitPrice);
    const feePerUnit = (tr.entryPrice + exitPrice) * FEE_PER_SIDE;
    const netPnlPerUnit = grossPnlPerUnit - feePerUnit;
    tr.exitPrice = Number(exitPrice.toFixed(1));
    tr.exitTime = exitTime;
    tr.exitTimeStr = toBjtStr(exitTime);
    tr.exitReason = exitReason;
    tr.grossR = Number((grossPnlPerUnit / riskDist).toFixed(3));
    tr.netR = Number((netPnlPerUnit / riskDist).toFixed(3));
    tr.mfeR = Number(tr.mfeR.toFixed(2));
    tr.maeR = Number(tr.maeR.toFixed(2));
    trades.push(tr);
    openTrade = null;
    cooldownUntil = idx + 6; // 30-min cooldown after close
  }

  // If still open at end of dataset, mark-to-market close for backtest stats
  if (openTrade) {
    const lastB = b5[b5.length - 1];
    closeTrade(openTrade, lastB.c, lastB.closeTime, 'END_OF_DATA', b5.length - 1);
  }

  const totalDays = allDays.size;
  const zeroTradeDays = [...allDays].filter(d => !(dailyCounts[d] > 0)).length;

  const byModel = {
    ALL: summarizeModel(trades),
    Model_A: summarizeModel(trades.filter(t => t.model === 'Model_A')),
    Model_EMA52: summarizeModel(trades.filter(t => t.model === 'Model_EMA52')),
    Model_B: summarizeModel(trades.filter(t => t.model === 'Model_B'))
  };

  const curve1pct = simulateCurve(trades, 0.01);
  const curve2pct = simulateCurve(trades, 0.02);
  const curve5pct = simulateCurve(trades, 0.05);

  const backtestResult = {
    generatedAt: toBjtStr(raw.serverTime),
    venue: raw.venue,
    symbol: raw.symbol,
    periodStart: toBjtStr(b5[120].openTime),
    periodEnd: toBjtStr(b5[b5.length - 1].closeTime),
    totalDays,
    zeroTradeDays,
    activeTradeDays: totalDays - zeroTradeDays,
    costModel: { feePerSide: FEE_PER_SIDE, slippagePerSide: SLIPPAGE_PER_SIDE, roundTripPct: '0.14%' },
    byModel,
    curves: { risk1pct: curve1pct, risk2pct: curve2pct, risk5pct: curve5pct },
    trades
  };

  fs.writeFileSync(path.join(DATA_DIR, 'backtest_result.json'), JSON.stringify(backtestResult, null, 2));

  // Build / Update Live 10,000 USDT Paper Trading Ledger (current live scan)
  const lastI = b5.length - 1;
  const l15 = map15[lastI], l30 = map30[lastI], l1h = map1h[lastI], l4h = map4h[lastI];
  const ls5 = km5[lastI], ls15 = km15[l15];
  const livePrice = raw.livePrice;

  // Evaluate current live maturity (0-3)
  let liveMaturity = 0;
  let liveBias = '震荡观望';
  let liveNote = '当前未出现 3 级可执行信号，严格按纪律空仓等待。';
  const c1hNow = b1h[l1h].c, e52_1hNow = ind1h.ema52[l1h];
  const c4hNow = b4h[l4h].c, e52_4hNow = ind4h.ema52[l4h];
  const c15Now = b15[l15].c, e52_15Now = ind15.ema52[l15];

  if (c1hNow < e52_1hNow && c4hNow < e52_4hNow) liveBias = '4h/1h 空头排列';
  else if (c1hNow > e52_1hNow && c4hNow > e52_4hNow) liveBias = '4h/1h 多头排列';
  else liveBias = '4h/1h 均线分歧震荡';

  if (ls5.interBull || ls5.interBear || ls15.intraBull || ls15.intraBear || ls15.interBull || ls15.interBear) {
    liveMaturity = 1;
    liveNote = '监测到 5m/15m 局部背离形态，但 5m 尚未出现实体收盘 CHoCH + 跟进确认，维持 1 级观察、空仓等待。';
  }

  const ledgerPath = path.join(DATA_DIR, 'paper_ledger.json');
  let ledger = fs.existsSync(ledgerPath)
    ? JSON.parse(fs.readFileSync(ledgerPath, 'utf8'))
    : {
        createdAt: toBjtStr(raw.serverTime),
        initialEquity: INITIAL_EQUITY,
        equity1pct: INITIAL_EQUITY,
        equity5pct: INITIAL_EQUITY,
        openPosition: null,
        closedTrades: [],
        scanLogs: []
      };

  ledger.lastScan = {
    timeBjt: toBjtStr(raw.serverTime),
    livePrice,
    maturity: liveMaturity,
    bias: liveBias,
    note: liveNote,
    snapshot: {
      '4h': { c: c4hNow, ema52: Number(e52_4hNow.toFixed(1)), dif: Number(ind4h.dif[l4h].toFixed(1)), dea: Number(ind4h.dea[l4h].toFixed(1)) },
      '1h': { c: c1hNow, ema52: Number(e52_1hNow.toFixed(1)), dif: Number(ind1h.dif[l1h].toFixed(1)), dea: Number(ind1h.dea[l1h].toFixed(1)) },
      '15m': { c: c15Now, ema52: Number(e52_15Now.toFixed(1)), dif: Number(ind15.dif[l15].toFixed(1)), dea: Number(ind15.dea[l15].toFixed(1)), intraBull: ls15.intraBull, interBull: ls15.interBull, intraBear: ls15.intraBear, interBear: ls15.interBear },
      '5m': { c: b5[lastI].c, ema52: Number(ind5.ema52[lastI].toFixed(1)), dif: Number(ind5.dif[lastI].toFixed(1)), dea: Number(ind5.dea[lastI].toFixed(1)), intraBull: ls5.intraBull, interBull: ls5.interBull, intraBear: ls5.intraBear, interBear: ls5.interBear, swingH: lastSwingH?.price, swingL: lastSwingL?.price }
    }
  };
  ledger.scanLogs.unshift({
    timeBjt: toBjtStr(raw.serverTime),
    livePrice,
    maturity: liveMaturity,
    action: 'NO_TRADE (空仓观望)',
    note: liveNote
  });
  ledger.scanLogs = ledger.scanLogs.slice(0, 50);

  fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));

  console.log('=== BACKTEST SUMMARY (31 DAYS, ZERO-LOOKAHEAD, 0.14% ROUND-TRIP COST) ===');
  console.log(`Period: ${backtestResult.periodStart} .. ${backtestResult.periodEnd} (${totalDays} days | Active: ${totalDays - zeroTradeDays}d | Empty 0-trade days: ${zeroTradeDays}d)`);
  console.log('ALL        :', JSON.stringify(byModel.ALL));
  console.log('Model_A    :', JSON.stringify(byModel.Model_A));
  console.log('Model_EMA52:', JSON.stringify(byModel.Model_EMA52));
  console.log('Model_B    :', JSON.stringify(byModel.Model_B));
  console.log('1% Risk Curve:', JSON.stringify({ finalEquity: curve1pct.finalEquity, returnPct: curve1pct.returnPct, maxDD: curve1pct.maxDrawdownPct, maxLossStreak: curve1pct.maxLossStreak }));
  console.log('2% Risk Curve:', JSON.stringify({ finalEquity: curve2pct.finalEquity, returnPct: curve2pct.returnPct, maxDD: curve2pct.maxDrawdownPct, maxLossStreak: curve2pct.maxLossStreak }));
  console.log('5% Risk Curve:', JSON.stringify({ finalEquity: curve5pct.finalEquity, returnPct: curve5pct.returnPct, maxDD: curve5pct.maxDrawdownPct, maxLossStreak: curve5pct.maxLossStreak }));
  console.log('Live Scan  :', JSON.stringify(ledger.lastScan));
}

main();
