import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../server/worker.js';
import pages from '../../server/pages/dist/_worker.js';

class KV {
  data=new Map(); meta=new Map(); deletes=[]; lists=[];
  async get(k){await this.onGet?.(k);return this.data.get(k)??null;}
  async put(k,v,o={}){await this.onPut?.(k);this.data.set(k,v);this.meta.set(k,o.metadata);}
  async delete(k){this.deletes.push(k);this.data.delete(k);}
  async list({prefix,cursor=0,limit=1000}){
    this.lists.push(prefix);
    const names=[...this.data.keys()].filter(n=>n.startsWith(prefix)).sort();
    const end=Number(cursor)+limit;
    return {keys:names.slice(+cursor,end).map(name=>({name,metadata:this.meta.get(name)})),
      cursor:String(end),list_complete:end>=names.length};
  }
}
const id='20990000001',kb='20990000002',fp='abcdefgh-one';
const ADMIN_KEY='unit-adm' + 'in-9f3a7c2e5b1d8046',SIGN_KEY='unit-sig' + 'n-7d2b9f4e1c6a8305',SECRET='unit-sec' + 'ret-4c8e1a6f9b2d7035';
const master={'x-admin-key':ADMIN_KEY};
let kv,cache,ip=0;
test.beforeEach(()=>{
  kv=new KV(); cache=new Map();ip++;
  globalThis.caches={default:{match:k=>cache.get(k.url)?.clone(),put:(k,r)=>cache.set(k.url,r.clone())}};
});
function send(path,b,headers=path.startsWith('admin/')?master:{}){
  const bin=b instanceof Uint8Array;
  return worker.fetch(new Request('https://local/v1/'+path,{method:b===undefined?'GET':'POST',
    body:bin?b:JSON.stringify(b),headers:{'cf-connecting-ip':'192.0.2.'+ip,'content-type':bin?'application/octet-stream':'application/json',...headers}}),
    {AUTH:kv,ADMIN_KEY,SIGN_KEY,SECRET});
}
async function ok(...args){const r=await send(...args),d=await r.json();assert.equal(d.ok,true,JSON.stringify(d));return d;}
const upload=async(n,p=1)=>(await ok(`admin/upload?ver=1.0.${n}&code=${n}&publish=${p}`,Uint8Array.of(80,75,...Array(1022).fill(n)))).apk;
const activate=(f=fp)=>ok('activate',{id,fp:f});
const orphan=confirm=>send('admin/photo',{act:'orphan',confirm});
test('同秒重绑仅拒绝批次前的票',async()=>{
  const old=await activate();
  await ok('admin/rebind-all',{});
  const fresh=await activate();
  assert.equal((await (await send('check',{id,fp,ticket:old.ticket})).json()).rebind,true);
  await ok('check',{id,fp,ticket:fresh.ticket});
});
test('旧包 ver 在迁移后仍能回滚',async()=>{
  const bytes=new Uint8Array(1024).fill(3);
  const sha256=Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex');
  await kv.put('apk:blob',bytes.buffer);
  await kv.put('apk:meta',JSON.stringify({ver:'1.0.1',code:1,size:1024,sha256,url:'https://local/v1/apk'}));
  await upload(2);
  assert.equal((await ok('admin/rollback',{})).latest.version,'1.0.1');
});
test('跨页重绑及撤销保留进度',async()=>{
  for(let i=0;i<101;i++){
    const row={id:String(890000+i),kb,source:'admin'};
    await kv.put('usr:'+row.id,JSON.stringify(row),{metadata:row});
  }
  for(const action of ['rebind-all','rebind-undo']){
    assert.equal((await ok('admin/'+action,{batchProtocol:'v2'})).hasMore,true);
    assert.equal((await ok('admin/'+action,{batchProtocol:'v2'})).rows,101);
  }
  assert.equal(JSON.parse(await kv.get('usr:890100')).kb,kb);
});
for(const raw of ['[','null','[]']) test('配置损坏 '+raw,async()=>{
  await kv.put('cfg',raw);
  for(const r of [await send('config'),await send('admin/config',{notice:'x'})]){
    assert.equal(r.status,503);assert.equal(r.headers.get('cache-control'),'no-store');
  }
  assert.equal(cache.size,0);assert.equal(await kv.get('cfg'),raw);
});
for(const b of [null,[],{constructor:{}},{min:{prototype:1}},{enforceVer:'false'},{min:{code:0}},{latest:{sha256:'x'}}])
  test('拒绝配置 '+JSON.stringify(b),async()=>assert.equal((await send('admin/config',b)).status,400));
