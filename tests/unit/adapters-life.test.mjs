import test from 'node:test';
import assert from 'node:assert/strict';
import {createStorage} from '../../web/src/platform/storage.js';
import {createHostBridge} from '../../web/src/platform/host.js';
import {createEventBus} from '../../web/src/core/bus.js';
import {ERR,err} from '../../web/src/core/result.js';
import {createWaterController,parseSn} from '../../web/src/adapters/water.js';
import {observeWater,restoreSessions} from '../../web/src/adapters/waterwatch.js';
import {createElec,parseElectricity,rvOf} from '../../web/src/adapters/elec.js';
import {createKd,buildIdentityCodeView} from '../../web/src/adapters/kd.js';
import {createWiki} from '../../web/src/adapters/wiki.js';

function env(host={}){
  const map=new Map(),bus=createEventBus(),clock={at:1800000000000,nowMs(){return this.at;}};
  const bridge=createHostBridge({getPref:k=>map.get(k),setPref:(k,v)=>map.set(k,v),removePref:k=>map.delete(k),...host});
  return {bridge,bus,clock,map,storage:createStorage({bridge})};
}
const ok=data=>({ok:true,body:JSON.stringify({code:0,data})});
function machine(t,respond){
  const e=env(), calls=[];
  e.storage.writeRaw('water_token','local');
  e.storage.write('water_devs',[{id:'7',sn:'123456',functions:[{id:'12'}]}]);
  const net={async request(url,opts){
    const path=new URL(url).pathname.slice(1);
    calls.push({path,...opts});
    if(respond){const r=respond(path,opts);if(r) return r;}
    return ok({'goods/water/unlock':{msgId:'3'},'machine/msg/sync':{state:'OK'},'goods/shower/sync':{status:2,amount:0}}[path]);
  }};
  const controller=createWaterController({...e,net});
  t.after(()=>controller.dispose());
  return {...e,controller,calls,net};
}
for(const [status,phase] of [[2,'unconfirmed'],[3,'done'],[5,'done'],[6,'failed'],[0,'unconfirmed']]){
  test('停止后平台状态 '+status,()=>{
    const state=observeWater({startedAt:0,stopAt:100,confirmed:false,done:false},{status},9000,8000);
    assert.equal(state.phase,phase);assert.equal(state.confirmed,phase==='done');assert.equal(state.done,phase==='done');
  });
}
test('窗口内金额仍增长立即告警',()=>assert.equal(observeWater({stopAt:1,amount:1},{status:2,amount:2},10,8000).phase,'unconfirmed'));
test('平台持续出水时看护不撤销且允许重停',async t=>{
  const {controller:c,storage,clock,calls}=machine(t);
  const s=await c.unlock('7','12');assert.equal(s.phase,'running');
  assert.match(calls[0].body,/skuId=12&forbiddenPromotionTypes=/);
  clock.at+=2000;assert.equal(c.estimate(10),20);
  await c.stop();clock.at+=9000;
  const r=await c.poll();assert.equal(r.phase,'unconfirmed');assert.equal(r.done,false);
  assert.equal(restoreSessions(storage)[0].sessionId,s.sessionId);assert.equal(c.logout(),false);
  await c.stop();assert.equal(calls.filter(x=>x.path==='goods/endWater').length,2);
});
test('轮询未完成时手停优先，旧会话回复不清除新会话',async t=>{
  let resolve,checks=0;
  const {controller:c,storage,calls}=machine(t,path=>{
    if(path==='goods/shower/sync') return ++checks===1?new Promise(r=>resolve=r):ok({status:3});
  });
  const old=await c.unlock('7','12');const p=c.poll();
  const done=await c.stop();assert.ok(done.confirmed);assert.equal(calls.find(x=>x.path==='goods/endWater').priority,100);
  const next=await c.unlock('7','12');assert.notEqual(old.sessionId,next.sessionId);
  resolve(ok({status:5}));await p;
  assert.equal(c.state().phase,'running');assert.equal(restoreSessions(storage)[0].sessionId,next.sessionId);
});
for(const [device,sku] of [[7,13],[8,12]]) test(`刷新后禁止改机或改口 ${device}/${sku}`,async t=>{
  const {controller,calls}=machine(t,path=>ok(path.endsWith('skus')?[{skuId:sku}]:{id:device}));
  assert.equal((await controller.unlock('7','12',{refresh:true})).kind,'need_reselect');
  assert.ok(!calls.some(x=>x.path.includes('unlock')));
});
test('解锁超时仍有看护且只下发一次',async t=>{
  const {controller,calls}=machine(t,()=>err(ERR.TIMEOUT,'超时'));
  assert.equal((await controller.unlock('7','12')).phase,'unconfirmed');assert.equal(calls.length,1);
});
test('重建控制器恢复上次活跃会话',async t=>{
  const e=machine(t);const s=await e.controller.unlock('7','12');e.controller.dispose();
  const c=createWaterController(e);t.after(()=>c.dispose());assert.equal(c.state().sessionId,s.sessionId);
  await c.stop();assert.equal(c.state().phase,'stopping');
});
test('旧看护表恢复两台设备',()=>{
  const {storage}=env();storage.write('water_live',{a:{dev:7,sku:12,at:1},b:{dev:8,sku:11,at:1}});
  assert.deepEqual(restoreSessions(storage).map(x=>x.outletId),['12','11']);
});
test('扫码识别 SN 和编码 URL',()=>{
  assert.equal(parseSn('https://example.test/?SN=Z12345'),'Z12345');assert.equal(parseSn('sn%3D456789'),'456789');
});

