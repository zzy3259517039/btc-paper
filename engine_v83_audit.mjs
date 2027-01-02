import fs from 'node:fs'
import {createHash} from 'node:crypto'
import {run,fresh} from './portfolio_v83_audit.mjs'
const read=f=>fs.readFileSync(new URL(f,import.meta.url))
const report={model:'v8.3-Audit',sha256:{},rows:[]}
for(const file of ['signals_v83_audit.mjs','portfolio_v83_audit.mjs','engine_v83_audit.mjs'])report.sha256[file]=createHash('sha256').update(read(file)).digest('hex')
const pct=v=>+(v*100).toFixed(2)
for(const period of ['540d','5y']){
 const buf=read('data/klines_'+period+'.json'),raw=JSON.parse(buf)
 report.sha256[period]=createHash('sha256').update(buf).digest('hex')
 for(const [name,options] of Object.entries({audit185:{risk:.0185,legacySize:true,partialTrim:true},stress185:{risk:.0185,legacySize:true,partialTrim:true,cost:.001,funding:.0001},fullTrim185:{risk:.0185,legacySize:true},fullTrimStress185:{risk:.0185,legacySize:true,cost:.001,funding:.0001},audit:{},protect1:{protectAt:1},lockHalf:{protectAt:1.5,lockR:.5},protectStress:{protectAt:1,cost:.001,funding:.0001},lockStress:{protectAt:1.5,lockR:.5,cost:.001,funding:.0001},legacySize:{legacySize:true},noPyr:{noPyr:true},bpbBE:{bpbBE:true},noTrim:{trim:false},stress:{cost:.001,funding:.0001},risk07:{risk:.007},stress07:{risk:.007,cost:.001,funding:.0001},risk06:{risk:.006},stress06:{risk:.006,cost:.001,funding:.0001},risk11:{risk:.011},risk09:{risk:.009},stress11:{risk:.011,cost:.001,funding:.0001},stress09:{risk:.009,cost:.001,funding:.0001}})){
  const years={},daily=[],curve=[]
  let last=10000
  function onBar(t,eq){
   const year=new Date(t).getUTCFullYear()
   years[year]=(years[year]??1)*eq/last;last=eq
   if((t+1)%86400000===0)daily.push(eq)
   if(name==='audit'&&(t+1)%86400000===0)curve.push([t,eq])
  }
  const a=run(raw,fresh(),{...options,onBar})
  const roll=daily.slice(365).map((v,i)=>v/daily[i]-1)
  const trades=a.trades,profit=trades.reduce((v,t)=>v+Math.max(0,t.pnlUsd),0),loss=trades.reduce((v,t)=>v+Math.max(0,-t.pnlUsd),0)
  const row={period,name,gaveBack:trades.filter(t=>t.bestCloseR>=1&&t.pnlUsd< -1e-8).length,n:trades.length,nav:+a.nav.toFixed(2),ret:pct(a.nav/10000-1),dd:pct(a.stats.dd),wick:pct(a.stats.worst),breach:a.stats.breach,trim:trades.filter(t=>t.exitReason==='EXPOSURE_LIMIT').length,partialTrim:trades.filter(t=>t.exitReason==='EXPOSURE_TRIM').length,pf:+(profit/loss).toFixed(2),worst365:pct(Math.min(...roll)),years:Object.fromEntries(Object.entries(years).map(([k,v])=>[k,pct(v-1)]))}
  console.log(period,name,row.nav,row.dd,row.worst365)
  report.rows.push(row)
  if(name==='audit'){
   const groups={}
   for(const t of trades){
    const g=groups[t.track]??={closed:0,reached1R:0,lostAfter1R:0}
    g.closed++
    if(t.bestCloseR>=1){g.reached1R++;if(t.pnlUsd< -1e-8)g.lostAfter1R++}
   }
   report[period]={groups,curve,stats:a.stats,trades,open:a.positions,nav:a.nav,end:a.cursor}}
 }
}
const out=new URL('data/backtest_v83_audit.json',import.meta.url)
fs.writeFileSync(new URL(out.href+'.tmp'),JSON.stringify(report))
fs.renameSync(new URL(out.href+'.tmp'),out)

