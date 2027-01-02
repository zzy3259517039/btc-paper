import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import {run,fresh,names,protect,book} from './portfolio_v83_audit.mjs'
import {advanceAudit} from './paper_v83_audit.mjs'
const root=path.dirname(fileURLToPath(import.meta.url))
const read=f=>JSON.parse(fs.readFileSync(path.join(root,f)))
const raw=read('data/klines_5y.json'),bars=raw.klines['30m']
function snapshot(t,limited=false){
 return Object.fromEntries(Object.entries(raw.klines).map(([tf,arr])=>[tf,arr.filter(b=>b.closed&&b.closeTime<=t).slice(limited?-({'30m':500,'1h':500,'4h':300,'1d':150}[tf]):0)]))
}
const eq=(a,b)=>assert(Math.abs(a-b)<1e-6,[a,b].join(' != '))
const full=run(raw)
const checkpoint=bars[46000].closeTime
const prefix=run({klines:snapshot(checkpoint)})
const reference=run(raw,fresh(),{end:checkpoint})
assert.deepEqual(prefix,reference)
const resumed=run(raw,JSON.parse(JSON.stringify(prefix)))
assert.deepEqual(resumed,full)
assert.deepEqual(run(raw,resumed),full)
const all=full.trades.concat(Object.values(full.positions).filter(Boolean))
assert(names.every(key=>all.some(p=>p.track===key)))
for(const t of all.filter(p=>p.parentTradeId)){
 const parent=all.find(p=>p.tradeId===t.parentTradeId)
 assert(parent&&parent.entryTime<t.entryTime&&(parent.exitTime??Infinity)>=t.entryTime)
 eq(t.riskUsd,Math.abs(t.entry-t.initStop)*t.btcQty)
}
eq(full.nav,10000+full.trades.reduce((sum,t)=>sum+t.pnlUsd,0)+Object.values(full.positions).filter(Boolean).reduce((s,p)=>s+p.btcQty*((p.dir==='LONG'?1:-1)*(bars.filter(x=>x.closed).at(-1).c-p.entry)-.0007*(bars.filter(x=>x.closed).at(-1).c+p.entry)),0))
assert.deepEqual(protect({dir:'LONG',stop:90,tpPx:110},{o:100,l:89,h:115}),[90,'STOP'])
assert.deepEqual(protect({dir:'SHORT',stop:110},{o:119,l:105,h:120}),[119,'STOP'])
const start=bars[50000].closeTime,mid=bars[50100].closeTime,end=bars[50300].closeTime
const init=()=>({v83:{equity:10000,trades:[],positions:{},lastProcessedCloseTime:{'30m短轨':start}},endTime:end})
const a=init(),b=init()
for(const state of [a,b])advanceAudit(state,snapshot(start,true))
advanceAudit(a,snapshot(end,true))
advanceAudit(b,snapshot(mid,true))
const restored=JSON.parse(JSON.stringify(b))
advanceAudit(restored,snapshot(end,true))
assert.deepEqual(restored.v83,a.v83)
assert.deepEqual(advanceAudit(restored,snapshot(end,true)),[])
assert.deepEqual(restored.v83,run({klines:a.v83Seed},fresh(start)))
const gap=snapshot(end,true);gap['30m'].splice(250,1)
assert.throws(()=>advanceAudit(restored,gap),/missing/)
console.log('PASS prefix, restart, duplicate, all tracks, parent, PnL, gaps, grouped replay')
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'btc83-offline-'))
fs.mkdirSync(path.join(tmp,'data'))
for(const f of ['paper_live_7d.mjs','signals_v83_audit.mjs','portfolio_v83_audit.mjs','paper_v83_audit.mjs','build_dashboard_v3.mjs','build_journal.mjs'])fs.copyFileSync(path.join(root,f),path.join(tmp,f))
for(const f of fs.readdirSync(path.join(root,'data')).filter(f=>/^backtest.*json$/.test(f)))fs.copyFileSync(path.join(root,'data',f),path.join(tmp,'data',f))
function cmd(args,ok=true){
 const p=spawnSync(process.execPath,args,{cwd:tmp,encoding:'utf8'})
 if(ok)assert.equal(p.status,0,p.stderr)
 else assert.notEqual(p.status,0)
 return p
}
fs.writeFileSync(path.join(tmp,'mock.mjs'),`import fs from 'node:fs'
const {now,klines}=JSON.parse(fs.readFileSync('mock.json'))
globalThis.fetch=async url=>{
 let u=new URL(url),tf=u.searchParams.get('interval')
 if(u.hostname!=='fapi.binance.com'||!now)throw Error('offline')
 return {ok:true,json:async()=>tf?klines[tf].map(b=>[b.openTime,b.o,b.h,b.l,b.c,b.v,b.closeTime]):{serverTime:now,price:klines['30m'].at(-1).c}}
}
`)
const args=['--import','./mock.mjs','paper_live_7d.mjs']
const file=path.join(tmp,'data/paper_live_state.json'),log=path.join(tmp,'data/paper_live_log.jsonl')
for(const t of [start,mid,end,end]){
 fs.writeFileSync(path.join(tmp,'mock.json'),JSON.stringify({now:t+1,klines:snapshot(t,true)}))
 cmd(args)
}
const result=JSON.parse(fs.readFileSync(file))
assert.deepEqual(result.v83Audit,run({klines:a.v83Seed},fresh(start),{risk:.0185,legacySize:true,partialTrim:true}))
const ids=fs.readFileSync(log,'utf8').trim().split('\n').map(x=>JSON.parse(x).eventId)
assert.equal(new Set(ids).size,ids.length)
const before=fs.readFileSync(file)
fs.writeFileSync(path.join(tmp,'mock.json'),'{"now":0}')
cmd(args,false)
assert(before.equals(fs.readFileSync(file)))
cmd(['build_dashboard_v3.mjs'])
assert(fs.readFileSync(path.join(tmp,'index.html'),'utf8').includes('v8.3-Audit'))
console.log('PASS isolated scheduler, retries, state, event IDs and UI',tmp)

// Isolate the admission gate from strategy signal frequency.
const sampleTime=bars[51000].closeTime
const fixture={klines:snapshot(sampleTime,true)}
const opening=fixture.klines['30m'].at(-1).o
const trial=()=>{const account=fresh(sampleTime-1800000)
 account.queue=names.map((name,id)=>({id,s:{dir:'LONG',stop:opening*.98,v6Mult:1}}))
 return account}
const cb=trial();cb.cbUntil=sampleTime+1
run(fixture,cb);assert.equal(cb.stats.rejected,8)
assert.equal(cb.trades.length+Object.values(cb.positions).filter(Boolean).length,0)
const orphan=trial();orphan.queue=[{...orphan.queue[0],parentTradeId:'nonexistent'}]
run(fixture,orphan);assert.equal(orphan.stats.rejected,1)
const normal=trial(),loss=trial(),dd=trial()
loss.consecLoss=3;dd.peakEquity=20000
for(const account of [normal,loss,dd]){
 account.queue=account.queue.slice(0,1)
 run(fixture,account)
}
const firstRisk=account=>(account.trades[0]??account.positions[names[0]]).riskUsd
eq(firstRisk(loss),firstRisk(normal)*.75)
eq(firstRisk(dd),firstRisk(normal)*.45)
console.log('PASS eight-track breaker, rejection, streak, DD floor')

