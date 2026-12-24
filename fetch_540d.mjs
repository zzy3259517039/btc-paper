import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = 'c:/Users/32595/.local/shared-recall/demo/btc-paper-workbench/data';
const BASE = 'https://fapi.binance.com';
const SYMBOL = 'BTCUSDT';

// ~540 days (1.5 years) of 15m / 30m / 1h / 4h
const TARGETS = [
  { tf: '15m', bars: 52000 }, // ~541 days
  { tf: '30m', bars: 26200 }, // ~545 days
  { tf: '1h',  bars: 13200 }, // ~550 days
  { tf: '4h',  bars: 3400  }  // ~566 days
];

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fetchBatch(interval, limit, endTime) {
  let url = `${BASE}/fapi/v1/klines?symbol=${SYMBOL}&interval=${interval}&limit=${limit}`;
  if (endTime) url += `&endTime=${endTime}`;
  for (let a = 0; a < 3; a++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      if (a === 2) throw e;
      await sleep(500 * (a + 1));
    }
  }
}

async function fetchTF(tf, targetBars) {
  let all = [], endTime = undefined;
  const now = Date.now();
  while (all.length < targetBars) {
    const need = Math.min(1500, targetBars - all.length);
    const batch = await fetchBatch(tf, need, endTime);
    if (!batch || !batch.length) break;
    const mapped = batch.map(k => ({
      openTime: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5],
      closeTime: k[6], closed: k[6] < now
    }));
    all = mapped.concat(all);
    endTime = batch[0][0] - 1;
    if (batch.length < need) break;
    await sleep(50);
  }
  const seen = new Set(), dedup = [];
  for (const b of all) if (!seen.has(b.openTime)) { seen.add(b.openTime); dedup.push(b); }
  dedup.sort((a, b) => a.openTime - b.openTime);
  return dedup;
}

async function main() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const klines = {};
  for (const t of TARGETS) {
    process.stdout.write(`Fetching ${t.tf} (${t.bars})... `);
    const arr = await fetchTF(t.tf, t.bars);
    klines[t.tf] = arr;
    const s = new Date(arr[0].openTime + 8 * 3600000).toISOString().slice(0, 10);
    const e = new Date(arr[arr.length - 1].closeTime + 8 * 3600000).toISOString().slice(0, 10);
    console.log(`got ${arr.length} (${s} .. ${e})`);
  }
  const outPath = path.join(DATA_DIR, 'klines_540d.json');
  fs.writeFileSync(outPath, JSON.stringify({ fetchedAt: Date.now(), symbol: SYMBOL, klines }));
  console.log(`Saved ${outPath} (${(fs.statSync(outPath).size / 1024 / 1024).toFixed(2)} MB)`);
}
main().catch(e => { console.error(e); process.exit(1); });
