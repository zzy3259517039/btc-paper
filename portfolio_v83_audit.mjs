import {prepare,exitRule} from './signals_v83_audit.mjs'
export const names=['2h波段轨','1h主轨','30m短轨','4h震荡轨','4h宏观CTA','2h回踩BPB轨','4h非对称ATR轨','4h周高低突破轨']
const weights=[1,1,.6,.8,.8,.35,.4,.3], frames=[4,2,1,8,8,4,8,8],step=1800000
const bjt=t=>new Date(t+28800000).toISOString().slice(0,16).replace('T',' ')
const side=p=>p.dir==='LONG'?1:-1
const active=a=>Object.values(a.positions).filter(Boolean)
const child=k=>k+'(滚仓)'
export function fresh(cursor=0){
 return {version:'v8.3-Audit',cursor,equity:10000,startEquity:10000,peakEquity:10000,positions:{},trades:[],lastProcessedCloseTime:{},cooldownBars:{},recentCloses:[],consecLoss:0,cbUntil:0,queue:[],stats:{dd:0,worst:0,gross:0,net:0,breach:0,rejected:0,fees:0,funding:0}}
}
export function book(a,price,cost){
 let eq=a.equity,gross=0,net=0
 for(const p of active(a)){
  const value=p.btcQty*price
  eq+=side(p)*(price-p.entry)*p.btcQty-value*cost
  gross+=value;net+=side(p)*value
 }
 if(!(eq>0))throw Error('Nonpositive simulated NAV')
 return {eq,gross,net}
}
function close(a,p,px,t,reason,cost,emit){
 const fee=p.btcQty*px*cost, gross=side(p)*(px-p.entry)*p.btcQty
 const pnlUsd=gross-fee-p.openFee-p.funding
 const before=a.equity
 a.equity+=gross-fee;a.stats.fees+=fee
 const tr={...p,exitPrice:px,exitTime:t,exitTimeStr:bjt(t),exitReason:reason,pnlUsd,netR:pnlUsd/p.riskUsd,entryPrice:p.entry,stopPrice:p.initStop}
 a.trades.push(tr);a.positions[p.track]=null
 if(!p.parentTradeId){
  a.cooldownBars[p.track]=[2,2,2,1,0,2,0,0][p.id]
  a.blocked??={};a.blocked[p.track]=Math.ceil((t+1)/(frames[p.id]*step))*frames[p.id]*step-1
 }
 a.consecLoss=pnlUsd<0?a.consecLoss+1:0
 a.recentCloses=a.recentCloses.filter(x=>x.time>=t-86400000)
 a.recentCloses.push({time:t,pnlUsd})
 if(t>=a.cbUntil&&a.recentCloses.reduce((s,x)=>s+x.pnlUsd,0)<=-.06*before)a.cbUntil=t+86400000
 emit({type:'CLOSE',track:p.track,time:bjt(t),tradeId:p.tradeId,pnlUsd,reason})
}
// Exact reduce-only trim: cut only the quantity needed to return under the caps.
function trimPart(a,p,qty,px,t,cost,emit){
 const frac=qty/p.btcQty
 if(frac>=.95)return close(a,p,px,t,'EXPOSURE_LIMIT',cost,emit)
 const fee=qty*px*cost,gross=side(p)*(px-p.entry)*qty
 const openFee=p.openFee*frac,funding=p.funding*frac,riskUsd=p.riskUsd*frac
 const pnlUsd=gross-fee-openFee-funding,before=a.equity
 a.equity+=gross-fee;a.stats.fees+=fee;a.stats.partialTrims=(a.stats.partialTrims??0)+1
 a.trades.push({...p,btcQty:qty,notionalUsd:qty*p.entry,openFee,funding,riskUsd,partial:true,exitPrice:px,exitTime:t,exitTimeStr:bjt(t),exitReason:'EXPOSURE_TRIM',pnlUsd,netR:pnlUsd/riskUsd,entryPrice:p.entry,stopPrice:p.initStop})
 p.btcQty-=qty;p.notionalUsd*=1-frac;p.openFee-=openFee;p.funding-=funding;p.riskUsd-=riskUsd
 a.recentCloses=a.recentCloses.filter(x=>x.time>=t-86400000)
 a.recentCloses.push({time:t,pnlUsd})
 if(t>=a.cbUntil&&a.recentCloses.reduce((s,x)=>s+x.pnlUsd,0)<=-.06*before)a.cbUntil=t+86400000
 emit({type:'TRIM',track:p.track,time:bjt(t),tradeId:p.tradeId,qty,pnlUsd,reason:'EXPOSURE_TRIM'})
}
function enter(a,q,b,cost,opt,emit){
 const {id,s,parentTradeId}=q,key=names[id],t=b.openTime,price=b.o
 const parent=a.positions[key],track=parentTradeId?child(key):key
 if(t<a.cbUntil||a.positions[track]||(parentTradeId&&(!parent||parent.tradeId!==parentTradeId||parent.pyramided)))return false
 const {eq,gross,net}=book(a,price,cost),sign=side(s)
 if(id>=5&&(Math.abs(net)>.5*eq||a.positions[names[id===5?0:4]]||(id===7&&a.positions[names[6]])))return false
 if(parentTradeId&&sign*(parent.stop-s.stop)>0)s.stop=parent.stop
 const distance=sign*(price-s.stop)
 if(parentTradeId&&sign*(price-parent.entry)<(id===4?1.5:2)*parent.initRisk)return false
 if(!(distance>0)||id<3&&!parentTradeId&&distance>=price*.025)return false
 const dd=Math.max(0,1-eq/Math.max(a.peakEquity,eq))
 const throttle=Math.max(.45,1-2*Math.max(0,dd-.12))*(a.consecLoss>=3?.75:1)
 const weight=weights[id]*(parentTradeId ? .5 : 1)
 const budget=eq*(opt.risk??.0145)*throttle*weight*s.v6Mult
 const sizing=parentTradeId&&opt.legacySize?parent.initRisk:distance
 const desired=budget*price/sizing
 // Reserve entry and estimated exit fee in post-fill leverage limits.
 const cap=Math.min((4.5*eq-gross)/(1+9*cost),(3.5*eq-sign*net)/(1+7*cost))
 if(cap<=0||desired>cap&&cap<eq*.1)return false
 const notionalUsd=Math.min(desired,cap),btcQty=notionalUsd/price,openFee=cost*notionalUsd
 if(!(btcQty>0&&Number.isFinite(btcQty)))throw Error('Invalid quantity')
 const p={bestCloseR:0,id,track,tradeId:track+'@'+t,parentTradeId:parentTradeId??null,dir:s.dir,entry:price,stop:s.stop,initStop:s.stop,initRisk:distance,entryTime:t,entryTimeStr:bjt(t),riskWeight:weight,v6Mult:s.v6Mult,riskUsd:distance*btcQty,stopPct:100*distance/price,btcQty,notionalUsd,effLev:notionalUsd/eq,openFee,funding:0,barsHeld:0,maxFavR:0,reason:s.reason}
 if(id===3)p.tpPx=price+sign*2*distance
 if(id===7)a.week=q.week
 if(parentTradeId)parent.pyramided=true
 a.positions[track]=p;a.equity-=openFee;a.stats.fees+=openFee
 const after=book(a,price,cost)
 if(after.gross>4.500001*after.eq||Math.abs(after.net)>3.500001*after.eq)throw Error('Admission cap violated')
 emit({type:'OPEN',track,tradeId:p.tradeId,dir:s.dir,entry:price,stop:p.stop,notionalUsd,time:bjt(t)})
 return true
}
export function protect(p,b){
 const long=side(p)>0
 if(long?b.l<=p.stop:b.h>=p.stop)return [long?Math.min(b.o,p.stop):Math.max(b.o,p.stop),p.beArmed?'BE_STOP':'STOP']
 if(p.tpPx&&(long?b.h>=p.tpPx:b.l<=p.tpPx))return [p.tpPx,'TP_2R']
}
export function validate(raw){
 for(const [tf,span] of Object.entries({'30m':1,'1h':2,'4h':8,'1d':48})){
  if(tf==='1d'&&!raw.klines[tf])continue
  let last
  for(const b of raw.klines[tf]){
   if(!b.closed)continue
   if(![b.o,b.l,b.h,b.c,b.v,b.openTime,b.closeTime].every(Number.isFinite)||b.l<=0||b.v<0||b.h<Math.max(b.o,b.c)||b.l>Math.min(b.o,b.c)||b.openTime%(span*step)||b.closeTime+1!==b.openTime+span*step||last!=null&&b.openTime!==last+1)throw Error('Invalid or missing '+tf+' bar at '+b.openTime)
   last=b.closeTime
  }
  if(!last)throw Error('Empty '+tf)
 }
}
export function run(raw,a=fresh(),opt={}){
 validate(raw)
 const ctx=prepare(raw),cost=opt.cost??.0007,emit=opt.emit??(()=>{}),stats=a.stats
 for(const b of ctx.b30){
  const t=b.closeTime
  if(t<=a.cursor||t>(opt.end??Infinity))continue
  if(a.cursor&&a.cursor+1!==b.openTime)throw Error('Missing 30m data at '+bjt(a.cursor+1))
  if(b.openTime%28800000===0&&opt.funding)for(const p of active(a)){
   const fee=p.btcQty*b.o*opt.funding;p.funding+=fee;a.equity-=fee;stats.funding+=fee
  }
  for(const p of active(a)){
   const gap=protect(p,{o:b.o,h:b.o,l:b.o})
   if(gap)close(a,p,gap[0],b.openTime,gap[1],cost,emit)
  }
  for(const q of a.queue.filter(x=>x.exit)){
   for(const key of [child(names[q.id]),names[q.id]]){
    const p=a.positions[key];if(p)close(a,p,b.o,b.openTime,q.exit,cost,emit)
   }
  }
  // If a prior close breached a cap, reduce at the next open. Remove children first.
  if(a.reduce && opt.trim!==false){
   for(let n=0;n<16;n++){
    const {eq,gross,net}=book(a,b.o,cost)
    if(gross<=4.5*eq&&Math.abs(net)<=3.5*eq)break
    const candidates=active(a).filter(p=>side(p)*net>=0&&!a.positions[child(p.track)])
    candidates.sort((p,q)=>Number(!!q.parentTradeId)-Number(!!p.parentTradeId)||p.btcQty-q.btcQty)
    if(!candidates.length)throw Error('Unable to reduce leverage')
    if(opt.partialTrim){
     const excess=Math.max(0,gross-4.5*eq,Math.abs(net)-3.5*eq)*1.0001
     trimPart(a,candidates[0],Math.min(candidates[0].btcQty,excess/b.o),b.o,b.openTime,cost,emit)
    }else close(a,candidates[0],b.o,b.openTime,'EXPOSURE_LIMIT',cost,emit)
   }
   const chk=book(a,b.o,cost)
   if(opt.partialTrim&&(chk.gross>4.5001*chk.eq||Math.abs(chk.net)>3.5001*chk.eq))throw Error('Post-trim cap violated')
  }
  for(const q of a.queue.filter(x=>!x.exit))if(!enter(a,q,b,cost,opt,emit))stats.rejected++
  a.queue=[]
  // Two shared-price stress snapshots, before intrabar exits. Not a liquidation model.
  for(const px of [b.l,b.h]){
   let mark=a.equity
   for(const p of active(a)){
    const fill=side(p)>0?Math.max(px,p.stop):Math.min(px,p.stop)
    mark+=(side(p)*(fill-p.entry)-cost*fill)*p.btcQty
   }
   stats.worst=Math.max(stats.worst,1-mark/a.peakEquity)
  }
  for(const p of active(a)){
   const hit=protect(p,b)
   if(hit)close(a,p,hit[0],t,hit[1],cost,emit)
   else {
    // Closed 30m observations only. Do not infer the high/low order on the exit bar.
    const r=(side(p)*(b.c-p.entry)*p.btcQty-p.openFee-p.funding-cost*b.c*p.btcQty)/p.riskUsd
    p.bestCloseR=Math.max(p.bestCloseR??0,r)
    if(opt.protectAt && r>=opt.protectAt && !p.parentTradeId){
     // Move only after the bar survives. Include both fees and accrued funding.
     const sign=side(p)
     const floor=((sign+cost)*p.entry+p.funding/p.btcQty+(opt.lockR??0)*p.initRisk)/(sign-cost)
     if(sign*(floor-p.stop)>0){p.stop=floor;p.beArmed=true}
    }
   }
  }
  const {eq,gross,net}=book(a,b.c,cost)
  a.nav=eq;a.peakEquity=Math.max(a.peakEquity,eq)
  stats.dd=Math.max(stats.dd,1-eq/a.peakEquity);stats.worst=Math.max(stats.worst,stats.dd)
  stats.gross=Math.max(stats.gross,gross/eq);stats.net=Math.max(stats.net,Math.abs(net)/eq)
  a.reduce=gross>4.5*eq||Math.abs(net)>3.5*eq;if(a.reduce)stats.breach++
  for(let id=0;id<8;id++){
   if((t+1)%(frames[id]*step))continue
   const bars=ctx.groups[id],ind=ctx.inds[id],i=ctx.byTime.get(bars).get(t),key=names[id]
   if(i==null){if(t<bars[0]?.closeTime)continue;throw Error('Missing '+key+' '+bjt(t))}
   const bar=bars[i],p=a.positions[key]
   a.lastProcessedCloseTime[key]=t
   if(p){
    p.barsHeld++
    const long=side(p)>0
    const fav=(long?bar.h-p.entry:p.entry-bar.l)/p.initRisk
    p.maxFavR=Math.max(p.maxFavR,fav)
    const exit=exitRule(id,p,bars,ind,i)
    if(exit){a.queue.push({id,exit});continue}
    if((id>=6||id===5&&opt.bpbBE)&&fav>=1.5){if(side(p)*(p.entry-p.stop)>0)p.stop=p.entry;p.beArmed=true}
    if(id<3||id===4){
     const cta=id===4,cont=long?bar.c>bar.o&&bar.c>ind.ema24[i]:bar.c<bar.o&&bar.c<ind.ema24[i]
     if(!p.pyramided&&!opt.noPyr&&p.barsHeld>=(cta?3:2)&&(cta||cont)&&side(p)*(bar.c-p.entry)>=(cta?1.5:2)*p.initRisk)
      a.queue.push({id,parentTradeId:p.tradeId,s:{dir:p.dir,stop:p.entry,v6Mult:p.v6Mult,reason:'盈利滚仓'}})
    }
    continue
   }
   if(t<=a.blocked?.[key])continue
   if(a.cooldownBars[key]>0){a.cooldownBars[key]--;continue}
   if(t<a.cbUntil)continue
   const s=ctx.signal(id,i,a,key)
   if(s)a.queue.push({id,s,week:Math.floor((bar.openTime+259200000)/604800000)*604800000-259200000})
  }
  for(const p of active(a))if(p.parentTradeId){
   const parent=a.positions[names[p.id]]
   if(parent?.tradeId!==p.parentTradeId)throw Error('Orphan child')
   if(side(p)*(parent.stop-p.stop)>0)p.stop=parent.stop
  }
  a.cursor=t;opt.onBar?.(t,eq)
 }
 return a
}

