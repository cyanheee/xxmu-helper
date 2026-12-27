import {ERR,err} from '../core/result.js';

export const privacy='号码保存在本机，用于识别和显示。只有你本次主动确认需要核验时，才会提供给快递查询方。';
export function buildIdentityCodeView({barcode,code}={}) {
  const image=typeof barcode==='string' && /^(https:\/\/[^\s/]+\/\S+|data:image\/(png|jpeg|webp|gif);base64,[a-z0-9+/]+=*)$/i.test(barcode)?barcode:null;
  return {code:String(code??''),image,zoomable:!!image,action:image?'':'打开官方 App 出示身份码'};
}
export function pickupKey(x){
  const d=new Date(x.timeMs);
  return JSON.stringify([x.platform,x.station,x.code,x.waybillTail,d.getFullYear(),d.getMonth(),d.getDate()]);
}
function clean(items,now){
  const map=new Map();
  for(const x of items){
    const timeMs=Number(x?.timeMs??x?.date);
    if(!x?.code||!(timeMs<=now && now-timeMs<30*86400000)) continue;
    const row={code:String(x.code),waybillTail:String(x.waybillTail||x.tail||''),station:String(x.station||x.place||''),platform:String(x.platform||x.plat||x.courier||''),timeMs};
    const key=pickupKey(row);
    if(!map.has(key)||map.get(key).timeMs<timeMs) map.set(key,row);
  }
  return [...map.values()].sort((a,b)=>b.timeMs-a.timeMs);
}
let serial=0;
export function createKd({storage,bridge,clock={nowMs:Date.now},timeoutMs=30000}) {
  let queryGen=0, pending;
  const trace=()=>storage.read('kd_trace').value;
  function save(key,rows){return storage.writeRaw(key,JSON.stringify(rows));}
  function pickups(incoming=[]){
    const now=clock.nowMs(), old=storage.read('kd_sms',[],Array.isArray);
    const rows=clean([...old.value,...incoming],now);
    if(old.status!=='corrupt' && save('kd_sms',rows)) storage.remove('kd_sms__bak');
    const archived=clean(storage.read('kd_archive',[],Array.isArray).value,now);
    save('kd_archive',archived);
    const keys=new Set(archived.map(pickupKey));
    return {active:rows.filter(x=>!keys.has(pickupKey(x))),archived};
  }
  function archive(row,undo=false){
    const {archived}=pickups([row]);
    const rest=archived.filter(x=>pickupKey(x)!==pickupKey(row));
    return save('kd_archive',clean(undo?rest:[row,...rest],clock.nowMs()));
  }
  function cancel(){
    queryGen++;
    if(pending){clearTimeout(pending.timer);pending.resolve(err(ERR.CANCELLED,'查询已取消'));pending=null;}
  }
  function handleTrace(key,payload){
    if(!pending||pending.key!==key||pending.gen!==queryGen) return false;
    let r;
    try {r=typeof payload==='string'?JSON.parse(payload):payload;} catch {r=null;}
    const {num,timer,resolve}=pending;
    if((r?.waybill??r?.num??num)!==num) return false;
    clearTimeout(timer); pending=null;
    if(!r?.ok||!Array.isArray(r.lines)) resolve(err(r?.kind||ERR.NETWORK,r?.why||'暂时没查到轨迹'));
    else {
      const result={ok:true,num,items:r.lines,state:r.state,courier:r.com,at:clock.nowMs()};
      resolve({...result,saved:save('kd_trace',result)});
    }
    return true;
  }
  function query(num,{allowPhone,phone}={}){
    if(!/^[a-z\d-]{6,40}$/i.test(num)) return Promise.resolve(err(ERR.REJECTED,'请核对快递单号'));
    cancel();
    const key=`trace${++serial}`, opts={waybill:num};
    if(allowPhone===true && /^1\d{10}$/.test(phone)) Object.assign(opts,{allowPhone:true,phone});
    return new Promise(resolve=>{
      pending={key,num,gen:queryGen,resolve,timer:setTimeout(()=>handleTrace(key,{kind:ERR.TIMEOUT,why:'查询超时'}),timeoutMs)};
      if(bridge.has('queryExpressJson')){
        const r=bridge.call('queryExpressJson',JSON.stringify(opts));
        Promise.resolve(r.value).then(v=>handleTrace(key,v),()=>handleTrace(key,null));
      } else if(!bridge.call('queryExpress',key,num,'',opts.phone||'').ok) handleTrace(key,null);
    });
  }
  function handleSms(raw){
    try {
      const data=typeof raw==='string'?JSON.parse(raw):raw;
      if(Array.isArray(data.items)) return {ok:true,...pickups(data.items)};
      return err(ERR.REJECTED,data.error||'请先允许读取取件短信',{needPerm:!!data.needPerm});
    } catch {return err(ERR.STRUCTURE,'没有识别出取件信息');}
  }
  return {init:()=>({trace:trace(),...pickups()}),query,handleTrace,handleSms,pickups,archive,undo:row=>archive(row,true),
    readSms:()=>bridge.call('readPickupSms'),clear(){cancel();storage.remove('kd_trace');storage.remove('kd_trace__bak');}};
}