const room={z:'1',b:'2',f:'3',r:'401'};
function electricity(reply){
  const e=env(),calls=[];let user='A';
  const account={get:()=>({user,epoch:user})};
  const net={async request(url){
    const p=JSON.parse(new URL(url).searchParams.get('param'));calls.push(p.cmd);
    return {ok:true,body:JSON.stringify({code_:0,body:JSON.stringify(reply(p))})};
  }};
  return {api:createElec({...e,net,account}),calls,switchUser(){user='B';}};
}
for(const body of [{result:-1},{result:0,msg:'绑定失败'},{success:false}]){
  test('电费识别内层失败 '+JSON.stringify(body),()=>assert.equal(parseElectricity({code_:0,body}).ok,false));
}
test('未绑定只读不写',async()=>{
  const {api,calls}=electricity(()=>({result:-90004}));assert.ok((await api.query(room)).meta.unbound);
  assert.deepEqual(calls,['h5_getstuindexpage']);
});
test('绑定回读不一致不落库',async()=>{
  const {api}=electricity(()=>({result:0,modlist:[{roomverify:'other',odd:10}]}));
  assert.equal((await api.bind(room)).ok,false);assert.equal(api.cached(),null);
});
test('绑定新房验证后按账号隔离，不自动解绑',async()=>{
  const {api,calls,switchUser}=electricity(p=>({result:0,modlist:[{roomverify:p.roomverify,odd:'0'}]}));
  assert.equal((await api.bind(room)).odd,0);assert.equal(api.cached().room.rv,rvOf(room));
  assert.deepEqual(calls,['bindroom','h5_getstuindexpage']);switchUser();assert.equal(api.cached(),null);
});

const number='AB123456',phone='13800000000';
test('快递冷启动仅本地，旧短信脱敏迁移',()=>{
  let n=0;const e=env({queryExpress(){n++;},readPickupSms(){n++;}});
  e.storage.write('kd_sms',[{date:e.clock.at,raw:'敏感内容',code:'123',place:'站点'}]);
  const view=createKd(e).init();assert.equal(n,0);assert.equal(view.active.length,1);
  assert.ok(![...e.map.values()].join('').includes('敏感内容'));
});
for(const allowPhone of [true,false,undefined]) test('本次携号授权 '+allowPhone,async()=>{
  let sent;const kd=createKd(env({queryExpressJson(raw){sent=JSON.parse(raw);return JSON.stringify({ok:true,lines:[]});}}));
  assert.ok((await kd.query(number,{phone,allowPhone})).ok);
  assert.deepEqual(sent,allowPhone?{waybill:number,allowPhone:true,phone}:{waybill:number});
});
test('旧壳默认不带号，乱序与清空后的返回无效',async()=>{
  let sent;const kd=createKd(env({queryExpress(...args){sent=args;}}));
  const p=kd.query(number,{phone});assert.deepEqual(sent.slice(1),[number,'','']);
  assert.equal(kd.handleTrace(sent[0],{ok:true,num:'XX123456',lines:[]}),false);
  kd.clear();assert.equal(kd.handleTrace(sent[0],{ok:true,lines:[]}),false);
  assert.equal((await p).kind,ERR.CANCELLED);assert.equal(kd.init().trace,null);
});
test('同码跨天跨站去重及撤销归档',()=>{
  const e=env(),kd=createKd(e),x={code:'111',place:'甲',date:e.clock.at};
  const r=kd.handleSms({items:[x,x,{...x,place:'乙'},{...x,date:x.date-86400000},{...x,date:0}]});
  assert.equal(r.active.length,3);kd.archive(r.active[0]);assert.equal(kd.pickups().active.length,2);
  kd.undo(r.active[0]);assert.equal(kd.pickups().active.length,3);
});
for(const barcode of [undefined,'javascript:bad','https://example.test/bar.png']) test('身份码 '+barcode,()=>{
  const v=buildIdentityCodeView({code:'123',barcode});assert.equal(v.zoomable,!!barcode?.startsWith('https:'));
  if(!v.zoomable){assert.equal(v.image,null);assert.match(v.action,/官方/);}
});
test('百科失败保留两路缓存，渲染不发请求，退避只在可见时调度',async t=>{
  const e=env();let n=0;
  const api={async list(){n++;if(n>2) throw Error();return {ok:true,rows:['上次成功']};}};
  const wiki=createWiki({...e,Photos:api,Feedback:api});t.after(()=>wiki.onPageLeave());
  await wiki.onPageEnter();e.clock.at+=60001;await wiki.init();
  for(let i=0;i<100;i++){wiki.photos.state();wiki.feedback.state();}
  await wiki.init();assert.equal(n,4);
  for(const ch of [wiki.photos,wiki.feedback]){
    assert.deepEqual(ch.state().rows,['上次成功']);assert.equal(ch.state().next-e.clock.at,30000);assert.ok(ch.state().canRetry);
  }
  await wiki.photos.load(true);assert.equal(wiki.photos.state().next-e.clock.at,120000);
  wiki.onPageLeave();assert.equal(n,5);
});
test('百科损坏的本机补充拒绝覆盖',()=>{
  const e=env();e.storage.writeRaw('wiki_mine','{');const wiki=createWiki(e);
  assert.equal(wiki.saveMine([]).kind,ERR.CORRUPT);assert.equal(e.storage.readRaw('wiki_mine'),'{');
});
