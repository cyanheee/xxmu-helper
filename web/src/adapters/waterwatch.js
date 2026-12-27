export const warning = '尚未确认停水。请留在机器旁核对出水口，必要时再次停止或联系官方客服。';

export function observeWater(state, data, now, settleGap) {
  const status=Number(data?.status)||0, amount=Number(data?.amount)||0;
  if(state.identify && data?.identify && state.identify!==data.identify)return {...state,phase:'unconfirmed',error:warning};
  const next={...state,status,amount,identify:data?.identify||state.identify,elapsedMs:Math.max(0,now-state.startedAt),observedRunning:state.observedRunning||status===2};
  if (status===3 || status===5) {
    // 解锁晚到时，只有匹配的账单或本轮出水后的终态能解除看护。
    if(state.lateUnlock && !state.observedRunning && !(state.identify && data.identify===state.identify))
      return {...state,phase:'unconfirmed',error:warning};
    return {...next,phase:'done',done:true,confirmed:true,error:''};
  }
  if (status===6) return {...next,phase:'failed',error:'机器报告故障，请现场核对并联系官方客服。'};
  if (state.stopAt!=null && (state.lateUnlock || amount>state.amount || now-state.stopAt>=settleGap)) {
    return {...next,phase:'unconfirmed',error:warning};
  }
  if (state.stopAt==null && status===2) return {...next,phase:'running',error:''};
  return next;
}

export function restoreSessions(storage) {
  const record=storage.read('water_live',{}).value;
  if (record?.sessionId) return [record];
  if (Array.isArray(record)) return record.filter(x=>x?.sessionId);
  return Object.values(record||{}).filter(x=>x?.dev && x.sku).map(x=>({
    sessionId:`legacy:${x.dev}:${x.sku}:${x.at}`,deviceId:String(x.dev),outletId:String(x.sku),
    startedAt:x.at,phase:'unconfirmed',error:warning,done:false,confirmed:false,amount:0
  }));
}
