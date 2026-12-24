import fs from 'node:fs';
import path from 'node:path';

const WORK_DIR = 'c:/Users/32595/.local/shared-recall/demo/btc-paper-workbench';
const DATA_DIR = path.join(WORK_DIR, 'data');

const COST_PER_SIDE = 0.0007; // 0.14% round-trip
const INITIAL_EQUITY = 10000;

function toBjtStr(ms) { return new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' '); }
function toBjtDay(ms) { return new Date(ms + 8 * 3600000).toISOString().slice(0, 10); }

function calcEMA(vals, period) {
  const k = 2 / (period + 1), out = new Float64Array(vals.length);
  let ema = vals[0]; out[0] = ema;
  for (let i = 1; i < vals.length; i++) { ema = (vals[i] - ema) * k + ema; out[i] = ema; }
  return out;
}
function calcIndicators(bars) {
  const cl = bars.map(b => b.c);
  const ema12 = calcEMA(cl, 12), ema26 = calcEMA(cl, 26);
  const ema24 = calcEMA(cl, 24), ema52 = calcEMA(cl, 52), ema60 = calcEMA(cl, 60);
  const dif = new Float64Array(cl.length);
  for (let i = 0; i < cl.length; i++) dif[i] = ema12[i] - ema26[i];
  const dea = calcEMA(dif, 9), macd = new Float64Array(cl.length);
  for (let i = 0; i < cl.length; i++) macd[i] = 2 * (dif[i] - dea[i]);
  return { ema24, ema52, ema60, dif, dea, macd };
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
      const fav = pos.dir === 'LONG' ? (b.h - pos.entry) / pos.risk : (pos.entry - b.l) / pos.risk;
      const adv = pos.dir === 'LONG' ? (pos.entry - b.l) / pos.risk : (b.h - pos.entry) / pos.risk;
      if (fav > pos.mfeR) pos.mfeR = fav;
      if (adv > pos.maeR) pos.maeR = adv;
      if (pos.dir === 'LONG') {
        if (b.l <= pos.stop) { exitPx = pos.stop; reason = 'STOP_LOSS'; }
        else if (b.c < ind.ema52[i] && i - pos.entryIdx >= 3) { exitPx = b.c; reason = 'TRAIL_EMA52'; }
        else if (i - pos.entryIdx >= cfg.maxBars) { exitPx = b.c; reason = 'TIME'; }
      } else {
        if (b.h >= pos.stop) { exitPx = pos.stop; reason = 'STOP_LOSS'; }
        else if (b.c > ind.ema52[i] && i - pos.entryIdx >= 3) { exitPx = b.c; reason = 'TRAIL_EMA52'; }
        else if (i - pos.entryIdx >= cfg.maxBars) { exitPx = b.c; reason = 'TIME'; }
      }
      if (exitPx !== null) {
        const gross = pos.dir === 'LONG' ? (exitPx - pos.entry) : (pos.entry - exitPx);
        const netR = (gross - (pos.entry + exitPx) * COST_PER_SIDE) / pos.risk;
        const stopPct = pos.risk / pos.entry;
        trades.push({
          track: trackId,
          riskWeight: cfg.riskWeight,
          dir: pos.dir,
          entryTime: pos.entryTime,
          entryTimeStr: toBjtStr(pos.entryTime),
          exitTime: b.closeTime,
          exitTimeStr: toBjtStr(b.closeTime),
          entryPrice: Number(pos.entry.toFixed(1)),
          stopPrice: Number(pos.stop.toFixed(1)),
          exitPrice: Number(exitPx.toFixed(1)),
          stopPct: Number((stopPct * 100).toFixed(2)),
          netR: Number(netR.toFixed(3)),
          mfeR: Number(pos.mfeR.toFixed(2)),
          maeR: Number(pos.maeR.toFixed(2)),
          exitReason: reason,
          reason: pos.reason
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
      const stop = Math.min(...bars.slice(i - 8, i + 1).map(x => x.l)) * 0.9985;
      sig = { dir: 'LONG', stop, reason: `${trackId}顺势BOS破高 ${swH.price} + EMA52 + K动` };
    } else if (bear && b.c < swL.price && p.c >= swL.price && b.c < ind.ema52[i] && ind.dif[i] < ind.dea[i]) {
      const stop = Math.max(...bars.slice(i - 8, i + 1).map(x => x.h)) * 1.0015;
      sig = { dir: 'SHORT', stop, reason: `${trackId}顺势BOS破低 ${swL.price} + EMA52 + K动` };
    }
    if (sig) {
      const entry = b.c, risk = Math.abs(entry - sig.stop);
      if (risk > entry * cfg.minStop && risk < entry * cfg.maxStop) {
        pos = { dir: sig.dir, entry, stop: sig.stop, risk, entryIdx: i, entryTime: b.closeTime, mfeR: 0, maeR: 0, reason: sig.reason };
      }
    }
  }
  const lastB = bars[bars.length - 1];
  const livePos = pos ? {
    track: trackId,
    riskWeight: cfg.riskWeight,
    dir: pos.dir,
    entryTimeStr: toBjtStr(pos.entryTime),
    entryPrice: Number(pos.entry.toFixed(1)),
    stopPrice: Number(pos.stop.toFixed(1)),
    stopPct: Number(((pos.risk / pos.entry) * 100).toFixed(2)),
    currentPrice: lastB.c,
    unrealizedR: Number((((pos.dir === 'LONG' ? lastB.c - pos.entry : pos.entry - lastB.c) / pos.risk)).toFixed(2)),
    reason: pos.reason
  } : null;
  return { trades, livePos };
}

function summarize(trades) {
  const n = trades.length;
  if (!n) return { count: 0, wins: 0, losses: 0, winRate: 0, totalNetR: 0, weightedR: 0, pf: 0 };
  let w = 0, sumR = 0, wSumR = 0, winR = 0, lossR = 0;
  for (const t of trades) {
    sumR += t.netR;
    wSumR += t.netR * t.riskWeight;
    if (t.netR > 0) { w++; winR += t.netR * t.riskWeight; } else lossR += Math.abs(t.netR * t.riskWeight);
  }
  return {
    count: n, wins: w, losses: n - w,
    winRate: Number(((w / n) * 100).toFixed(1)),
    totalNetR: Number(sumR.toFixed(2)),
    weightedR: Number(wSumR.toFixed(2)),
    pf: lossR > 0 ? Number((winR / lossR).toFixed(2)) : 99
  };
}

function simPortfolio(trades, baseRiskPct) {
  const sorted = trades.slice().sort((a, b) => a.exitTime - b.exitTime);
  let eq = INITIAL_EQUITY, pk = INITIAL_EQUITY, maxDD = 0;
  const curve = [{ time: sorted[0]?.entryTime || Date.now(), equity: INITIAL_EQUITY }];
  const enriched = [];
  for (const t of sorted) {
    const tradeRiskPct = baseRiskPct * t.riskWeight;
    const riskUsd = eq * tradeRiskPct;
    const notionalUsd = riskUsd / (t.stopPct / 100);
    const effLev = notionalUsd / eq;
    const btcQty = notionalUsd / t.entryPrice;
    eq += riskUsd * t.netR;
    if (eq > pk) pk = eq;
    const dd = (pk - eq) / pk; if (dd > maxDD) maxDD = dd;
    curve.push({ time: t.exitTime, equity: Number(eq.toFixed(2)) });
    enriched.push({
      ...t,
      riskUsd: Number(riskUsd.toFixed(1)),
      notionalUsd: Number(notionalUsd.toFixed(0)),
      btcQty: Number(btcQty.toFixed(4)),
      effLev: Number(effLev.toFixed(2))
    });
  }
  return {
    baseRiskPct,
    finalEquity: Number(eq.toFixed(2)),
    returnPct: Number((((eq - INITIAL_EQUITY) / INITIAL_EQUITY) * 100).toFixed(2)),
    maxDrawdownPct: Number((maxDD * 100).toFixed(2)),
    curve,
    enriched
  };
}

function main() {
  const raw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'klines_540d.json'), 'utf8'));
  const b30 = raw.klines['30m'].filter(b => b.closed);
  const b1h = raw.klines['1h'].filter(b => b.closed);
  const b4h = raw.klines['4h'].filter(b => b.closed);
  const i30 = calcIndicators(b30), i1h = calcIndicators(b1h), i4h = calcIndicators(b4h);
  const m1h_4h = alignHTF(b1h, b4h), m30_1h = alignHTF(b30, b1h), m30_4h = alignHTF(b30, b4h);

  const r1h = runTrack('1h长轨', b1h, i1h, (i) => {
    const h4 = m1h_4h[i]; if (h4 < 60) return { bull: false, bear: false };
    return { bull: b4h[h4].c > i4h.ema52[h4], bear: b4h[h4].c < i4h.ema52[h4] };
  }, { maxBars: 168, minStop: 0.004, maxStop: 0.06, riskWeight: 1.0 });

  const r30 = runTrack('30m短轨', b30, i30, (i) => {
    const h1 = m30_1h[i], h4 = m30_4h[i]; if (h1 < 60 || h4 < 60) return { bull: false, bear: false };
    return {
      bull: b4h[h4].c > i4h.ema52[h4] && b1h[h1].c > i1h.ema52[h1],
      bear: b4h[h4].c < i4h.ema52[h4] && b1h[h1].c < i1h.ema52[h1]
    };
  }, { maxBars: 200, minStop: 0.005, maxStop: 0.05, riskWeight: 0.5 });

  const allTrades = [...r1h.trades, ...r30.trades].sort((a, b) => a.exitTime - b.exitTime);
  const t0 = b1h[80].openTime, tEnd = b1h[b1h.length - 1].closeTime;
  const e1End = t0 + Math.floor((tEnd - t0) / 3);
  const e2End = t0 + Math.floor((tEnd - t0) * 2 / 3);

  const p1 = simPortfolio(allTrades, 0.01);  // 1h=1%, 30m=0.5%
  const p15 = simPortfolio(allTrades, 0.015); // 1h=1.5%, 30m=0.75%
  const p2 = simPortfolio(allTrades, 0.02);  // 1h=2%, 30m=1%
  const p1hOnly = simPortfolio(r1h.trades, 0.01);

  const result = {
    version: 'v2.1 双轨并行版',
    strategyName: '长级别 1h 主轨 (1.0×风险) + 中短级别 30m 辅轨 (0.5×风险)',
    generatedAt: toBjtStr(Date.now()),
    range: `${toBjtStr(t0)} .. ${toBjtStr(tEnd)}`,
    eraLabels: {
      era1: `${toBjtDay(t0)} ~ ${toBjtDay(e1End)}`,
      era2: `${toBjtDay(e1End)} ~ ${toBjtDay(e2End)}`,
      era3: `${toBjtDay(e2End)} ~ ${toBjtDay(tEnd)}`
    },
    overall: summarize(allTrades),
    track1h: summarize(r1h.trades),
    track30m: summarize(r30.trades),
    eras: {
      era1: summarize(allTrades.filter(t => t.entryTime < e1End)),
      era2: summarize(allTrades.filter(t => t.entryTime >= e1End && t.entryTime < e2End)),
      era3: summarize(allTrades.filter(t => t.entryTime >= e2End))
    },
    curves: {
      dual1pct: { finalEquity: p1.finalEquity, returnPct: p1.returnPct, maxDrawdownPct: p1.maxDrawdownPct, curve: p1.curve },
      dual15pct: { finalEquity: p15.finalEquity, returnPct: p15.returnPct, maxDrawdownPct: p15.maxDrawdownPct, curve: p15.curve },
      dual2pct: { finalEquity: p2.finalEquity, returnPct: p2.returnPct, maxDrawdownPct: p2.maxDrawdownPct, curve: p2.curve },
      only1h1pct: { finalEquity: p1hOnly.finalEquity, returnPct: p1hOnly.returnPct, maxDrawdownPct: p1hOnly.maxDrawdownPct, curve: p1hOnly.curve }
    },
    livePositions: [r1h.livePos, r30.livePos].filter(Boolean),
    latestPrice: b30[b30.length - 1].c,
    scanTimeBjt: toBjtStr(b30[b30.length - 1].closeTime),
    recentTrades: p1.enriched.slice(-40).reverse()
  };

  fs.writeFileSync(path.join(DATA_DIR, 'backtest_v2_result.json'), JSON.stringify(result, null, 2));
  console.log(`v2.1 Dual-Track Done: ${result.overall.count} trades (${(result.overall.count/540).toFixed(2)}/day) | wNetR +${result.overall.weightedR}R | 1%/0.5%: ${p1.finalEquity}U (DD ${p1.maxDrawdownPct}%) | 2%/1%: ${p2.finalEquity}U (DD ${p2.maxDrawdownPct}%)`);
}

main();
