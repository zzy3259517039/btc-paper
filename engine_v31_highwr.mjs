import fs from 'node:fs';
import path from 'node:path';

const WORK_DIR = 'c:/Users/32595/.local/shared-recall/demo/btc-paper-workbench';
const DATA_DIR = path.join(WORK_DIR, 'data');

const COST_PER_SIDE = 0.0007;        // 0.14% round-trip
const STRESS_COST_PER_SIDE = 0.0010; // 0.20% stress test
const INITIAL_EQUITY = 10000;

function toBjtStr(ms) { return new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' '); }
function toBjtDay(ms) { return new Date(ms + 8 * 3600000).toISOString().slice(0, 10); }

function synth2h(srcBars) {
  const out = [], msPeriod = 2 * 3600000;
  let cur = null;
  for (const b of srcBars) {
    const bucket = Math.floor(b.openTime / msPeriod) * msPeriod;
    if (!cur || cur.openTime !== bucket) {
      if (cur && cur.count === 2) out.push(cur);
      cur = { openTime: bucket, closeTime: b.closeTime, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0, closed: true, count: 1 };
    } else {
      cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; cur.v += (b.v || 0); cur.closeTime = b.closeTime; cur.count++;
    }
  }
  if (cur && cur.count === 2) out.push(cur);
  return out;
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

function calcIndicators(bars) {
  const cl = bars.map(b => b.c);
  const ema12 = calcEMA(cl, 12), ema26 = calcEMA(cl, 26);
  const ema24 = calcEMA(cl, 24), ema52 = calcEMA(cl, 52), ema60 = calcEMA(cl, 60);
  const dif = new Float64Array(cl.length);
  for (let i = 0; i < cl.length; i++) dif[i] = ema12[i] - ema26[i];
  const dea = calcEMA(dif, 9), atr = calcATR(bars, 14);
  return { ema24, ema52, ema60, dif, dea, atr };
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

function runTrack(trackId, bars, ind, htfChecks, cfg) {
  const sw = buildCausalSwings(bars, 2);
  const trades = [];
  let pos = null, cd = -1;
  for (let i = 80; i < bars.length; i++) {
    const b = bars[i], p = bars[i - 1];
    if (pos) {
      let exitPx = null, reason = null;
      const fav = pos.dir === 'LONG' ? (b.h - pos.entry) / pos.initRisk : (pos.entry - b.l) / pos.initRisk;
      const stopHit = pos.dir === 'LONG' ? (b.l <= pos.stop) : (b.h >= pos.stop);
      if (stopHit) {
        exitPx = pos.stop; reason = pos.partialTaken ? 'PARTIAL_0.8R+SL' : 'STOP_LOSS';
      } else {
        if (!pos.partialTaken && fav >= cfg.partialAtR) {
          pos.partialTaken = true;
          pos.partialPx = pos.dir === 'LONG' ? pos.entry + cfg.partialAtR * pos.initRisk : pos.entry - cfg.partialAtR * pos.initRisk;
        }
        const trailLine = cfg.trail === 'ema60' ? ind.ema60[i] : ind.ema52[i];
        const trailName = cfg.trail === 'ema60' ? 'TRAIL_EMA60' : 'TRAIL_EMA52';
        if (pos.dir === 'LONG') {
          if (b.c < trailLine && i - pos.entryIdx >= 3) { exitPx = b.c; reason = pos.partialTaken ? `PARTIAL_0.8R+${trailName}` : trailName; }
          else if (i - pos.entryIdx >= cfg.maxBars) { exitPx = b.c; reason = 'TIME'; }
        } else {
          if (b.c > trailLine && i - pos.entryIdx >= 3) { exitPx = b.c; reason = pos.partialTaken ? `PARTIAL_0.8R+${trailName}` : trailName; }
          else if (i - pos.entryIdx >= cfg.maxBars) { exitPx = b.c; reason = 'TIME'; }
        }
      }
      if (exitPx !== null) {
        const calcR = (cSide) => {
          if (pos.partialTaken) {
            const g1 = pos.dir === 'LONG' ? (pos.partialPx - pos.entry) : (pos.entry - pos.partialPx);
            const r1 = (g1 - (pos.entry + pos.partialPx) * cSide) / pos.initRisk;
            const g2 = pos.dir === 'LONG' ? (exitPx - pos.entry) : (pos.entry - exitPx);
            const r2 = (g2 - (pos.entry + exitPx) * cSide) / pos.initRisk;
            return cfg.partialFrac * r1 + (1 - cfg.partialFrac) * r2;
          }
          const g = pos.dir === 'LONG' ? (exitPx - pos.entry) : (pos.entry - exitPx);
          return (g - (pos.entry + exitPx) * cSide) / pos.initRisk;
        };
        trades.push({
          track: trackId, riskWeight: cfg.riskWeight, dir: pos.dir,
          entryTime: pos.entryTime, entryTimeStr: toBjtStr(pos.entryTime),
          exitTime: b.closeTime, exitTimeStr: toBjtStr(b.closeTime),
          entryPrice: Number(pos.entry.toFixed(1)), stopPrice: Number(pos.stop.toFixed(1)),
          exitPrice: Number(exitPx.toFixed(1)), stopPct: Number(((pos.initRisk / pos.entry) * 100).toFixed(2)),
          netR: Number(calcR(COST_PER_SIDE).toFixed(3)), stressNetR: Number(calcR(STRESS_COST_PER_SIDE).toFixed(3)),
          exitReason: reason, reason: pos.reason
        });
        pos = null; cd = i + 2;
      }
      continue;
    }
    if (i < cd) continue;
    const swH = sw.swingH[i], swL = sw.swingL[i];
    if (!swH || !swL) continue;
    const { bull, bear } = htfChecks(i);
    let sig = null;
    if (bull && b.c > swH.price && p.c <= swH.price && b.c > ind.ema52[i] && ind.dif[i] > ind.dea[i]) {
      if ((!cfg.zeroAxisFilter || ind.dif[i] > 0 || ind.ema24[i] > ind.ema52[i]) && (b.c - ind.ema52[i]) <= 2.5 * ind.atr[i]) {
        const stop = Math.min(...bars.slice(i - cfg.stopLookback, i + 1).map(x => x.l)) * (1 - cfg.stopBuf);
        sig = { dir: 'LONG', stop, reason: `${trackId}顺势BOS破高 ${swH.price} + 防追高` };
      }
    } else if (bear && b.c < swL.price && p.c >= swL.price && b.c < ind.ema52[i] && ind.dif[i] < ind.dea[i]) {
      if ((!cfg.zeroAxisFilter || ind.dif[i] < 0 || ind.ema24[i] < ind.ema52[i]) && (ind.ema52[i] - b.c) <= 2.5 * ind.atr[i]) {
        const stop = Math.max(...bars.slice(i - cfg.stopLookback, i + 1).map(x => x.h)) * (1 + cfg.stopBuf);
        sig = { dir: 'SHORT', stop, reason: `${trackId}顺势BOS破低 ${swL.price} + 防追高` };
      }
    }
    if (sig) {
      const entry = b.c, initRisk = Math.abs(entry - sig.stop);
      if (initRisk > entry * cfg.minStop && initRisk < entry * cfg.maxStop) {
        pos = { dir: sig.dir, entry, stop: sig.stop, initRisk, entryIdx: i, entryTime: b.closeTime, partialTaken: false, partialPx: 0, reason: sig.reason };
      }
    }
  }
  const lastB = bars[bars.length - 1];
  const livePos = pos ? {
    track: trackId, riskWeight: cfg.riskWeight, dir: pos.dir,
    entryTimeStr: toBjtStr(pos.entryTime), entryPrice: Number(pos.entry.toFixed(1)),
    stopPrice: Number(pos.stop.toFixed(1)), stopPct: Number(((pos.initRisk / pos.entry) * 100).toFixed(2)),
    currentPrice: lastB.c, partialTaken: pos.partialTaken,
    unrealizedR: Number((((pos.dir === 'LONG' ? lastB.c - pos.entry : pos.entry - lastB.c) / pos.initRisk)).toFixed(2)),
    reason: pos.reason
  } : null;
  return { trades, livePos };
}

function summarize(trades) {
  const n = trades.length;
  if (!n) return { count: 0, wins: 0, losses: 0, winRate: 0, maxConsecLoss: 0, totalNetR: 0, weightedR: 0, stressWeightedR: 0, pf: 0 };
  let w = 0, sumR = 0, wSumR = 0, swSumR = 0, winR = 0, lossR = 0, maxL = 0, curL = 0;
  for (const t of trades) {
    sumR += t.netR; wSumR += t.netR * t.riskWeight; swSumR += t.stressNetR * t.riskWeight;
    if (t.netR > 0) { w++; winR += t.netR * t.riskWeight; curL = 0; }
    else { lossR += Math.abs(t.netR * t.riskWeight); curL++; if (curL > maxL) maxL = curL; }
  }
  return {
    count: n, wins: w, losses: n - w,
    winRate: Number(((w / n) * 100).toFixed(1)),
    maxConsecLoss: maxL,
    totalNetR: Number(sumR.toFixed(2)),
    weightedR: Number(wSumR.toFixed(2)),
    stressWeightedR: Number(swSumR.toFixed(2)),
    pf: lossR > 0 ? Number((winR / lossR).toFixed(2)) : 99
  };
}

function simPortfolio(trades, baseRiskPct, useStress = false) {
  const events = [];
  trades.forEach((t, id) => {
    events.push({ time: t.entryTime, type: 'OPEN', id, t });
    events.push({ time: t.exitTime, type: 'CLOSE', id, t });
  });
  events.sort((a, b) => a.time - b.time || (a.type === 'CLOSE' ? -1 : 1));
  let eq = INITIAL_EQUITY, pk = INITIAL_EQUITY, maxDD = 0, sumLev = 0, maxLev = 0;
  const openMap = new Map();
  const curve = [{ time: events[0]?.time || Date.now(), equity: INITIAL_EQUITY }];
  const enriched = [];
  for (const e of events) {
    if (e.type === 'OPEN') {
      const t = e.t, riskUsd = eq * (baseRiskPct * t.riskWeight);
      const notionalUsd = riskUsd / (t.stopPct / 100), effLev = notionalUsd / eq, btcQty = notionalUsd / t.entryPrice;
      if (effLev > maxLev) maxLev = effLev; sumLev += effLev;
      openMap.set(e.id, { riskUsd, notionalUsd, effLev, btcQty });
    } else {
      const t = e.t, sz = openMap.get(e.id); if (!sz) continue; openMap.delete(e.id);
      eq += sz.riskUsd * (useStress ? t.stressNetR : t.netR);
      if (eq > pk) pk = eq;
      const dd = (pk - eq) / pk; if (dd > maxDD) maxDD = dd;
      curve.push({ time: t.exitTime, equity: Number(eq.toFixed(2)) });
      enriched.push({ ...t, riskUsd: Number(sz.riskUsd.toFixed(1)), notionalUsd: Number(sz.notionalUsd.toFixed(0)), btcQty: Number(sz.btcQty.toFixed(4)), effLev: Number(sz.effLev.toFixed(2)) });
    }
  }
  return {
    baseRiskPct, finalEquity: Number(eq.toFixed(2)),
    returnPct: Number((((eq - INITIAL_EQUITY) / INITIAL_EQUITY) * 100).toFixed(2)),
    maxDrawdownPct: Number((maxDD * 100).toFixed(2)),
    avgLev: Number((sumLev / Math.max(1, trades.length)).toFixed(2)),
    maxLev: Number(maxLev.toFixed(2)),
    curve, enriched
  };
}

function main() {
  const raw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'klines_540d.json'), 'utf8'));
  const b30 = raw.klines['30m'].filter(b => b.closed);
  const b1h = raw.klines['1h'].filter(b => b.closed);
  const b2h = synth2h(b1h);
  const b4h = raw.klines['4h'].filter(b => b.closed);

  const i30 = calcIndicators(b30), i1h = calcIndicators(b1h), i2h = calcIndicators(b2h), i4h = calcIndicators(b4h);
  const m2h_4h = alignHTF(b2h, b4h), m1h_4h = alignHTF(b1h, b4h), m30_1h = alignHTF(b30, b1h), m30_4h = alignHTF(b30, b4h);

  const common = { partialAtR: 0.8, partialFrac: 0.5 };
  const r2h = runTrack('2h波段轨', b2h, i2h, (i) => { const h4 = m2h_4h[i]; return h4 < 60 ? { bull: false, bear: false } : { bull: b4h[h4].c > i4h.ema52[h4], bear: b4h[h4].c < i4h.ema52[h4] }; }, { ...common, maxBars: 120, minStop: 0.005, maxStop: 0.08, stopLookback: 6, stopBuf: 0.002, trail: 'ema52', zeroAxisFilter: false, riskWeight: 1.0 });
  const r1h = runTrack('1h主轨', b1h, i1h, (i) => { const h4 = m1h_4h[i]; return h4 < 60 ? { bull: false, bear: false } : { bull: b4h[h4].c > i4h.ema52[h4], bear: b4h[h4].c < i4h.ema52[h4] }; }, { ...common, maxBars: 168, minStop: 0.004, maxStop: 0.06, stopLookback: 8, stopBuf: 0.0015, trail: 'ema60', zeroAxisFilter: true, riskWeight: 1.0 });
  const r30 = runTrack('30m短轨', b30, i30, (i) => { const h1 = m30_1h[i], h4 = m30_4h[i]; return (h1 < 60 || h4 < 60) ? { bull: false, bear: false } : { bull: b4h[h4].c > i4h.ema52[h4] && b1h[h1].c > i1h.ema52[h1], bear: b4h[h4].c < i4h.ema52[h4] && b1h[h1].c < i1h.ema52[h1] }; }, { ...common, maxBars: 200, minStop: 0.005, maxStop: 0.05, stopLookback: 8, stopBuf: 0.0015, trail: 'ema60', zeroAxisFilter: true, riskWeight: 0.6 });

  const allTrades = [...r2h.trades, ...r1h.trades, ...r30.trades].sort((a, b) => a.exitTime - b.exitTime);
  const t0 = b1h[80].openTime, tEnd = b1h[b1h.length - 1].closeTime;
  const e1End = t0 + Math.floor((tEnd - t0) / 3), e2End = t0 + Math.floor((tEnd - t0) * 2 / 3);

  const p1 = simPortfolio(allTrades, 0.01);
  const p15 = simPortfolio(allTrades, 0.015);
  const p2 = simPortfolio(allTrades, 0.02);
  const p15Stress = simPortfolio(allTrades, 0.015, true);

  const result = {
    version: 'v3.1 高胜率舒适版',
    strategyName: '在 v3.0 三轨基础上 + 防追高 (≤2.5 ATR) + 0.8R 先落袋 50%（保留原止损跟踪大肉）',
    generatedAt: toBjtStr(Date.now()),
    range: `${toBjtStr(t0)} .. ${toBjtStr(tEnd)}`,
    eraLabels: { era1: `${toBjtDay(t0)} ~ ${toBjtDay(e1End)}`, era2: `${toBjtDay(e1End)} ~ ${toBjtDay(e2End)}`, era3: `${toBjtDay(e2End)} ~ ${toBjtDay(tEnd)}` },
    overall: summarize(allTrades),
    track2h: summarize(r2h.trades),
    track1h: summarize(r1h.trades),
    track30m: summarize(r30.trades),
    eras: {
      era1: summarize(allTrades.filter(t => t.entryTime < e1End)),
      era2: summarize(allTrades.filter(t => t.entryTime >= e1End && t.entryTime < e2End)),
      era3: summarize(allTrades.filter(t => t.entryTime >= e2End))
    },
    curves: {
      c10: { finalEquity: p1.finalEquity, returnPct: p1.returnPct, maxDrawdownPct: p1.maxDrawdownPct, avgLev: p1.avgLev, maxLev: p1.maxLev, curve: p1.curve },
      c15: { finalEquity: p15.finalEquity, returnPct: p15.returnPct, maxDrawdownPct: p15.maxDrawdownPct, avgLev: p15.avgLev, maxLev: p15.maxLev, curve: p15.curve },
      c20: { finalEquity: p2.finalEquity, returnPct: p2.returnPct, maxDrawdownPct: p2.maxDrawdownPct, avgLev: p2.avgLev, maxLev: p2.maxLev, curve: p2.curve },
      c15Stress: { finalEquity: p15Stress.finalEquity, returnPct: p15Stress.returnPct, maxDrawdownPct: p15Stress.maxDrawdownPct, curve: p15Stress.curve }
    },
    livePositions: [r2h.livePos, r1h.livePos, r30.livePos].filter(Boolean),
    latestPrice: b30[b30.length - 1].c,
    scanTimeBjt: toBjtStr(b30[b30.length - 1].closeTime),
    recentTrades: p15.enriched.slice(-40).reverse()
  };

  fs.writeFileSync(path.join(DATA_DIR, 'backtest_v31_highwr_result.json'), JSON.stringify(result, null, 2));
  console.log(`v3.1 High-WR Full Result Saved: ${result.overall.count} trades | WR ${result.overall.winRate}% | MaxL ${result.overall.maxConsecLoss} | wNet +${result.overall.weightedR}R | 1.5%: ${p15.finalEquity}U (DD ${p15.maxDrawdownPct}%)`);
}

main();
