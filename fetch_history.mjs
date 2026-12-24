import fs from 'node:fs';
import path from 'node:path';

const OUT_DIR = path.resolve('c:/Users/32595/.local/shared-recall/demo/btc-paper-workbench/data');
fs.mkdirSync(OUT_DIR, { recursive: true });

const BASE = 'https://fapi.binance.com';

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function fetchPaginatedKlines(interval, totalBars, serverTime) {
  const limit = 1500;
  let all = [];
  let endTime = serverTime;
  while (all.length < totalBars) {
    const need = Math.min(limit, totalBars - all.length);
    const url = `${BASE}/fapi/v1/klines?symbol=BTCUSDT&interval=${interval}&limit=${need}&endTime=${endTime}`;
    const batch = await fetchJson(url);
    if (!Array.isArray(batch) || batch.length === 0) break;
    const mapped = batch.map(k => ({
      openTime: Number(k[0]),
      o: Number(k[1]),
      h: Number(k[2]),
      l: Number(k[3]),
      c: Number(k[4]),
      v: Number(k[5]),
      closeTime: Number(k[6]),
      closed: Number(k[6]) < serverTime
    }));
    all = mapped.concat(all);
    endTime = mapped[0].openTime - 1;
    if (batch.length < need) break;
  }
  // Deduplicate and sort ascending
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
  const timeResp = await fetchJson(`${BASE}/fapi/v1/time`);
  const serverTime = Number(timeResp.serverTime);
  const ticker = await fetchJson(`${BASE}/fapi/v1/ticker/price?symbol=BTCUSDT`);
  const livePrice = Number(ticker.price);

  // ~35 days of 5m (~10,080 bars), ~35 days of 15m (~3,360 bars), ~45 days of 30m/1h, ~90 days of 4h
  const specs = [
    ['4h', 600],
    ['1h', 1200],
    ['30m', 2200],
    ['15m', 3500],
    ['5m', 9000],
  ];

  const data = {
    symbol: 'BTCUSDT',
    venue: 'Binance U-Margined Perpetual',
    serverTime,
    livePrice,
    klines: {}
  };

  for (const [iv, count] of specs) {
    const bars = await fetchPaginatedKlines(iv, count, serverTime);
    data.klines[iv] = bars;
    const firstDt = new Date(bars[0].openTime + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
    const lastDt = new Date(bars[bars.length - 1].openTime + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
    console.log(`Fetched ${iv}: ${bars.length} bars (${firstDt} .. ${lastDt} BJT)`);
  }

  fs.writeFileSync(path.join(OUT_DIR, 'klines.json'), JSON.stringify(data));
  console.log(`Saved klines.json | Live price: ${livePrice}`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
