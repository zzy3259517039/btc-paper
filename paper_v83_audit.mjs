import {fresh,run,validate} from './portfolio_v83_audit.mjs'

// Keep a fixed warmup origin so restarts do not reseed EMA, TD and swing state.
export function advanceAudit(state,klines,emit=()=>{},accKey='v83',runOpt={}){
 const seedKey=accKey==='v83'?'v83Seed':accKey+'Seed'
 const actions=[]
 if(!state[accKey]?.version){
  if(accKey==='v83'){
   const old=state.v83
   if(!old||old.trades.length||Object.values(old.positions).some(Boolean)||old.equity!==10000||old.bpbPend)
    throw Error('Non-empty legacy account: explicit migration required')
   state.v83Legacy=old
   state.v83=fresh(old.lastProcessedCloseTime['30m短轨'])
   state.v83.lastProcessedCloseTime={...old.lastProcessedCloseTime}
   state[seedKey]={}
  }else{
   const startCursor=klines['30m'].at(-1).closeTime
   state[accKey]=fresh(startCursor)
   state[accKey].lastProcessedCloseTime={'30m短轨':startCursor,'1h主轨':klines['1h'].at(-1).closeTime,'4h震荡轨':klines['4h'].at(-1).closeTime,'4h宏观CTA':klines['4h'].at(-1).closeTime}
   state[seedKey]={}
   emit({type:'ADD_V83_AUDIT_ACCOUNT',acc:'v8.3-Audit',initialEquity:10000,cursor:startCursor})
  }
 }
 const a=state[accKey]
 if(a.version!=='v8.3-Audit'||!state[seedKey])throw Error('Unknown account checkpoint')
 validate({klines})
 const cutoff=klines['30m'].at(-1).closeTime+1
 for(const [tf,hours] of Object.entries({'30m':.5,'1h':1,'4h':4,'1d':24})){
  const bars=klines[tf],period=hours*3600000
  if(bars.length<({'30m':100,'1h':170,'4h':226,'1d':91})[tf]||bars.at(-1).closeTime+1!==Math.floor(cutoff/period)*period)
   throw Error('Incomplete '+tf+' snapshot')
  const old=state[seedKey][tf]??[]
  const incoming=new Map(bars.map(b=>[b.openTime,b]))
  for(const b of old){
   const c=incoming.get(b.openTime)
   if(c&&['o','h','l','c','v'].some(k=>b[k]!==c[k]))throw Error('Revised history '+tf+' '+b.openTime)
  }
  state[seedKey][tf]=old.concat(bars.filter(b=>b.openTime>(old.at(-1)?.openTime??-1)))
 }
 run({klines:state[seedKey]},a,{...runOpt,end:state.endTime,emit:e=>{
  const action={...e,acc:'v8.3-Audit',barClose:e.time}
  actions.push(action);emit(action)
 }})
 return actions
}

