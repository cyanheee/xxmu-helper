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
import {createLimiter,createNet,decodeBridgeBody} from '../../web/src/services/net.js';

test('四槽占满时停止撤销排队解锁，不发任何机器指令',async t=>{
  const limiter=createLimiter({globalLimit:4}), calls=[];
  let release;
  const wait=new Promise(r=>release=r);
  const busy=[1,2,3,4].map(i=>limiter.run(String(i),()=>wait));
  const e=machine(t),net=createNet({limiter,bridge:env({httpFetchAsync(key,url){
    calls.push(url); net.handleHttpDone(key,'200|{"code":0,"data":{"status":3}}');
  }}).bridge});
  const c=createWaterController({...e,net});t.after(()=>c.dispose());
  const unlock=c.unlock('7','12');
  const fallback=setTimeout(release,100);
  await c.stop();clearTimeout(fallback);release();await Promise.all([...busy,unlock]);
  assert.deepEqual(calls,[]);assert.equal(c.state().confirmed,false);
});
test('迟到解锁成功前不能采信旧终态，之后重新查状态',async t=>{
  let release,status=3;
  const {controller:c,calls,storage}=machine(t,path=>{
    if(path.endsWith('unlock'))return new Promise(r=>release=r);
    if(path.endsWith('shower/sync'))return ok({status});
  });
  const unlock=c.unlock('7','12');await c.stop();await c.poll();
  assert.equal(c.state().confirmed,false);assert.ok(storage.readRaw('water_live'));
  assert.equal(calls[1].path,'goods/endWater');status=2;release(ok({msgId:4}));await unlock;await c.poll();
  assert.equal(c.state().phase,'unconfirmed');assert.ok(storage.readRaw('water_live'));
  status=5;assert.ok((await c.stop()).confirmed);
});
test('迟到解锁后旧终态不能充当本轮停水证明',async t=>{
  let release,reading={status:3,identify:'旧'};
  const {controller:c,storage}=machine(t,path=>path.endsWith('unlock')?new Promise(r=>release=r):path.endsWith('shower/sync')?ok(reading):null);
  const p=c.unlock('7','12');await c.stop();release(ok({msgId:4}));await p;
  assert.equal(c.state().confirmed,false);assert.ok(storage.readRaw('water_live'));
  reading={status:2,identify:'本轮'};await c.poll();reading={status:5,identify:'旧'};assert.equal((await c.poll()).confirmed,false);
  reading.identify='本轮';assert.equal((await c.poll()).confirmed,true);
});
test('故障保留停止入口且第二台独立核对',async t=>{
  const e=env(),seen=[];e.storage.write('water_live',{a:{dev:7,sku:12,at:1},b:{dev:8,sku:11,at:1}});
  const c=createWaterController({...e,net:{async request(url,o){seen.push(o.body);return ok({status:6});}}});t.after(()=>c.dispose());
  await c.poll();assert.equal(c.logout(),false);await c.stop();
  assert.ok(seen.some(s=>s.includes('skuId=11')));assert.ok(seen.some(s=>s.includes('goodsId=7')));
  assert.equal(restoreSessions(e.storage).length,2);
});
test('取消已发请求并忽略迟到回包',async()=>{
  let sent,cancel;const ac=new AbortController();
  const net=createNet(env({httpFetchAsync:k=>sent=k,cancelHttp:k=>cancel=k}));
  const p=net.request('https://example.invalid',{signal:ac.signal,timeoutMs:50});await Promise.resolve();ac.abort();
  assert.equal((await p).kind,'cancelled');assert.ok(sent);assert.equal(cancel,sent);assert.equal(net.handleHttpDone(sent,'200|'),false);
  assert.equal(decodeBridgeBody('ERR:ResponseTooLarge').kind,'too_large');
});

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
  let sent;const kd=createKd(env({queryExpressJson(){assert.fail()},queryExpress(...args){sent=args;}}));
  const p=kd.query(number,{phone,allowPhone});
  assert.deepEqual(sent.slice(1),[number,'',allowPhone?phone:'']);
  assert.ok(kd.handleKdTrace(sent[0],{ok:true,lines:[]}));assert.ok((await p).ok);
});
test('取件中间态不改缓存，损坏归档禁止写入',()=>{
  const e=env(),kd=createKd(e),row={date:e.clock.at,code:'123'};
  e.storage.write('kd_sms',[row]);
  for(const x of ['pending','{"pending":true}',{pending:true},{needPerm:true,items:[]}]){
    const r=kd.handleSms(x);assert.ok(r.pending||r.needPerm);assert.deepEqual(e.storage.read('kd_sms').value,[row]);
  }
  e.storage.writeRaw('kd_done','{');assert.equal(kd.pickups().kind,ERR.CORRUPT);
  for(const op of [kd.archive,kd.undo,kd.clear]){assert.equal(op(row).kind,ERR.CORRUPT);assert.equal(e.storage.readRaw('kd_done'),'{');}
});
test('查件超时拒收迟到回调',async()=>{
  let key;const kd=createKd({...env({queryExpress(k){key=k;}}),timeoutMs:10});
  assert.equal((await kd.query(number)).kind,ERR.TIMEOUT);assert.equal(kd.handleKdTrace(key,{ok:true,lines:[]}),false);
});
test('电费严格校验标识和完整数值',async()=>{
  for(const mod of [{odd:1},{roomnum:402,odd:2},...['15foo','',-1,'NaN','Infinity',null].map(odd=>({roomverify:rvOf(room),odd}))]){
    const {api}=electricity(()=>({result:0,modlist:[mod]}));assert.equal((await api.bind(room)).kind,ERR.STRUCTURE);assert.equal(api.cached(),null);
  }
});
import {createApiClient} from '../../web/src/api/client.js';
test('百科真实客户端两路失败互相隔离',async()=>{
  const e=env();let fail='photos';e.storage.write('wiki_photos',[1]);
  const api=createApiClient({fetchImpl:async url=>({ok:true,status:200,text:async()=>JSON.stringify({ok:!url.includes(fail),rows:[2]})})});
  const w=createWiki({...e,api});await w.init();assert.ok(w.photos.state().error);assert.deepEqual(w.photos.state().rows,[1]);assert.deepEqual(w.feedback.state().rows,[2]);
  fail='feedback';await Promise.all([w.photos.load(true),w.feedback.load(true)]);assert.ok(w.feedback.state().error);assert.equal(w.photos.state().error,'');
  for(const k of ['wiki_photos','wiki_feedback'])assert.deepEqual(e.storage.read(k).value,[2]);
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
