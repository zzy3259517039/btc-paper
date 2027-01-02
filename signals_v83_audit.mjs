// Shared signal rules extracted from the frozen v8.3 research model. All inputs are closed bars.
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
function calcTR(bars) {
  const tr = new Float64Array(bars.length);
  for (let i = 0; i < bars.length; i++) {
    tr[i] = i === 0 ? bars[i].h - bars[i].l : Math.max(bars[i].h - bars[i].l, Math.abs(bars[i].h - bars[i - 1].c), Math.abs(bars[i].l - bars[i - 1].c));
  }
  return tr;
}
function calcParkinson(bars, win = 20, baseWin = 100) {
  const n = bars.length, hlSq = new Float64Array(n), inv4ln2 = 1 / (4 * Math.LN2);
  for (let i = 0; i < n; i++) {
    const lr = Math.log(Math.max(1e-9, bars[i].h) / Math.max(1e-9, bars[i].l));
    hlSq[i] = lr * lr * inv4ln2;
  }
  const p = new Float64Array(n);
  let s = 0;
  for (let i = 0; i < n; i++) {
    s += hlSq[i];
    if (i >= win) s -= hlSq[i - win];
    p[i] = Math.sqrt(Math.max(0, s / Math.min(i + 1, win)));
  }
  return { p, base: calcSMA(p, baseWin) };
}
function calcAC1(logRet, win = 30) {
  const n = logRet.length, ac = new Float64Array(n);
  for (let i = win + 1; i < n; i++) {
    let mx = 0, my = 0;
    for (let k = i - win + 1; k <= i; k++) { mx += logRet[k - 1]; my += logRet[k]; }
    mx /= win; my /= win;
    let num = 0, dx = 0, dy = 0;
    for (let k = i - win + 1; k <= i; k++) {
      const a = logRet[k - 1] - mx, b = logRet[k] - my;
      num += a * b; dx += a * a; dy += b * b;
    }
    ac[i] = (dx > 0 && dy > 0) ? num / Math.sqrt(dx * dy) : 0;
  }
  return ac;
}
function calcTDSeq(cl, lag = 4) {
  const n = cl.length, buyCnt = new Int16Array(n), sellCnt = new Int16Array(n);
  for (let i = lag; i < n; i++) {
    buyCnt[i] = cl[i] < cl[i - lag] ? buyCnt[i - 1] + 1 : 0;
    sellCnt[i] = cl[i] > cl[i - lag] ? sellCnt[i - 1] + 1 : 0;
  }
  return { buyCnt, sellCnt };
}
function calcIndicators(bars) {
  const n = bars.length, cl = bars.map(b => b.c), vol = bars.map(b => b.v || 0);
  const ema12 = calcEMA(cl, 12), ema20 = calcEMA(cl, 20), ema26 = calcEMA(cl, 26);
  const ema24 = calcEMA(cl, 24), ema52 = calcEMA(cl, 52), ema60 = calcEMA(cl, 60);
  const dif = new Float64Array(n);
  for (let i = 0; i < n; i++) dif[i] = ema12[i] - ema26[i];
  const dea = calcEMA(dif, 9), macd = new Float64Array(n);
  for (let i = 0; i < n; i++) macd[i] = 2 * (dif[i] - dea[i]);
  const tr = calcTR(bars);
  const atr14 = calcEMA(tr, 14);
  const park = calcParkinson(bars, 20, 100);
  const logRet = new Float64Array(n);
  for (let i = 1; i < n; i++) logRet[i] = Math.log(cl[i] / Math.max(1e-9, cl[i - 1]));
  const ac1 = calcAC1(logRet, 30);
  const td = calcTDSeq(cl, 4);
  const sma20 = calcSMA(cl, 20), sma200 = calcSMA(cl, 200);
  const sd20 = new Float64Array(n), squeeze = new Uint8Array(n);
  for (let i = 20; i < n; i++) {
    let sumSq = 0;
    for (let k = i - 19; k <= i; k++) { const d = cl[k] - sma20[i]; sumSq += d * d; }
    const sd = Math.sqrt(sumSq / 20);
    sd20[i] = sd;
    if (2.0 * sd < 1.5 * atr14[i]) squeeze[i] = 1;
  }
  const er14 = new Float64Array(n);
  for (let i = 14; i < n; i++) {
    const net = Math.abs(cl[i] - cl[i - 14]);
    let pathSum = 0;
    for (let k = i - 13; k <= i; k++) pathSum += Math.abs(cl[k] - cl[k - 1]);
    er14[i] = pathSum > 0 ? net / pathSum : 0;
  }
  const nr7 = new Uint8Array(n);
  for (let i = 6; i < n; i++) {
    const r0 = bars[i].h - bars[i].l;
    let isMin = true;
    for (let k = i - 6; k < i; k++) if (bars[k].h - bars[k].l <= r0) { isMin = false; break; }
    if (isMin) nr7[i] = 1;
  }
  const volMa5 = calcSMA(vol, 5), volMa20 = calcSMA(vol, 20);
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
  return { ema20, ema24, ema52, ema60, dif, dea, macd, atr14, volMa5, volMa20, park, ac1, td, squeeze, er14, nr7, tsmom, pos90, sma20, sma200, sd20 };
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
export function getParkInvVol(ind, i) {
  const vr = ind.park.base[i] > 0 ? ind.park.p[i] / ind.park.base[i] : 1;
  return Math.max(0.75, Math.min(1.25, 1 / Math.max(0.5, vr)));
}
function getPreVolAndChaseMult(b, ind, i) {
  let m = 1.0;
  const r = ind.volMa20[i - 1] > 0 ? ind.volMa5[i - 1] / ind.volMa20[i - 1] : 1;
  if (r < 0.75) m *= 1.12;
  else if (r > 1.30) m *= 0.88;
  const ext = Math.abs(b.c - ind.ema24[i]) / Math.max(1e-9, ind.atr14[i]);
  if (ext > 3.0) m *= 0.75;
  return m;
}
function trend(trackId,bars,ind,sw,htfFn,cfg,i){
    const b = bars[i], p = bars[i - 1];
    const utcDay = new Date(b.closeTime).getUTCDay();
    if (utcDay === 0 || utcDay === 6 || utcDay === 5) return null;
    const swH = sw.swingH[i], swL = sw.swingL[i];
    if (!swH || !swL) return null;
    const { bull, bear, h4High, h4Low, h4EmaBull, h4EmaBear, d1Bull, d1Bear, h4MacdBull, h4MacdBear, d1Tsmom, d1Pos90, d1CloseBias } = htfFn(i);
    const bodyRatio = Math.abs(b.c - b.o) / Math.max(1e-9, b.h - b.l);
    let sweptLow = false, sweptHigh = false;
    for (let k = Math.max(80, i - 6); k <= i; k++) {
      if (sw.swingL[k - 1] && bars[k].l < sw.swingL[k - 1].price && bars[k].c > sw.swingL[k - 1].price) sweptLow = true;
      if (sw.swingH[k - 1] && bars[k].h > sw.swingH[k - 1].price && bars[k].c < sw.swingH[k - 1].price) sweptHigh = true;
    }
    const invVol = getParkInvVol(ind, i);
    const vr = ind.volMa20[i] > 0 ? (b.v || 0) / ind.volMa20[i] : 1;
    const volMult = vr >= 1.5 ? 1.20 : (vr < 0.8 ? 0.80 : 1.0);
    let hadSq = false;
    for (let k = Math.max(20, i - 6); k <= i; k++) if (ind.squeeze[k]) { hadSq = true; break; }
    const sqMult = hadSq ? 1.20 : 0.90;
    const erMult = ind.er14[i] >= 0.45 ? 1.15 : (ind.er14[i] < 0.20 ? 0.80 : 1.0);
    let hasNr7 = false;
    for (let k = Math.max(6, i - 3); k < i; k++) if (ind.nr7[k]) { hasNr7 = true; break; }
    const nrMult = hasNr7 ? 1.15 : 0.95;

    let sig = null;
    if (bull && h4EmaBull && b.c > swH.price && p.c <= swH.price && b.c > ind.ema52[i] && ind.dif[i] > ind.dea[i] && b.c > b.o && ind.macd[i] > ind.macd[i - 1]) {
      if ((!cfg.zeroAxis || ind.dif[i] > 0 || ind.ema24[i] > ind.ema52[i]) && !(h4High > h4Low && (b.c - h4Low) / (h4High - h4Low) > 0.78) && (!cfg.d1Gate || d1Bull) && (b.c - ind.ema52[i]) / Math.max(1e-9, ind.atr14[i]) <= 3.5) {
        const stop = Math.min(...bars.slice(i - cfg.stopLookback, i + 1).map(x => x.l)) * (1 - cfg.stopBuf);
        const dif3 = ind.dif[i] > 0 && ind.dif[i - 1] > 0 && ind.dif[i - 2] > 0;
        const tsMult = d1Tsmom >= 0.5 ? 1.15 : (d1Tsmom < -0.2 ? 0.85 : 1.0);
        const ghMult = d1Pos90 >= 0.85 ? 1.15 : (d1Pos90 < 0.40 ? 0.85 : 1.0);
        const pvChase = getPreVolAndChaseMult(b, ind, i);
        const d1BiasM = d1CloseBias === -1 ? 0.75 : 1.0;
        const v6Mult = Number((((dif3 && h4MacdBull) ? 1.3 : ((dif3 || h4MacdBull) ? 1.0 : 0.65)) * (bodyRatio >= 0.5 ? 1.1 : 0.9) * (sweptLow ? 1.2 : 0.95) * invVol * volMult * sqMult * erMult * tsMult * nrMult * ghMult * pvChase * d1BiasM).toFixed(3));
        sig = { dir: 'LONG', stop, v6Mult, reason: `${trackId} v8.3-D1CloseBias八轨总擂主(Park逆波${invVol.toFixed(2)}x·量能${volMult}x·1D偏向${d1BiasM}x·综合${v6Mult}x · Mon-Thu)` };
      }
    } else if (bear && h4EmaBear && b.c < swL.price && p.c >= swL.price && b.c < ind.ema52[i] && ind.dif[i] < ind.dea[i] && b.c < b.o && ind.macd[i] < ind.macd[i - 1]) {
      if ((!cfg.zeroAxis || ind.dif[i] < 0 || ind.ema24[i] < ind.ema52[i]) && !(h4High > h4Low && (b.c - h4Low) / (h4High - h4Low) < 0.22) && (!cfg.d1Gate || d1Bear) && (ind.ema52[i] - b.c) / Math.max(1e-9, ind.atr14[i]) <= 3.5) {
        const stop = Math.max(...bars.slice(i - cfg.stopLookback, i + 1).map(x => x.h)) * (1 + cfg.stopBuf);
        const dif3 = ind.dif[i] < 0 && ind.dif[i - 1] < 0 && ind.dif[i - 2] < 0;
        const tsMult = d1Tsmom <= -0.5 ? 1.15 : (d1Tsmom > 0.2 ? 0.85 : 1.0);
        const ghMult = d1Pos90 <= 0.15 ? 1.15 : (d1Pos90 > 0.60 ? 0.85 : 1.0);
        const pvChase = getPreVolAndChaseMult(b, ind, i);
        const d1BiasM = d1CloseBias === 1 ? 0.75 : 1.0;
        const v6Mult = Number((((dif3 && h4MacdBear) ? 1.3 : ((dif3 || h4MacdBear) ? 1.0 : 0.65)) * (bodyRatio >= 0.5 ? 1.1 : 0.9) * (sweptHigh ? 1.2 : 0.95) * invVol * volMult * sqMult * erMult * tsMult * nrMult * ghMult * pvChase * d1BiasM).toFixed(3));
        sig = { dir: 'SHORT', stop, v6Mult, reason: `${trackId} v8.3-D1CloseBias八轨总擂主(Park逆波${invVol.toFixed(2)}x·量能${volMult}x·1D偏向${d1BiasM}x·综合${v6Mult}x · Mon-Thu)` };
      }
    }
    if (sig) {
      const initRisk = Math.abs(b.c - sig.stop);
      if (initRisk > b.c * cfg.minStop && initRisk < b.c * 0.025) {
        return { dir: sig.dir, entry: b.c, stop: sig.stop, initRisk, entryIdx: i, entryTime: b.closeTime, maxFavR: 0, v6Mult: sig.v6Mult, reason: sig.reason, pyramided: false };
      }
    }
}
function hub(bars,ind,i){const b=bars[i]
    if (Math.abs(ind.ema24[i] - ind.ema52[i]) / Math.max(1e-9, ind.atr14[i]) > 1.5) return null;
    let hiN = -Infinity, loN = Infinity;
    for (let k = i - 20; k < i; k++) { if (bars[k].h > hiN) hiN = bars[k].h; if (bars[k].l < loN) loN = bars[k].l; }
    const rng = Math.max(1e-9, b.h - b.l);
    const invVol = getParkInvVol(ind, i);
    const vr = ind.volMa20[i] > 0 ? (b.v || 0) / ind.volMa20[i] : 1;
    const sfpVol = vr >= 1.3 ? 1.25 : (vr < 0.8 ? 0.80 : 1.0);
    const bbUp = ind.sma20[i] + 2.0 * ind.sd20[i], bbLo = ind.sma20[i] - 2.0 * ind.sd20[i];
    const acM = ind.ac1[i] > 0.15 ? 0.75 : 1.0;
    let sig = null;
    if (b.l < loN && b.c > loN && b.c >= b.o && (Math.min(b.o, b.c) - b.l) / rng >= 0.25 && b.l < bbLo) {
      const tdPrev = ind.td.buyCnt[i - 1], tdM = tdPrev <= 1 ? 0.75 : 1.0;
      sig = { dir: 'LONG', stop: b.l - ind.atr14[i] * 0.5, v6Mult: Number((invVol * sfpVol * acM * tdM).toFixed(3)), reason: `4h震荡轨 SFP刺穿BB(20,2σ)+TD4(${tdPrev}→${tdM}x)+AC1(${acM}x)` };
    } else if (b.h > hiN && b.c < hiN && b.c <= b.o && (b.h - Math.max(b.o, b.c)) / rng >= 0.25 && b.h > bbUp) {
      const tdPrev = ind.td.sellCnt[i - 1], tdM = tdPrev <= 1 ? 0.75 : 1.0;
      sig = { dir: 'SHORT', stop: b.h + ind.atr14[i] * 0.5, v6Mult: Number((invVol * sfpVol * acM * tdM).toFixed(3)), reason: `4h震荡轨 SFP刺穿BB(20,2σ)+TD4(${tdPrev}→${tdM}x)+AC1(${acM}x)` };
    }
    if (sig) {
      const initRisk = Math.abs(b.c - sig.stop);
      if (initRisk > b.c * 0.005 && initRisk < b.c * 0.08) {
        const tpPx = sig.dir === 'LONG' ? b.c + initRisk * 2.0 : b.c - initRisk * 2.0;
        return { dir: sig.dir, entry: b.c, stop: sig.stop, tpPx, initRisk, entryIdx: i, entryTime: b.closeTime, v6Mult: sig.v6Mult, reason: sig.reason };
      }
    }
}
function cta(bars,ind,b1d,i1d,m4h_1d,i){const b=bars[i]
    let enHi = -Infinity, enLo = Infinity;
    for (let k = i - 80; k < i; k++) { if (bars[k].h > enHi) enHi = bars[k].h; if (bars[k].l < enLo) enLo = bars[k].l; }
    const invVol = getParkInvVol(ind, i);
    const vr = ind.volMa20[i] > 0 ? (b.v || 0) / ind.volMa20[i] : 1;
    const volMult = vr >= 1.5 ? 1.20 : (vr < 0.8 ? 0.80 : 1.0);
    let hadSq = false;
    for (let k = Math.max(20, i - 6); k <= i; k++) if (ind.squeeze[k]) { hadSq = true; break; }
    const sqMult = hadSq ? 1.20 : 0.90;
    const erMult = ind.er14[i] >= 0.45 ? 1.15 : (ind.er14[i] < 0.20 ? 0.80 : 1.0);
    let hasNr7 = false;
    for (let k = Math.max(6, i - 3); k < i; k++) if (ind.nr7[k]) { hasNr7 = true; break; }
    const nrMult = hasNr7 ? 1.15 : 0.95;
    const d1 = m4h_1d[i];
    const d1Tsmom = d1 >= 60 ? i1d.tsmom[d1] : 0;
    const d1Pos90 = d1 >= 90 ? i1d.pos90[d1] : 0.5;
    const pvChase = getPreVolAndChaseMult(b, ind, i);
    const initRisk = ind.atr14[i] * 3.0;
    if (b.c > enHi && initRisk > b.c * 0.01 && initRisk < b.c * 0.12) {
      const tsMult = d1Tsmom >= 0.5 ? 1.15 : (d1Tsmom < -0.2 ? 0.85 : 1.0);
      const ghMult = d1Pos90 >= 0.85 ? 1.15 : (d1Pos90 < 0.40 ? 0.85 : 1.0);
      const m = Number((invVol * volMult * sqMult * erMult * tsMult * nrMult * ghMult * pvChase).toFixed(3));
      return { dir: 'LONG', entry: b.c, stop: b.c - initRisk, initRisk, entryIdx: i, entryTime: b.closeTime, maxFavR: 0, v6Mult: m, reason: `4h宏观CTA Donchian80突破(v8.2综合${m}x)`, pyramided: false };
    } else if (b.c < enLo && initRisk > b.c * 0.01 && initRisk < b.c * 0.12) {
      const tsMult = d1Tsmom <= -0.5 ? 1.15 : (d1Tsmom > 0.2 ? 0.85 : 1.0);
      const ghMult = d1Pos90 <= 0.15 ? 1.15 : (d1Pos90 > 0.60 ? 0.85 : 1.0);
      const m = Number((invVol * volMult * sqMult * erMult * tsMult * nrMult * ghMult * pvChase).toFixed(3));
      return { dir: 'SHORT', entry: b.c, stop: b.c + initRisk, initRisk, entryIdx: i, entryTime: b.closeTime, maxFavR: 0, v6Mult: m, reason: `4h宏观CTA Donchian80破位(v8.2综合${m}x)`, pyramided: false };
    }
}
function bpb(bars,ind,b4h,i4h,m2h_4h,b1d,i1d,m2h_1d,i,acc){let pos=null,pend=acc.bpbPend;const b=bars[i];do {
    if (pend) {
      if (b.closeTime > pend.expireTime) pend = null;
      else if (pend.dir === 'LONG') {
        if (b.c < pend.boxEdge - 0.3 * ind.atr14[i]) pend = null;
        else {
          if (b.c < b.o || b.l < pend.boExt - 0.3 * ind.atr14[i]) { pend.pbSeen = true; if (b.l < pend.pbExt) pend.pbExt = b.l; }
          if (!pend.pbSeen && b.h > pend.boExt) pend.boExt = b.h;
          const utcDay = new Date(b.closeTime).getUTCDay();
          if (pend.pbSeen && utcDay >= 1 && utcDay <= 4 && b.c > pend.boExt && b.c > b.o) {
            const stop = pend.pbExt * 0.998, initRisk = b.c - stop;
            if (initRisk > b.c * 0.005 && initRisk < b.c * 0.03) {
              const invVol = Number(getParkInvVol(ind, i).toFixed(3));
              pos = { dir: 'LONG', entry: b.c, stop, initRisk, entryIdx: i, entryTime: b.closeTime, maxFavR: 0, v6Mult: invVol, reason: `2h回踩BPB轨 YTC突破${pend.boxEdge.toFixed(0)}→回踩不破→二次突破${pend.boExt.toFixed(0)}(Park${invVol}x · 空窗补位)` };
            }
            pend = null; break;
          }
        }
      } else {
        if (b.c > pend.boxEdge + 0.3 * ind.atr14[i]) pend = null;
        else {
          if (b.c > b.o || b.h > pend.boExt + 0.3 * ind.atr14[i]) { pend.pbSeen = true; if (b.h > pend.pbExt) pend.pbExt = b.h; }
          if (!pend.pbSeen && b.l < pend.boExt) pend.boExt = b.l;
          const utcDay = new Date(b.closeTime).getUTCDay();
          if (pend.pbSeen && utcDay >= 1 && utcDay <= 4 && b.c < pend.boExt && b.c < b.o) {
            const stop = pend.pbExt * 1.002, initRisk = stop - b.c;
            if (initRisk > b.c * 0.005 && initRisk < b.c * 0.03) {
              const invVol = Number(getParkInvVol(ind, i).toFixed(3));
              pos = { dir: 'SHORT', entry: b.c, stop, initRisk, entryIdx: i, entryTime: b.closeTime, maxFavR: 0, v6Mult: invVol, reason: `2h回踩BPB轨 YTC跌破${pend.boxEdge.toFixed(0)}→反抽不破→二次破位${pend.boExt.toFixed(0)}(Park${invVol}x · 空窗补位)` };
            }
            pend = null; break;
          }
        }
      }
    }
    if (!pend) {
      let hi20 = -Infinity, lo20 = Infinity;
      for (let k = i - 20; k < i; k++) { if (bars[k].h > hi20) hi20 = bars[k].h; if (bars[k].l < lo20) lo20 = bars[k].l; }
      const br = Math.abs(b.c - b.o) / Math.max(1e-9, b.h - b.l);
      const d1 = m2h_1d[i], h4 = m2h_4h[i];
      const d1Bull = d1 >= 55 ? b1d[d1].c > i1d.ema52[d1] : true;
      const d1Bear = d1 >= 55 ? b1d[d1].c < i1d.ema52[d1] : true;
      const h4Bull = h4 >= 55 && b4h[h4].c > i4h.ema52[h4] && i4h.ema24[h4] > i4h.ema52[h4];
      const h4Bear = h4 >= 55 && b4h[h4].c < i4h.ema52[h4] && i4h.ema24[h4] < i4h.ema52[h4];
      if (d1Bull && h4Bull && b.c > hi20 && br >= 0.45 && b.c > b.o) {
        pend = { dir: 'LONG', boxEdge: hi20, boExt: b.h, pbExt: b.l, pbSeen: false, expireTime:b.closeTime + 86400000 };
      } else if (d1Bear && h4Bear && b.c < lo20 && br >= 0.45 && b.c < b.o) {
        pend = { dir: 'SHORT', boxEdge: lo20, boExt: b.l, pbExt: b.h, pbSeen: false, expireTime:b.closeTime + 86400000 };
      }
    }
}while(false);acc.bpbPend=pend;return pos}
function asym(bars,ind,i){
  const w = 0.40, slAtr = 3.0, timedBars = 60, beAtR = 1.5;
    const b = bars[i], p = bars[i - 1];
    const mid = ind.sma200[i], up = mid + 4.0 * ind.atr14[i], dn = mid - 2.5 * ind.atr14[i];
    const prevMid = ind.sma200[i - 1], prevUp = prevMid + 4.0 * ind.atr14[i - 1], prevDn = prevMid - 2.5 * ind.atr14[i - 1];
    const r = slAtr * ind.atr14[i];
    if (r <= b.c * 0.008 || r >= b.c * 0.15) return null;
    if (b.c > up && p.c <= prevUp) {
      const invVol = Number(getParkInvVol(ind, i).toFixed(3));
      return { dir: 'LONG', entry: b.c, stop: b.c - r, initStop: b.c - r, r, idx: i, t: b.closeTime, v6Mult: invVol, beArmed: false, reason: `4h非对称ATR轨 突破SMA200+4.0ATR(${up.toFixed(0)})(Park${invVol}x · 空窗补位)` };
    } else if (b.c < dn && p.c >= prevDn) {
      const invVol = Number(getParkInvVol(ind, i).toFixed(3));
      return { dir: 'SHORT', entry: b.c, stop: b.c + r, initStop: b.c + r, r, idx: i, t: b.closeTime, v6Mult: invVol, beArmed: false, reason: `4h非对称ATR轨 跌破SMA200-2.5ATR(${dn.toFixed(0)})(Park${invVol}x · 空窗补位)` };
    }
}
function weekly(b4h,i4h,i,acc){const b=b4h[i],week=604800000,start=Math.floor((b.openTime+259200000)/week)*week-259200000; if(acc.week===start)return null;const prev=b4h.slice(i-84,i).filter(x=>x.openTime>=start-week&&x.openTime<start);if(prev.length!==42)return null; const prevWHi=Math.max(...prev.map(x=>x.h)),prevWLo=Math.min(...prev.map(x=>x.l));
  const w = 0.30, slAtr = 2.5, beAtR = 1.5, maxHold = 42;
    const r = slAtr * i4h.atr14[i];
    if (r <= b.c * 0.008 || r >= b.c * 0.14) return null;
    if (b.c > prevWHi && b4h[i - 1].c <= prevWHi && b.c > i4h.sma200[i]) {
      const invVol = Number(getParkInvVol(i4h, i).toFixed(3));
      return { dir: 'LONG', entry: b.c, stop: b.c - r, initStop: b.c - r, r, idx: i, t: b.closeTime, v6Mult: invVol, beArmed: false, reason: `4h周高低突破轨 突破上周高点${prevWHi.toFixed(0)}且站上SMA200(Park${invVol}x · 空窗补位)` };
      
    } else if (b.c < prevWLo && b4h[i - 1].c >= prevWLo && b.c < i4h.sma200[i]) {
      const invVol = Number(getParkInvVol(i4h, i).toFixed(3));
      return { dir: 'SHORT', entry: b.c, stop: b.c + r, initStop: b.c + r, r, idx: i, t: b.closeTime, v6Mult: invVol, beArmed: false, reason: `4h周高低突破轨 跌破上周低点${prevWLo.toFixed(0)}且低于SMA200(Park${invVol}x · 空窗补位)` };
      
    }
}
export const configs=[{maxBars: 120, minStop: 0.005, stopLookback: 6, stopBuf: 0.002, trail: 'ema52', zeroAxis: false, d1Gate: false, riskWeight: 1.0},{maxBars: 168, minStop: 0.004, stopLookback: 8, stopBuf: 0.0015, trail: 'ema60', zeroAxis: true, d1Gate: false, riskWeight: 1.0},{maxBars: 200, minStop: 0.005, stopLookback: 8, stopBuf: 0.0015, trail: 'ema60', zeroAxis: true, d1Gate: true, riskWeight: 0.6}]
export function prepare(raw){
  const b30 = raw.klines['30m'].filter(b => b.closed), b1h = raw.klines['1h'].filter(b => b.closed), b2h = synthPeriod(b1h, 2, 2), b4h = raw.klines['4h'].filter(b => b.closed);
  const b1d = raw.klines['1d'] ? raw.klines['1d'].filter(b => b.closed) : synthPeriod(b4h, 24, 6);
  const i30 = calcIndicators(b30), i1h = calcIndicators(b1h), i2h = calcIndicators(b2h), i4h = calcIndicators(b4h), i1d = calcIndicators(b1d);
  const sw30 = buildCausalSwings(b30, 2), sw1h = buildCausalSwings(b1h, 2), sw2h = buildCausalSwings(b2h, 2);
  const m2h_4h = alignHTF(b2h, b4h), m1h_4h = alignHTF(b1h, b4h), m30_1h = alignHTF(b30, b1h), m30_4h = alignHTF(b30, b4h);
  const m2h_1d = alignHTF(b2h, b1d), m1h_1d = alignHTF(b1h, b1d), m30_1d = alignHTF(b30, b1d), m4h_1d = alignHTF(b4h, b1d);

  const mkHtf = (m4, m1, md) => (i) => {
    const h4 = m4[i], d1 = md[i];
    if (h4 < 60) return { bull: false, bear: false, h4High: 0, h4Low: 0, h4EmaBull: false, h4EmaBear: false, d1Bull: false, d1Bear: false, h4MacdBull: false, h4MacdBear: false, d1Tsmom: 0, d1Pos90: 0.5, d1CloseBias: 0 };
    let h4High = -1e9, h4Low = 1e9;
    for (let k = h4 - 20; k <= h4; k++) { if (b4h[k].h > h4High) h4High = b4h[k].h; if (b4h[k].l < h4Low) h4Low = b4h[k].l; }
    let bull = b4h[h4].c > i4h.ema52[h4], bear = b4h[h4].c < i4h.ema52[h4];
    if (m1) { const h1 = m1[i]; if (h1 < 60) return { bull: false, bear: false, h4High, h4Low, h4EmaBull: false, h4EmaBear: false, d1Bull: false, d1Bear: false, h4MacdBull: false, h4MacdBear: false, d1Tsmom: 0, d1Pos90: 0.5, d1CloseBias: 0 }; bull = bull && b1h[h1].c > i1h.ema52[h1]; bear = bear && b1h[h1].c < i1h.ema52[h1]; }
    return {
      bull, bear, h4High, h4Low,
      h4EmaBull: i4h.ema24[h4] > i4h.ema52[h4], h4EmaBear: i4h.ema24[h4] < i4h.ema52[h4],
      d1Bull: d1 >= 55 ? b1d[d1].c > i1d.ema52[d1] : true, d1Bear: d1 >= 55 ? b1d[d1].c < i1d.ema52[d1] : true,
      h4MacdBull: i4h.dif[h4] > i4h.dea[h4], h4MacdBear: i4h.dif[h4] < i4h.dea[h4],
      d1Tsmom: d1 >= 60 ? i1d.tsmom[d1] : 0,
      d1Pos90: d1 >= 90 ? i1d.pos90[d1] : 0.5, d1CloseBias: d1 >= 2 ? (b1d[d1].c > b1d[d1 - 1].h ? 1 : (b1d[d1].c < b1d[d1 - 1].l ? -1 : 0)) : 0
    };
  };
 const groups=[b2h,b1h,b30,b4h,b4h,b2h,b4h,b4h],inds=[i2h,i1h,i30,i4h,i4h,i2h,i4h,i4h]
 const checks=[mkHtf(m2h_4h,null,m2h_1d),mkHtf(m1h_4h,null,m1h_1d),mkHtf(m30_4h,m30_1h,m30_1d)]
 const byTime=new Map([...new Set(groups)].map(a=>[a,new Map(a.map((b,i)=>[b.closeTime,i]))]))
 return {b30,groups,inds,byTime,signal(id,i,a,name){
 if(i<[80,80,80,60,100,80,205,225][id])return null
 if(id<3)return trend(name,groups[id],inds[id],[sw2h,sw1h,sw30][id],checks[id],configs[id],i)
 if(id===3)return hub(b4h,i4h,i)
 if(id===4)return cta(b4h,i4h,b1d,i1d,m4h_1d,i)
 if(id===5)return bpb(b2h,i2h,b4h,i4h,m2h_4h,b1d,i1d,m2h_1d,i,a)
 if(id===6)return asym(b4h,i4h,i)
 return weekly(b4h,i4h,i,a)
 }}
}
export function exitRule(id,pos,bars,ind,i){const b=bars[i],cfg=configs[id],entryIdx=i-pos.barsHeld;let exitPx=null,reason=null;if(id<3){
      if (pos.maxFavR >= 1.2 && i - entryIdx >= 3 && (pos.dir === 'LONG' ? (b.h < ind.ema20[i]) : (b.l > ind.ema20[i]))) {
        exitPx = b.c; reason = 'EMA20_GAP_EXIT';
      }
      else {
        let stlHit = false;
        if (pos.maxFavR >= 1.2 && i - entryIdx >= 3) {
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
            if (b.c < tl && i - entryIdx >= 3) { exitPx = b.c; reason = tn; }
            else if (i - entryIdx >= cfg.maxBars) { exitPx = b.c; reason = 'TIME'; }
          } else {
            if (b.c > tl && i - entryIdx >= 3) { exitPx = b.c; reason = tn; }
            else if (i - entryIdx >= cfg.maxBars) { exitPx = b.c; reason = 'TIME'; }
          }
        }
      }
}else if(id===4){
      const useExitN = pos.maxFavR >= 2.0 ? 20 : 40;
      let exHi = -Infinity, exLo = Infinity;
      for (let k = i - useExitN; k < i; k++) { if (bars[k].h > exHi) exHi = bars[k].h; if (bars[k].l < exLo) exLo = bars[k].l; }
      if (pos.dir === 'LONG' && b.c < exLo) { exitPx = b.c; reason = `DONCHIAN_${useExitN}_EXIT`; }
      else if (pos.dir === 'SHORT' && b.c > exHi) { exitPx = b.c; reason = `DONCHIAN_${useExitN}_EXIT`; }
}else if(id===5){
      if (pos.maxFavR >= 1.2 && i - entryIdx >= 3 && (pos.dir === 'LONG' ? (b.h < ind.ema20[i]) : (b.l > ind.ema20[i]))) {
        exitPx = b.c; reason = 'EMA20_GAP_EXIT';
      }
      else {
        const tightened = pos.maxFavR >= 2.5;
        const tl = tightened ? ind.ema24[i] : ind.ema52[i];
        const tn = tightened ? 'TRAIL_EMA24_LOCK' : 'TRAIL_EMA52';
        if (i - entryIdx >= 3 && (pos.dir === 'LONG' ? (b.c < tl) : (b.c > tl))) { exitPx = b.c; reason = tn; }
        else if (i - entryIdx >= 80) { exitPx = b.c; reason = 'TIME'; }
      }
}else if(pos.barsHeld>=(id===6?60:42))reason='TIME';return reason}