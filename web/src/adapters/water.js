  const BASE = 'https://userapi.qiekj.com/';
  /* 支付页在官方 h5，不在 API 网关。货架式建单成功后跳这里付款。 */
  const PAY_PAGE = 'https://h5.qiekj.com/pay/afterPay/paymentOrder/paymentOrder';
  function brand() {
    const ua = typeof navigator==='undefined' ? '' : navigator.userAgent || '';
    const m = /Android[^;]*;\s*([^;)]+)/i.exec(ua);
    const s = (m ? m[1] : ua).toLowerCase();
    if (/iphone|ipad|ipod/.test(s)) return 'iphone';
    if (/huawei|honor|hmscore|harmony|hw-/.test(s)) return 'huawei';
    if (/oppo|oneplus|realme|\bcph\d|\bpm[ab]\d|\bp[a-z]{2}\d{3}/.test(s)) return 'oppo';
    if (/vivo|iqoo/.test(s)) return 'vivo';
    if (/xiaomi|redmi|\bmi[ -]|\bpoco|\bmi\d/.test(s)) return 'xiaomi';
    if (/samsung|sm-[a-z0-9]+/.test(s)) return 'samsung';
    return 'default';
  }

  function kv(obj) {
    return Object.keys(obj)
      .filter(k => obj[k] !== null && obj[k] !== undefined)
      .map(k => encodeURIComponent(k) + '=' + encodeURIComponent(String(obj[k])))
      .join('&');
  }

  export function parseSn(text) {
    const s = String(text || '').trim();
    if (!s) return '';
    // 纯数字
    if (/^\d{6,20}$/.test(s)) return s;
    // ?SN=xxx / &SN=xxx / sn=xxx（大小写都收）
    let m = /[?&#](?:SN|sn|snCode|imei)=([0-9A-Za-z]{4,32})/.exec(s);
    if (m) return m[1];
    // URL 被 encode 过一次的情况
    m = /(?:SN|sn|imei)%3D([0-9A-Za-z]{4,32})/.exec(s);
    if (m) return m[1];
    // /machine/123456 这种路径
    m = /machine\/(\d{4,20})/i.exec(s);
    if (m) return m[1];
    return s.match(/\d{6,20}/)?.[0] || '';
  }

import { observeWater, restoreSessions, warning } from './waterwatch.js';
import { TOPICS } from '../core/bus.js';
import { ERR,err } from '../core/result.js';
import { read } from './common.js';
let serial=0;
export function createWaterController({net,storage,bus,clock={nowMs:Date.now},settleGap=8000,nearby,decodeQr}) {
  const now=()=>clock.nowMs();
  const devices=()=>storage.read('water_devs',[],Array.isArray).value;
  async function call(path,params,priority=1,options={}) {
    const body=kv({...params,token:storage.readRaw('water_token')||''});
    const headers='uid: '+(storage.readRaw('water_uid')||'')+'\nphoneBrand: '+brand();
    const raw=await read(net,BASE+path,{method:'POST',body,headers,priority,multipart:path==='goods/water/unlock',ct:'application/x-www-form-urlencoded',...options});
    const j=JSON.parse(raw);
    if (j?.code!==0) throw err(ERR.REJECTED,j?.msg||j?.message||'饮水平台暂时无法处理');
    return j.data;
  }
  function fetchMachine(sn) {
    return call('goods/scan/v2', { SN: sn }).then(d => {
      const goodsId = d && (d.id != null ? d.id : d.goodsId);
      if (!goodsId) throw new Error('这个码扫不出商品编号，可能不是胖乖生活的机器码');
      return call('goods/normal/details', { goodsId: goodsId }).then(x => {
        const info = x || {};
        return fetchSkus(goodsId).then(
          fns => buildDev(sn, goodsId, info, fns),
          () => buildDev(sn, goodsId, info, [])
        );
      });
    });
  }

  /** 出水口列表。失败（未登录/平台改版）返回空数组的 reject，由调用方决定怎么处理 */
  function fetchSkus(goodsId) {
    return call('goods/normal/skus', { goodsId: goodsId }).then(list => {
      const arr = Array.isArray(list) ? list : [];
      const fns = [];
      arr.forEach(f => {
        const id = f && (f.skuId != null ? f.skuId : f.id);
        if (id == null) return;
        fns.push({ id: String(id), name: String(f.name || f.skuName || '出水口') });
      });
      fns.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
      return fns;
    });
  }

  function buildDev(sn, goodsId, info, fns) {
    return {
      // id 用 goodsId：它是出水接口的入参主键，比 SN 更直接
      id: String(goodsId),
      sn: String(sn),
      machineId: String(info.machineId || ''),
      name: String(info.name || ('机器 ' + goodsId)),
      brand: String(info.brandName || ''),
      tel: String(info.serviceTelephone || ''),
      org: String(info.orgName || ''),
      functions: fns,
      at: Math.floor(Date.now() / 1000),
    };
  }

  const restored=restoreSessions(storage);
  let state=restored.shift() || {phase:'idle'}, hidden=false, timer,guard, generation=0, disposed=false;
  const live=()=>!disposed && ['unlocking','running','stopping','unconfirmed','failed'].includes(state.phase);
  function valid(id,g) {
    return live() && state.sessionId===id && generation===g && restoreSessions(storage)[0]?.sessionId===id;
  }
  function publish(next) {
    state=Object.freeze(next);
    if (live()) {
      if (!storage.writeRaw('water_live',JSON.stringify(restored.length?[state,...restored]:state))) state={...state,error:'看护记录保存失败，请在现场确认停水。'};
    } else {
      clearTimeout(timer); clearTimeout(guard);
      if (restoreSessions(storage)[0]?.sessionId===state.sessionId) {
        if(restored.length) storage.writeRaw('water_live',JSON.stringify(restored));
        else storage.remove('water_live');
      }
    }
    bus?.emit('water:changed',state);
    return state;
  }
  function schedule(delay=hidden?30000:state.stopAt!=null?2000:8000) {
    clearTimeout(timer);
    const id=state.sessionId,g=generation;
    if (live()) timer=setTimeout(()=>{ if(valid(id,g)) poll(); },delay);
  }
  function arm() {
    clearTimeout(guard);
    const {sessionId,guardSec,startedAt}=state, g=generation;
    if (guardSec>0 && state.stopAt==null) guard=setTimeout(()=>{
      if(valid(sessionId,g)) stop();
    },Math.max(0,startedAt+guardSec*1000-now()));
  }
  let checking,stopping,opening;
  async function checkOthers(id,g){
    await Promise.all(restored.map(async s=>{
      let next;
      try { next=observeWater(s,await call('goods/shower/sync',{skuId:s.outletId},90),now(),settleGap); }
      catch {next={...s,phase:'unconfirmed',error:warning};}
      const i=restored.indexOf(s);
      if(i>=0 && valid(id,g)) restored.splice(i,1,...(next.confirmed?[]:[next]));
    }));
  }
  function poll() {
    if (!live() || opening || stopping) return Promise.resolve(state);
    if (checking) return checking;
    clearTimeout(timer);
    const {sessionId,outletId}=state, g=generation;
    checking=Promise.all([call('goods/shower/sync',{skuId:outletId},90).catch(()=>null),checkOthers(sessionId,g)]).then(([data])=>{
      if(!data)throw Error();
      if (valid(sessionId,g)) publish(observeWater(state,data,now(),settleGap));
    }).catch(()=>{
      if (valid(sessionId,g)) publish({...state,phase:'unconfirmed',error:warning});
    }).then(()=>{
      if (generation===g) {
        checking=null;
        if(state.confirmed && restored.length){state=restored.shift();generation++;arm();}
        schedule();
      }
    }).then(()=>state);
    return checking;
  }
  function stop() {
    if (stopping) return stopping;
    const {sessionId,deviceId}=state;
    if (!valid(sessionId,generation)) return Promise.resolve(state);
    const g=++generation;
    clearTimeout(timer); clearTimeout(guard); checking=null;
    if(opening && !opening.sent){
      opening.controller.abort();opening=null;
      return Promise.resolve(publish({...state,phase:'idle',error:''}));
    }
    publish({...state,phase:opening?'unconfirmed':'stopping',lateUnlock:!!opening||state.lateUnlock,stopAt:now(),error:warning});
    stopping=call('goods/endWater',{goodsId:deviceId},100,{emergency:true}).catch(()=>{
      if(valid(sessionId,g)) publish({...state,phase:'unconfirmed',error:warning});
    }).then(()=>{
      if (g!==generation) return state;
      stopping=null;
      return poll();
    });
    return stopping;
  }
  async function unlock(deviceId,outletId,{guardSec=Number(storage.readRaw('water_guard'))||0,refresh=false}={}) {
    if (live() || disposed || restoreSessions(storage).length) return err(ERR.REJECTED,'请先核对上一轮放水状态');
    if (!storage.readRaw('water_token')) return err(ERR.AUTH,'请先登录胖乖生活');
    const dev=devices().find(d=>d.id===String(deviceId));
    const g=++generation;
    let current=dev;
    try { if (refresh && dev) current=await fetchMachine(dev.sn); }
    catch { return err('need_reselect','未能核对机器，请重新选择机器和出水口'); }
    if (generation!==g || disposed) return err(ERR.STALE,'机器选择已变化');
    if (!current || current.id!==dev.id || !current.functions?.some(f=>f.id===String(outletId))) return err('need_reselect','请重新选择机器和出水口');
    const sessionId=`${now()}:${++serial}`;
    const op=opening={sessionId,controller:new AbortController(),sent:!net.tracksDispatch};
    publish({sessionId,deviceId:dev.id,outletId:String(outletId),phase:'unlocking',guardSec,startedAt:now(),elapsedMs:0,status:0,amount:0,done:false,confirmed:false,error:''});
    if (!valid(sessionId,g)) {
      if(opening!==op)return state;
      opening=null;return publish({...state,phase:'error',error:'无法保存看护记录，已取消解锁'});
    }
    arm();
    try {
      op.promise=call('goods/water/unlock',{skuId:outletId,forbiddenPromotionTypes:''},80,{
        signal:op.controller.signal,onDispatch:()=>{op.sent=true;}
      });
      const reply=await op.promise;
      if(reply?.identify && state.sessionId===sessionId && live())publish({...state,identify:reply.identify});
      const msgId=reply?.msgId||reply?.id;
      for (let i=0;msgId && i<15 && valid(sessionId,g);i++) {
        const msg=await call('machine/msg/sync',{msgId},80);
        if (!valid(sessionId,g)) return state;
        if (msg?.state==='OK'||String(msg?.code)==='05') {
          publish({...state,phase:'running'}); schedule(600); return state;
        }
        if (msg) break;
        await new Promise(resolve=>setTimeout(resolve,1000));
      }
    } catch(e) {
      if (valid(sessionId,g) && e.kind===ERR.REJECTED && !e.meta?.uncertain) {
        publish({...state,phase:'unconfirmed',error:e.error+'。'+warning}); schedule(); return state;
      }
    } finally {
      if(opening===op){
        opening=null;
        if(generation!==g && valid(sessionId,generation))await poll();
      }
    }
    if (valid(sessionId,g)) { publish({...state,phase:'unconfirmed',error:warning}); schedule(); }
    return state;
  }
  async function bind(raw) {
    const sn=parseSn(raw);
    if (!sn) return err(ERR.STRUCTURE,'没有识别到机器码');
    const device=await fetchMachine(sn);
    return {...storage.write('water_devs',[device,...devices().filter(d=>d.id!==device.id)]),device};
  }
  async function login(phone,code) {
    if (!/^1\d{10}$/.test(phone)||! /^(\d{4}|\d{6})$/.test(code)||live()) return err(ERR.REJECTED,'请核对手机号、验证码和看护状态');
    const d=await call('user/reg',{phone,code,verify:code,channel:'h5'});
    const token=d?.token||d?.accessToken;
    if (!token) return err(ERR.AUTH,'未取得登录凭证');
    storage.writeRaw('water_uid',String(d.uid||d.userId||d.id||phone));
    return {ok:storage.writeRaw('water_token',token)};
  }
  async function payment() {
    if (!state.confirmed || !state.identify) return err(ERR.REJECTED,'请先确认停水和账单');
    const d=await call('order/afterPay/creating',{orderNo:state.identify});
    return d?.orderId ? {ok:true,paid:+d.orderStatus===2,url:PAY_PAGE+'?id='+encodeURIComponent(d.orderId)+'&pathType=1'} : err(ERR.EMPTY,'账单尚未生成，请稍后查询');
  }
  const off=[bus?.on(TOPICS.APP_PAUSE,()=>{hidden=true;schedule();}),bus?.on(TOPICS.APP_RESUME,()=>{hidden=false;schedule(0);})];
  if (live()) { arm(); schedule(0); }
  return {unlock,stop,poll,bind,login,payment,devices,state:()=>state,
    resumeNext(){
      if(!live() && restored.length && !disposed){
        generation++; checking=null; state=restored.shift(); publish(state); arm(); schedule(0);
      }
      return state;
    },
    scan:async image=>bind(await decodeQr(image)), search:query=>nearby?nearby(query):devices().filter(d=>[d.sn,d.name,d.org].join(' ').includes(query)),
    unbind:id=>!live() && storage.write('water_devs',devices().filter(d=>d.id!==id)),
    estimate:mlPerSec=>state.phase==='running' && mlPerSec>0 ? Math.round(mlPerSec*(now()-state.startedAt)/1000) : null,
    sendCode:phone=>/^1\d{10}$/.test(phone)?call('common/sms/sendCode',{phone,template:'reg'}):err(ERR.REJECTED,'手机号格式不对'),
    logout(){if(live()||restoreSessions(storage).length) return false; storage.remove('water_token'); storage.remove('water_uid'); return true;},
    dispose(){disposed=true;generation++;clearTimeout(timer);clearTimeout(guard);off.forEach(f=>f?.());}};
}
