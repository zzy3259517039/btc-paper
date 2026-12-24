import fs from 'node:fs';
import path from 'node:path';

const WORK_DIR = 'c:/Users/32595/.local/shared-recall/demo/btc-paper-workbench';
const DATA_DIR = path.join(WORK_DIR, 'data');
const BASE = 'https://fapi.binance.com';
const SYMBOL = 'BTCUSDT';

const TARGETS = [
  { tf: '5m',  bars: 52500 }, // ~182 days
  { tf: '15m', bars: 17600 }, // ~183 days
  { tf: '30m', bars: 8900  }, // ~185 days
  { tf: '1h',  bars: 4500  }, // ~187 days
  { tf: '4h',  bars: 1200  }  // ~200 days
];

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function fetchBatch(interval, limit, endTime) {
  let url = `${BASE}/fapi/v1/klines?symbol=${SYMBOL}&interval=${interval}&limit=${limit}`;
  if (endTime) url += `&endTime=${endTime}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      if (attempt === 2) throw e;
      await sleep(500 * (attempt + 1));
    }
  }
}

async function fetchTF(tf, targetBars) {
  let all = [];
  let endTime = undefined;
  const now = Date.now();
  while (all.length < targetBars) {
    const need = Math.min(1500, targetBars - all.length);
    const batch = await fetchBatch(tf, need, endTime);
    if (!batch || batch.length === 0) break;
    const mapped = batch.map(k => ({
      openTime: k[0],
      o: Number(k[1]),
      h: Number(k[2]),
      l: Number(k[3]),
      c: Number(k[4]),
      v: Number(k[5]),
      closeTime: k[6],
      closed: k[6] < now
    }));
    all = mapped.concat(all);
    endTime = batch[0][0] - 1;
    if (batch.length < need) break;
    await sleep(60);
  }
  const seen = new Set();
  const dedup = [];
  for (const b of all) {
    if (!seen.has(b.openTime)) {
      seen.add(b.openTime);
      dedup.push(b);
    }
  }
  dedup.sort((a, b) => a.openTime - b.openTime);
  return dedup;
}

async function main() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const klines = {};
  for (const t of TARGETS) {
    process.stdout.write(`Fetching ${t.tf} (${t.bars} bars)... `);
    const arr = await fetchTF(t.tf, t.bars);
    klines[t.tf] = arr;
    const firstBjt = new Date(arr[0].openTime + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
    const lastBjt = new Date(arr[arr.length - 1].closeTime + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
    console.log(`got ${arr.length} (${firstBjt} .. ${lastBjt})`);
  }
  const outPath = path.join(DATA_DIR, 'klines_180d.json');
  fs.writeFileSync(outPath, JSON.stringify({
    fetchedAt: Date.now(),
    symbol: SYMBOL,
    source: 'Binance Futures U-Margined Perpetual (fapi.binance.com)',
    klines
  }));
  console.log(`Saved ${outPath} (${(fs.statSync(outPath).size / 1024 / 1024).toFixed(2)} MB)`);
}

main().catch(e => { console.error(e); process.exit(1); });
