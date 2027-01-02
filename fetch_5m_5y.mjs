import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const WORK_DIR = 'c:/Users/32595/.local/shared-recall/demo/btc-paper-workbench';
const DATA_DIR = path.join(WORK_DIR, 'data');
const TMP_DIR = path.join(DATA_DIR, '_tmp_5m_zips');
const CSV_DIR = path.join(TMP_DIR, 'csv');
fs.mkdirSync(CSV_DIR, { recursive: true });

const PROXY = 'http://127.0.0.1:7890';
const months = [];
for (let y = 2021; y <= 2026; y++) {
  const mStart = y === 2021 ? 12 : 1;
  for (let m = mStart; m <= 12; m++) months.push(`${y}-${String(m).padStart(2, '0')}`);
}

async function downloadMonth(ym) {
  const zipPath = path.join(TMP_DIR, `BTCUSDT-5m-${ym}.zip`);
  if (fs.existsSync(zipPath) && fs.statSync(zipPath).size > 10000) return { ym, ok: true, cached: true };
  const url = `https://data.binance.vision/data/futures/um/monthly/klines/BTCUSDT/5m/BTCUSDT-5m-${ym}.zip`;
  try {
    await execFileAsync('curl.exe', ['-fsSL', '--proxy', PROXY, '-o', zipPath, url], { timeout: 60000 });
    if (fs.existsSync(zipPath) && fs.statSync(zipPath).size > 10000) return { ym, ok: true };
  } catch {
    if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
  }
  return { ym, ok: false };
}

async function runPool(items, concurrency, fn) {
  const results = []; let idx = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => { while (idx < items.length) results.push(await fn(items[idx++])); }));
  return results;
}

async function main() {
  const res = await runPool(months, 8, downloadMonth);
  console.log(`Downloaded OK: ${res.filter(r => r.ok).length}/${months.length}`);

  // Extract all zips with built-in .NET ZipFile via PowerShell
  const psCmd = `Add-Type -AssemblyName System.IO.Compression.FileSystem; Get-ChildItem '${TMP_DIR}' -Filter '*.zip' | ForEach-Object { [System.IO.Compression.ZipFile]::ExtractToDirectory($_.FullName, '${CSV_DIR}') }`;
  await execFileAsync('powershell.exe', ['-NoProfile', '-Command', psCmd], { timeout: 120000 });

  const csvFiles = fs.readdirSync(CSV_DIR).filter(f => f.endsWith('.csv')).sort();
  const rows = new Map();
  for (const f of csvFiles) {
    const lines = fs.readFileSync(path.join(CSV_DIR, f), 'utf8').split(/\r?\n/);
    for (const line of lines) {
      if (!line) continue;
      const p = line.split(',');
      const ot = Number(p[0]);
      if (!Number.isFinite(ot) || ot < 1600000000000) continue;
      rows.set(ot, [ot, Number(p[1]), Number(p[2]), Number(p[3]), Number(p[4]), Number(p[5]), Number(p[6])]);
    }
  }
  const bars = Array.from(rows.values()).sort((a, b) => a[0] - b[0]);
  let gaps = 0;
  for (let i = 1; i < bars.length; i++) if (bars[i][0] - bars[i - 1][0] !== 300000) gaps++;
  const outPath = path.join(DATA_DIR, 'klines_5m_5y.json');
  fs.writeFileSync(outPath, JSON.stringify({
    symbol: 'BTCUSDT',
    interval: '5m',
    venue: 'Binance U-Margined Perpetual (data.binance.vision)',
    fields: ['openTime', 'o', 'h', 'l', 'c', 'v', 'closeTime'],
    bars
  }));
  const fmt = t => new Date(t).toISOString().slice(0, 16);
  console.log(`Merged ${bars.length} 5m bars (${fmt(bars[0][0])} .. ${fmt(bars[bars.length - 1][6])} UTC) | gaps=${gaps} | size=${(fs.statSync(outPath).size / 1048576).toFixed(2)} MB`);
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
}

main().catch(e => { console.error(e); process.exit(1); });