test('管理写方法',async()=>{const r=await send('admin/revoke');assert.equal(r.status,405);assert.equal(r.headers.get('allow'),'POST');});
test('限流隔离',async()=>{
  let r;for(let i=0;i<31;i++)r=await send('admin/list',undefined,{'x-admin-key':'bad'});
  assert.equal(r.status,429);await ok('admin/list');
});
test('流式上限',async()=>assert.equal((await send('feedback',{text:'字'.repeat(30000)})).status,413));
test('媒体类型',async()=>assert.equal((await send('activate',{}, {'content-type':'text/plain'})).status,415));
test('审核授权范围及撤销',async()=>{
  const {token}=await ok('admin/login',{scope:'review'}),h={authorization:'Bearer '+token};
  await ok('admin/config',{notice:'公告'},h);
  for(const p of ['upload','publish','apkdel','rebind-all','config'])assert.equal((await send('admin/'+p,{maxDev:1},h)).status,403);
  await ok('admin/revoke-session',{scope:'review'});assert.equal((await send('admin/photos',undefined,h)).status,403);
});
for(const raw of [null,'{','{}','[{}]'])test('图库异常 '+raw,async()=>{
  if(raw)await kv.put('ph:idx',raw);
  await kv.put('ph:p123456','x',{metadata:{at:1}});
  assert.equal((await orphan()).status,503);assert.deepEqual(kv.deletes,[]);assert.equal(await kv.get('ph:idx'),raw);
});
test('空索引三轮保留在途与保留键',async()=>{
  for(const k of ['idx','reserved','p123456','p654321'])await kv.put('ph:'+k,k==='idx'?'[]':'x',{metadata:{at:k==='p123456'?Math.floor(Date.now()/1000):1}});
  const p=await (await orphan()).json();
  assert.deepEqual(p.rows,['p654321']);assert.ok(p.token);assert.deepEqual(kv.deletes,[]);
  const confirm=token=>send('admin/photo',{act:'orphan',confirm:true,token});
  const first=await confirm(p.token);assert.equal(first.status,200);assert.equal((await first.json()).removed,1);
  const again=await confirm(p.token);assert.equal(again.status,409);
  assert.ok(kv.deletes.includes('ph:p654321'));assert.ok(!kv.deletes.includes('ph:idx'));
});
test('删前重读新入索引项',async()=>{
  await kv.put('ph:idx','[]');await kv.put('ph:p123456','x',{metadata:{at:1}});
  const p=await (await orphan()).json();
  kv.data.set('ph:idx',JSON.stringify([{k:'p123456'}]));
  const r=await send('admin/photo',{act:'orphan',confirm:true,token:p.token});
  const d=await r.json();assert.equal(r.status,200);assert.equal(d.removed,0);assert.deepEqual(kv.deletes.filter(x=>x.startsWith('ph:p')),[]);
});
test('候选隔离及删除',async()=>{
  const a=await upload(1),b=await upload(2,0);
  assert.equal((await send('apk')).headers.get('x-apk-sha256'),a.sha256);
  assert.equal((await send('admin/apkdel',a)).status,409);await ok('admin/apkdel',b);
  assert.equal(await kv.get('apk:pkg:'+b.sha256),null);
});
test('历史与回滚',async()=>{
  const a=await upload(1);await upload(2);
  for(const v of [a.sha256,a.sha256.slice(0,12)])assert.equal((await (await send('apk?v='+v)).bytes())[2],1);
  await ok('admin/rollback',{});assert.equal((await ok('config')).latest.sha256,a.sha256);
});
test('未知版本',async()=>{await upload(1);const r=await send('apk?v=abcdef123456');assert.equal(r.status,404);assert.equal(r.headers.get('cache-control'),'no-store');});
for(const [range,status,cr] of [['',200,null],['5-9',206,'bytes 5-9/10'],['7-',206,'bytes 7-9/10'],['-3',206,'bytes 7-9/10'],['10-',416,'bytes */10']])test('旧包迁移 Range '+range,async()=>{
  const bytes=new TextEncoder().encode('0123456789').buffer,sha256=Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex');
  await kv.put('apk:blob',bytes);await kv.put('apk:meta',JSON.stringify({sha256}));
  const r=await send('apk?v='+sha256,undefined,range?{range:'bytes='+range}:{});
  assert.equal(r.status,status);assert.equal(r.headers.get('content-range'),cr);assert.equal(r.headers.get('x-apk-sha256'),sha256);
  assert.deepEqual(await kv.get('apk:pkg:'+sha256),bytes);
  if(status!==416){const body=await r.text();assert.equal(body.length,+r.headers.get('content-length'));assert.equal(body,range==='5-9'?'56789':range?'789':'0123456789');}
});
for(const [hash,start,valid] of [['a',2,true],['a',3,false],['b',2,false],['',2,false]])test(`Pages ${hash} ${start}`,async t=>{
  t.mock.method(globalThis,'fetch',async()=>new Response('23',{status:206,headers:{'content-range':`bytes ${start}-3/10`,'content-length':'2','x-apk-sha256':hash.repeat(64)}}));
  const req=new Request('https://local/v1/apk?v=aaaaaaaaaaaa',{headers:{range:'bytes=2-3'}});
  const r=await pages.fetch(req);
  if(valid){
    assert.equal(cache.size,1);assert.equal(await r.text(),'23');
    assert.equal((await pages.fetch(req)).headers.get('x-pages-cache'),'hit');
  }else{
    assert.equal(cache.size,0);assert.equal(r.status,502);
    assert.equal(r.headers.get('cache-control'),'no-store');
  }
});
test('并发最后一席',async()=>{
  await activate('one');await activate('two');
  let n=0;const barrier=Promise.withResolvers();
  kv.onPut=async k=>{if(k.startsWith('dev:')){if(++n===2)barrier.resolve();await barrier.promise;}};
  const res=await Promise.all(['a','b'].map(async fp=>(await send('activate',{id,fp})).json()));
  assert.equal((await kv.list({prefix:'dev:'})).keys.length,3);
  assert.equal(res.filter(x=>x.ticket).length,1);assert.equal(res.find(x=>!x.ticket).reason,'device_limit');
});
test('旧设备迁移、重试及精确解绑',async()=>{
  await kv.put('dev:'+id,JSON.stringify([{fp},{fp:'abcdefgh-two'}]));await activate();await activate();
  const {keys}=await kv.list({prefix:'dev:'+id+':'});assert.equal(keys.length,2);
  assert.equal((await send('admin/revoke-device',{id,fp:'abcdefgh'})).status,400);
  await ok('admin/revoke-device',{id,deviceKey:keys[0].name.split(':')[2]});assert.ok(await kv.get(keys[1].name));
});
test('坏设备拒写',async()=>{await kv.put('dev:'+id,'{');assert.equal((await send('activate',{id,fp})).status,503);assert.equal(kv.data.size,1);});
test('复检直查并写 code',async()=>{
  const {ticket}=await activate();await ok('check',{id,fp,ticket,code:12});assert.equal(JSON.parse(await kv.get('last:'+id)).code,12);assert.ok(!kv.lists.includes('rev:'));
});
test('绑定验票与旧名单迁移',async()=>{
  await kv.put('idx',JSON.stringify([{id:kb}]));assert.equal((await send('kbbind',{id,fp,kb})).status,403);
  await ok('kbbind',{id,fp,kb,ticket:(await activate()).ticket,renameFrom:kb});assert.ok(await kv.get('usr:'+kb));assert.equal(await kv.get('idx'),null);
});
test('名单并写与分页',async()=>{
  await Promise.all([id,kb].map(id=>ok('kbbind',{id,kb},master)));const a=await ok('admin/list?limit=1');assert.equal(a.totalCount,2);assert.notEqual(a.rows[0].id,(await ok('admin/list?cursor='+a.cursor)).rows[0].id);
});
test('满表',async()=>{
  for(let i=0;i<5000;i++)kv.data.set('usr:'+(100000+i),'{}');
  const r=await ok('kbbind',{id,kb},master);assert.equal(r.bound,false);assert.equal(r.capped,true);
});
test('公告交错与撤销保留新增',async()=>{
  await ok('kbbind',{id,kb},master);kv.onPut=async k=>{if(k==='cfg')await ok('admin/rebind-all',{});};
  await ok('admin/config',{notice:'测试'});assert.ok(JSON.parse(await kv.get('rebind:meta')).rebindAt);
  await ok('kbbind',{id:kb,kb:id},master);await ok('admin/rebind-undo',{});assert.equal((await ok('admin/list')).confirmedCount,2);
});
test('强更开关与可达性',async()=>{
  await upload(2);await ok('admin/config',{min:{version:'1.0.2',code:2},enforceVer:false});
  assert.equal((await ok('config?code=1')).min.code,0);await activate();
  assert.equal((await send('admin/config',{min:{code:3},enforceVer:true})).status,409);
  await ok('admin/config',{enforceVer:true});assert.equal((await ok('config?code=1')).force,true);
});
test('预演截断与未知',async()=>{
  for(let i=0;i<41;i++){const id=String(100000+i);await kv.put('usr:'+id,JSON.stringify({id}));}
  const r=await ok('admin/versioncheck',{minCode:1,batchProtocol:'v2'});assert.equal(r.coverageComplete,false);assert.equal(r.unknownCount,40);assert.equal(r.estimatedTotal,41);
});
test('反馈重试及分页',async()=>{
  const b={fp,reqId:'one',text:'测试'};assert.deepEqual(await ok('feedback',b),await ok('feedback',b));
  await ok('feedback',{...b,fp:'b'.repeat(64)},{'cf-connecting-ip':'192.0.2.200'});const r=await ok('admin/feedback?offset=1');assert.equal(r.total,2);assert.equal(r.rows.length,1);
});
