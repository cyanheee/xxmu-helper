import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../server/worker.js';
import worker2 from '../../server/worker.js?instance=2';

const ADMIN_KEY='unit-adm' + 'in-9f3a7c2e5b1d8046';
const SIGN_KEY='unit-sign-7d2b9f4e1c6a8305';
const SECRET_KEY='unit-sec' + 'ret-4c8e1a6f9b2d7035';
const ID='20990000001';
const KB='20990000002';
const KB2='20990000003';
let IP_SEQ=0;

class KV {
  constructor(){ this.data=new Map(); this.meta=new Map(); this.deletes=[]; }
  async get(k){ await this.onGet?.(k); return this.data.get(k)??null; }
  async put(k,v,o={}){ await this.onPut?.(k); this.data.set(k,v); this.meta.set(k,o.metadata); }
  async delete(k){ this.deletes.push(k); this.data.delete(k); }
  async list({prefix='',cursor=0,limit=1000}={}){
    if(this.onList){ const hit=await this.onList(prefix); if(hit) return hit; }
    const names=[...this.data.keys()].filter(n=>n.startsWith(prefix)).sort();
    const end=Number(cursor||0)+limit;
    return {keys:names.slice(Number(cursor||0),end).map(name=>({name,metadata:this.meta.get(name)})),
      cursor:String(end),list_complete:end>=names.length};
  }
}
function fixture(over={}){
  const kv=new KV();
  const cache=new Map();
  globalThis.caches={default:{
    match:k=>cache.get(k.url)?.clone(),
    put:(k,r)=>cache.set(k.url,r.clone()),
    delete:async k=>cache.delete(k.url),
  }};
  const env={AUTH:kv,ADMIN_KEY,SIGN_KEY,SECRET:SECRET_KEY,...over};
  const send=async(path,body,headers={},opts={})=>{
    const bin=body instanceof Uint8Array;
    const method=opts.method||(body===undefined?'GET':'POST');
    const h={'cf-connecting-ip':'198.51.'+(Math.floor(IP_SEQ/250)%250)+'.'+(IP_SEQ++%250)};
    if(path.startsWith('admin/')&&!opts.noMaster&&!headers.authorization&&!headers['x-admin-key']) h['x-admin-key']=ADMIN_KEY;
    Object.assign(h,headers);
    if(method!=='GET'&&!h['content-type']) h['content-type']=bin?'application/octet-stream':'application/json';
    const r=await worker.fetch(new Request('https://local/v1/'+path,{
      method,body:method==='GET'?undefined:(bin?body:JSON.stringify(body)),headers:h}),env);
    const text=await r.text();
    let data=null; try{ data=JSON.parse(text); }catch(e){}
    return {r,status:r.status,data,text};
  };
  const ok=async(...args)=>{const o=await send(...args);assert.equal(o.data?.ok,true,o.text);return o.data;};
  const upload=async(n,publish=1)=>{
    const out=await ok(`admin/upload?ver=1.0.${n}&code=${n}&publish=${publish}`,Uint8Array.of(80,75,...Array(1022).fill(n)));
    return out.apk;
  };
  const login=async scope=>{const d=await ok('admin/login',{scope});return {token:d.token,jti:d.jti,h:{authorization:'Bearer '+d.token}};};
  const activate=async(fp,extra={})=>ok('activate',{id:ID,fp,...extra});
  const photoUpload=async(fp)=>{
    const b=new Uint8Array(1200).fill(65); b[0]=0xff; b[1]=0xd8; b[2]=0xff;
    return send('photo?cap=t',b,{'content-type':'image/jpeg','x-photo-fp':fp});
  };
  return {kv,cache,env,send,ok,upload,login,activate,photoUpload};
}
async function seedUsers(kv,n,kb=KB){
  for(let i=0;i<n;i++){
    const id=String(890000+i);
    const row={id,kb,source:'admin',verifiedBy:'admin'};
    await kv.put('usr:'+id,JSON.stringify(row),{metadata:row});
  }
}
const PK=()=>Uint8Array.of(80,75,...Array(1022).fill(7));

test('C1 旧表单三种 min 哨兵保存成功',async()=>{
  const {ok,upload,send}=fixture();
  await upload(2);
  assert.equal((await ok('admin/config',{min:{code:0,version:'0.0.0'},maxDev:2})).cfg.maxDev,2);
  assert.equal((await ok('admin/config',{min:{code:0,version:'2.0.0'},qq:'123'})).cfg.configuredMin.version,'2.0.0');
  assert.equal((await ok('admin/config',{min:{code:22310,version:''}})).cfg.configuredMin.code,22310);
  // 旧管理台整表保存形态（脱敏 latest + 哨兵 min）
  const r=await send('admin/config',{latest:{version:'1.0.2',code:2,url:'',notes:''},
    min:{code:22310,version:''},qq:'123',maxDev:2,updPolicy:'nag',enforceVer:false});
  assert.equal(r.status,200,r.text);assert.equal(r.data.ok,true);
});

test('C1 关闭强更时哨兵不清空 configuredMin',async()=>{
  const {ok}=fixture();
  await ok('admin/config',{min:{code:1,version:'1.0.0'}});
  const r=await ok('admin/config',{min:{code:0,version:'0.0.0'},enforceVer:false});
  assert.deepEqual(r.cfg.configuredMin,{code:1,version:'1.0.0'});
});

test('C1 开启强更至少一个有效门槛',async()=>{
  const {send}=fixture();
  const r=await send('admin/config',{enforceVer:true,min:{code:0,version:'0.0.0'}});
  assert.equal(r.status,400);assert.equal(r.data.ok,false);
});

test('C2 8 位短 fp 唯一匹配删除并返回 count/devCount',async()=>{
  const {ok,send,kv}=fixture();
  await ok('activate',{id:ID,fp:'device-one'});
  await ok('activate',{id:ID,fp:'device-two'});
  const list=await ok('admin/devices',{id:ID});
  const rows=list.rows;assert.equal(rows.length,2);
  const target=rows[0].deviceKey;
  const r=await ok('admin/revoke-device',{id:ID,fp:target.slice(0,8)});
  assert.equal(r.count,1);assert.equal(r.devCount,1);
  assert.equal(await kv.get('dev:'+ID+':'+target),null);
  assert.ok(await kv.get('dev:'+ID+':'+rows[1].deviceKey));
});

test('C2 短 fp 多匹配 409 / 零匹配 404 / 非十六进制 400',async()=>{
  const {send,kv}=fixture();
  for(const c of ['a','b']){
    const k='abcdef12'+c.repeat(56);
    const row={deviceKey:k,gen:'gen-'+c,firstAt:1000+ (c==='a'?0:1),at:1};
    await kv.put('dev:'+ID+':'+k,JSON.stringify(row),{metadata:row});
  }
  assert.equal((await send('admin/revoke-device',{id:ID,fp:'abcdef12'})).status,409);
  assert.equal((await send('admin/revoke-device',{id:ID,fp:'00000000'})).status,404);
  assert.equal((await send('admin/revoke-device',{id:ID,fp:'abcdefgh'})).status,400);
});

test('C3 旧协议大批重绑返回升级提示且不写入',async()=>{
  const {send,kv}=fixture();
  await seedUsers(kv,101);
  const r=await send('admin/rebind-all',{});
  assert.equal(r.status,200);assert.equal(r.data.ok,false);
  assert.equal(r.data.needUpgrade,true);assert.equal(r.data.truncated,true);
  assert.equal(await kv.get('rebind:meta'),null);
  assert.ok(JSON.parse(await kv.get('usr:890000')).kb);
});

test('C3 小规模旧协议重绑与撤销一次完成',async()=>{
  const {ok,kv}=fixture();
  await seedUsers(kv,3);
  const done=await ok('admin/rebind-all',{});
  assert.equal(done.rows,3);assert.equal(done.hasMore,undefined);
  await ok('admin/rebind-undo',{});
});

test('C3 旧协议名单超限给 truncated 升级提示',async()=>{
  const {send,kv}=fixture();
  await seedUsers(kv,101);
  const r=await send('admin/list');
  assert.equal(r.data.ok,false);assert.equal(r.data.needUpgrade,true);
  assert.equal(r.data.truncated,true);assert.equal(r.data.rows.length,0);
  const modern=await send('admin/list?limit=200');
  assert.equal(modern.data.ok,true);assert.equal(modern.data.totalCount,101);assert.equal(modern.data.rows.length,101);
});

test('C3 旧协议预演不完整返回 ok:false',async()=>{
  const {send,kv}=fixture();
  await seedUsers(kv,41,undefined);
  const legacy=await send('admin/versioncheck',{minCode:1});
  assert.equal(legacy.data.ok,false);assert.equal(legacy.data.needUpgrade,true);
  const modern=await send('admin/versioncheck',{minCode:1,batchProtocol:'v2'});
  assert.equal(modern.data.ok,true);assert.equal(modern.data.coverageComplete,false);
});

test('G1 孤儿 confirm 无 token 400 / 伪造或过期 409',async()=>{
  const {send,kv}=fixture();
  await kv.put('ph:idx','[]');
  await kv.put('ph:p654321','x',{metadata:{at:1}});
  assert.equal((await send('admin/photo',{act:'orphan',confirm:true})).status,400);
  assert.equal((await send('admin/photo',{act:'orphan',confirm:true,token:'a'.repeat(32)})).status,409);
  const p=(await send('admin/photo',{act:'orphan'})).data;
  const key=[...kv.data.keys()].find(k=>k.startsWith('ph:orphan:'));
  const stored=JSON.parse(kv.data.get(key));stored.expiresAt=1;kv.data.set(key,JSON.stringify(stored));
  assert.equal((await send('admin/photo',{act:'orphan',confirm:true,token:p.token})).status,409);
  assert.ok(await kv.get('ph:p654321'));
});

test('G1 空索引大批删除需 ackEmptyIndex',async()=>{
  const {send,kv}=fixture();
  await kv.put('ph:idx','[]');
  for(let i=0;i<6;i++) await kv.put('ph:p10000'+i,'x',{metadata:{at:1}});
  await kv.put('ph:p999999','x',{metadata:{at:Math.floor(Date.now()/1000)}});
  const p=(await send('admin/photo',{act:'orphan'})).data;
  assert.equal(p.candidates.length,6);assert.ok(p.warning);
  assert.equal((await send('admin/photo',{act:'orphan',confirm:true,token:p.token})).status,409);
  const done=await send('admin/photo',{act:'orphan',confirm:true,token:p.token,ackEmptyIndex:true});
  assert.equal(done.status,200);assert.equal(done.data.removed,6);
  assert.ok(await kv.get('ph:p999999'));
});

test('G1 数组形态 k 的坏索引拒绝',async()=>{
  const {send,kv}=fixture();
  await kv.put('ph:idx',JSON.stringify([{k:['p123456'],st:'a'}]));
  await kv.put('ph:p123456','x',{metadata:{at:1}});
  const r=await send('admin/photo',{act:'orphan'});
  assert.equal(r.status,503);
  assert.notEqual((await send('admin/photo',{act:'orphan',confirm:true,token:'b'.repeat(32)})).status,200);
  assert.ok(await kv.get('ph:p123456'));
});

test('G1 confirm 按最新索引取交集不误删',async()=>{
  const {send,kv}=fixture();
  await kv.put('ph:idx','[]');
  await kv.put('ph:p654321','x',{metadata:{at:1}});
  const p=(await send('admin/photo',{act:'orphan'})).data;
  kv.data.set('ph:idx',JSON.stringify([{k:'p654321',st:'a'}]));
  const r=await send('admin/photo',{act:'orphan',confirm:true,token:p.token});
  assert.equal(r.status,200);assert.equal(r.data.removed,0);
  assert.ok(await kv.get('ph:p654321'));
});

test('G1 删除前写 trash 备份并可按 token 恢复',async()=>{
  const {send,kv}=fixture();
  await kv.put('ph:idx','[]');
  await kv.put('ph:p654321','payload-bytes',{metadata:{at:1}});
  const p=(await send('admin/photo',{act:'orphan'})).data;
  const done=(await send('admin/photo',{act:'orphan',confirm:true,token:p.token})).data;
  assert.equal(done.removed,1);
  assert.equal(await kv.get('ph:trash:'+p.token+':p654321'),'payload-bytes');
  const restored=(await send('admin/photo',{act:'orphan_restore',token:p.token})).data;
  assert.equal(restored.restored,1);
  assert.equal(await kv.get('ph:p654321'),'payload-bytes');
});

test('G2 两个上传交错后索引可重建找回两张',async()=>{
  const {ok,kv,env}=fixture();
  const photo2=async fp=>{
    const b=new Uint8Array(1200).fill(66); b[0]=0xff; b[1]=0xd8; b[2]=0xff;
    const r=await worker2.fetch(new Request('https://local/v1/photo?cap=t',{method:'POST',body:b,
      headers:{'content-type':'image/jpeg','x-photo-fp':fp,'cf-connecting-ip':'203.0.113.'+(Math.floor(IP_SEQ/250)%250)+'.'+(IP_SEQ++%250)}}),env);
    return {status:r.status,data:await r.json()};
  };
  let armed=true;
  kv.onPut=async k=>{
    if(k==='ph:idx'&&armed){ armed=false; const b=await photo2('fp-B'); assert.equal(b.data.ok,true,JSON.stringify(b.data)); }
  };
  const b1=new Uint8Array(1200).fill(65); b1[0]=0xff; b1[1]=0xd8; b1[2]=0xff;
  const a=await worker.fetch(new Request('https://local/v1/photo?cap=t',{method:'POST',body:b1,
    headers:{'content-type':'image/jpeg','x-photo-fp':'fp-A','cf-connecting-ip':'203.0.114.1'}}),env);
  assert.equal(a.status,200,await a.clone().text());
  const photos=await ok('admin/photos');
  assert.equal(photos.rows.length,2);
  const beforeApprove=await ok('photos');
  assert.equal(beforeApprove.rows.length,0,'待审核图片不应出现在公开列表');
  for (const row of photos.rows) await ok('admin/photo',{k:row.k,act:'ok'});
  const list=await ok('photos');
  assert.equal(list.rows.length,2,'两张图片审核通过后公开可见');
});

test('D1 陈旧列表不误删旧设备，同 fp 重入直接续票',async()=>{
  const {ok,send,kv,activate}=fixture();
  await ok('admin/config',{maxDev:1});
  const first=await activate('device-A');
  const keyA='dev:'+ID+':'+(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('device-A')).then(b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('')));
  assert.ok(await kv.get(keyA));
  // 模拟 list 始终为空（陈旧视图）
  kv.onList=async prefix=>prefix.startsWith('dev:')?{keys:[],cursor:'',list_complete:true}:null;
  const again=await activate('device-A');
  assert.equal(again.ok,true);assert.ok(again.ticket);
  assert.ok(await kv.get(keyA));
  // 另一台新设备在陈旧视图下最多是软配额超额，绝不删除已存在的旧设备
  const other=await activate('device-B');
  assert.equal(other.ok,true);
  assert.ok(await kv.get(keyA));
  kv.onList=null;
  const third=await send('activate',{id:ID,fp:'device-C'});
  assert.equal(third.data.ok,false);assert.equal(third.data.reason,'device_limit');
  assert.ok(await kv.get(keyA));
});

test('D2 大表迁移按游标分批，migrate-step 可继续',async()=>{
  const {send,kv}=fixture();
  const old=[];for(let i=0;i<120;i++) old.push({id:String(890000+i),kb:KB});
  await kv.put('idx',JSON.stringify(old));
  const first=await send('admin/list?limit=200');
  assert.equal(first.data.ok,true);
  assert.equal(first.data.totalCount,50);
  assert.ok(await kv.get('idx'));
  assert.equal(parseInt(await kv.get('mig:cursor'),10),50);
  const step1=await send('admin/migrate-step',{});
  assert.equal(step1.data.ok,true);assert.equal(step1.data.done,false);assert.equal(step1.data.cursor,100);
  const step2=await send('admin/migrate-step',{});
  assert.equal(step2.data.done,true);
  assert.equal(await kv.get('idx'),null);
  const final=await send('admin/list?limit=200');
  assert.equal(final.data.totalCount,120);
});

test('D2 旧 kb:1 迁移标 self 且不当作已确认',async()=>{
  const {send,kv}=fixture();
  await kv.put('idx',JSON.stringify([{id:ID,kb:1,source:'admin'}]));
  const r=await send('admin/list?limit=100');
  assert.equal(r.data.ok,true);
  const row=r.data.rows.find(x=>x.id===ID);
  assert.equal(row.source,'self');assert.equal(row.kb,undefined);assert.equal(row.verified,false);
  assert.equal(r.data.confirmedCount,0);
});

test('R1 上传 base 非受信域 400',async()=>{
  const {send}=fixture();
  const r=await send('admin/upload?ver=1.0.1&code=1&publish=0&base='+encodeURIComponent('https://evil.example'),PK());
  assert.equal(r.status,400);
});

test('R1 config latest.url 与 sha 不匹配 400，受信地址被规范化',async()=>{
  const {send,ok,upload}=fixture();
  const apk=await upload(2);
  const bad=await send('admin/config',{latest:{url:'https://local/v1/apk?v=aaaaaaaaaaaa'}});
  assert.equal(bad.status,400);
  const good=await ok('admin/config',{latest:{url:'https://xxmu-auth.pages.dev/v1/apk?v='+apk.sha256.slice(0,12)}});
  assert.equal(good.cfg.latest.url,'https://local/v1/apk?v='+apk.sha256.slice(0,12));
  assert.equal(good.cfg.latest.sha256,apk.sha256);
});

test('R1 强更 min 必须与 latest 配套',async()=>{
  const {send,upload}=fixture();
  await upload(2);
  assert.equal((await send('admin/config',{enforceVer:true,min:{code:5,version:'9.9.9'}})).status,409);
  const okr=await send('admin/config',{enforceVer:true,min:{code:2,version:'1.0.2'}});
  assert.equal(okr.data.ok,true);
});

test('R2 rollback 审计失败仍成功带 warning 且 opId 幂等',async()=>{
  const {send,upload,ok,kv}=fixture();
  const a=await upload(1);const b=await upload(2);
  const orig=kv.put.bind(kv);
  let failAudit=true;
  kv.put=async(k,v,o)=>{ if(failAudit&&String(k).startsWith('audit:')) throw new Error('audit down'); return orig(k,v,o); };
  const body={targetSha:a.sha256,currentSha:b.sha256,opId:'op-rb-1'};
  const r=await send('admin/rollback',body);
  assert.equal(r.status,200,r.text);assert.equal(r.data.ok,true);
  assert.equal(r.data.latest.sha256,a.sha256);assert.ok(r.data.warning);
  const cfg=await ok('config');assert.equal(cfg.latest.sha256,a.sha256);
  assert.ok(await kv.get('apk:op:op-rb-1'));
  failAudit=false;
  const retry=await send('admin/rollback',body);
  assert.equal(retry.status,200,r.text);assert.equal(retry.data.latest.sha256,a.sha256);
});

test('R2 rollback 乐观并发校验与目标校验',async()=>{
  const {send,upload}=fixture();
  const a=await upload(1);const b=await upload(2);
  assert.equal((await send('admin/rollback',{targetSha:a.sha256,currentSha:'0'.repeat(64)})).status,409);
  assert.equal((await send('admin/rollback',{targetSha:'f'.repeat(64)})).status,409);
  const cfg=await send('config');assert.equal(cfg.data.latest.sha256,b.sha256);
});

test('R2 publish 切换只写一次 cfg',async()=>{
  const {send,upload,kv}=fixture();
  await upload(1,0);const b=await upload(2,0);
  let cfgWrites=0;const orig=kv.put.bind(kv);
  kv.put=async(k,v,o)=>{if(k==='cfg')cfgWrites++;return orig(k,v,o);};
  const r=await send('admin/publish',{sha256:b.sha256});
  assert.equal(r.data.ok,true);assert.equal(cfgWrites,1);
  assert.equal(r.data.latest.sha256,b.sha256);assert.equal(r.data.sha256,b.sha256);assert.ok(r.data.version);
});

test('R3 非法 v 返回 404 no-store，8 位旧前缀保持兼容',async()=>{
  const {send,upload}=fixture();
  const apk=await upload(2);
  for(const v of ['nothexzz','123456789012','zzzzzzzz']){
    const r=await send('apk?v='+v);
    assert.equal(r.status,404,v);assert.equal(r.r.headers.get('cache-control'),'no-store');
  }
  const legacy=await send('apk?v=abcdef12');
  assert.equal(legacy.status,200);assert.equal(legacy.r.headers.get('cache-control'),'no-cache');
  assert.equal(legacy.r.headers.get('x-apk-sha256'),apk.sha256);
});

test('S1 review 禁止身份与发布操作，公告响应裁剪',async()=>{
  const {send,login}=fixture();
  const review=await login('review');
  for(const [p,b] of [['kbbind',{id:ID,kb:KB}],['admin/kbfix',{id:ID,kb:KB}],['admin/admins',{act:'list'}],
    ['admin/grant',{ids:[ID]}],['admin/revoke',{ids:[ID]}],['admin/revoke-session',{scope:'review'}],
    ['admin/rebind-all',{batchProtocol:'v2'}],['admin/publish',{sha256:'a'.repeat(64)}],['admin/upload',PK()]]){
    const r=await send(p,b,review.h);
    assert.equal(r.status,403,p+' '+r.text);
  }
  const r=await send('admin/config',{notice:'公告'},review.h);
  assert.equal(r.status,200,r.text);
  assert.ok(r.data.cfg.thanks===undefined);
  assert.equal(r.data.cfg.notice,'公告');
  assert.equal('prevReleases' in r.data.cfg,false);
  assert.equal('release' in r.data.cfg,false);
});

test('S1 release 禁止身份管理，允许包操作',async()=>{
  const {send,login}=fixture();
  const release=await login('release');
  for(const [p,b] of [['admin/revoke',{ids:[ID]}],['admin/grant',{ids:[ID]}],['admin/admins',{act:'list'}],
    ['admin/kbfix',{id:ID,kb:KB}],['admin/revoke-device',{id:ID,deviceKey:'a'.repeat(64)}],
    ['admin/rebind-all',{batchProtocol:'v2'}],['kbbind',{id:ID,kb:KB}]]){
    assert.equal((await send(p,b,release.h)).status,403,p);
  }
  assert.equal((await send('admin/publish',{sha256:'a'.repeat(64)},release.h)).status,409);
  assert.equal((await send('admin/config',{maxDev:2},release.h)).data.ok,true);
  assert.equal((await send('admin/config',{notice:'x'},release.h)).status,403);
});

test('S1 普通票据/自报不能覆盖管理员确认的 kb，source 与 verified 分列',async()=>{
  const {send,ok,kv,activate}=fixture();
  await ok('kbbind',{id:ID,kb:KB},{'x-admin-key':ADMIN_KEY});
  const ticket=(await activate('device-A')).ticket;
  const blocked=await send('kbbind',{id:ID,kb:KB2,fp:'device-A',ticket});
  assert.equal(blocked.data.ok,true);assert.equal(blocked.data.bound,false);assert.equal(blocked.data.locked,true);
  let row=JSON.parse(await kv.get('usr:'+ID));
  assert.equal(row.kb,KB);assert.equal(row.source,'admin');assert.equal(row.verifiedBy,'admin');
  const same=await send('kbbind',{id:ID,kb:KB,fp:'device-A',ticket});
  assert.equal(same.data.changed,false);
  // 另一个未确认学号：票据补报只落到 pending
  const id2='20990000099';
  await ok('activate',{id:id2,fp:'device-B'});
  const t2=(await ok('activate',{id:id2,fp:'device-B'})).ticket;
  const rep=await send('kbbind',{id:id2,kb:KB2,fp:'device-B',ticket:t2});
  assert.equal(rep.data.ok,true);
  row=JSON.parse(await kv.get('usr:'+id2));
  assert.equal(row.source,'ticket');assert.equal(row.verified,false);assert.equal(row.verifiedBy,'ticket');
});

test('S2 按 jti 精确撤销单人管理会话',async()=>{
  const {send,login}=fixture();
  const s1=await login('review');
  const s2=await login('review');
  const r=await send('admin/revoke-session',{scope:'review',jti:s1.jti});
  assert.equal(r.data.ok,true);assert.equal(r.data.revoked,1);
  assert.equal((await send('admin/photos',undefined,s1.h)).status,403);
  assert.equal((await send('admin/photos',undefined,s2.h)).status,200);
  assert.equal((await send('admin/revoke-session',{scope:'review',jti:'no-such-jti-123'})).status,404);
});

test('S2 增删管理员后既有管理会话失效',async()=>{
  const {send,login}=fixture();
  const s=await login('review');
  await send('admin/admins',{act:'add',ids:[ID]});
  assert.equal((await send('admin/photos',undefined,s.h)).status,403);
  const s2=await login('review');
  await send('admin/admins',{act:'del',ids:[ID]});
  assert.equal((await send('admin/photos',undefined,s2.h)).status,403);
});

test('S2 被停用管理员的管理票失效，主口令仍可登录',async()=>{
  const {send,ok,login,activate}=fixture();
  await ok('admin/admins',{act:'add',ids:[ID]});
  const tk=await activate('device-A',{akey:ADMIN_KEY});
  assert.equal(tk.role,'admin');
  assert.equal((await send('check',{id:ID,fp:'device-A',ticket:tk.ticket})).data.ok,true);
  await ok('admin/revoke',{ids:[ID]});
  const checked=await send('check',{id:ID,fp:'device-A',ticket:tk.ticket});
  assert.equal(checked.data.ok,false);assert.equal(checked.data.reason,'revoked');
  const again=await login('review');assert.ok(again.token);
});

test('S3 弱/相同密钥 500 且写前无半写入',async()=>{
  const bad1=fixture({SIGN_KEY:'short-key'});
  const r1=await bad1.send('admin/config',{notice:'x'});
  assert.equal(r1.status,500);assert.equal(await bad1.kv.get('cfg'),null);
  assert.equal((await bad1.send('admin/login',{scope:'review'})).status,500);
  const act=await bad1.send('activate',{id:ID,fp:'device-A'});
  assert.equal(act.status,500);assert.equal(await bad1.kv.get('dev:'+ID),null);
  const bad2=fixture({SIGN_KEY:ADMIN_KEY});
  assert.equal((await bad2.send('admin/login',{scope:'review'})).status,500);
  const bad3=fixture({ADMIN_KEY:''});
  assert.equal((await bad3.send('admin/config',{notice:'x'})).status,500);
});

test('S3 _diag 不因伪造管理员头变化',async()=>{
  const {send}=fixture();
  const a=await send('_diag');
  const b=await send('_diag',undefined,{'x-admin-key':'whatever'});
  assert.deepEqual(a.data,b.data);
  assert.equal(a.data.ok,true);assert.equal(a.data.ver,4);
  assert.equal('viaProxy' in a.data,false);assert.equal('ipForwarded' in a.data,false);
});

test('S4 同 opId 同 body 缓存、异 body 409',async()=>{
  const {send}=fixture();
  const r1=await send('admin/config',{notice:'A',opId:'op-1'});
  const r2=await send('admin/config',{notice:'A',opId:'op-1'});
  assert.equal(r1.data.ok,true);assert.equal(r2.data.ok,true);assert.deepEqual(r1.data,r2.data);
  const r3=await send('admin/config',{notice:'B',opId:'op-1'});
  assert.equal(r3.status,409);
  const r4=await send('admin/config',{notice:'C'},{'idempotency-key':'op-h'});
  const r5=await send('admin/config',{notice:'D'},{'idempotency-key':'op-h'});
  assert.equal(r4.data.ok,true);assert.equal(r5.status,409);
});

test('S4 匿名反馈同 reqId 不同内容互不串',async()=>{
  const {send,ok}=fixture();
  const a=await ok('feedback',{text:'第一条留言',reqId:'r-1'});
  const b=await ok('feedback',{text:'第二条留言',reqId:'r-1'});
  assert.notEqual(a.k,b.k);
  const list=await ok('admin/feedback?offset=0');
  assert.equal(list.total,2);
});

test('S5 设备重新登记后旧票失效，新票有效',async()=>{
  const {ok,send,activate,kv}=fixture();
  const first=await activate('device-A');
  const dev=(await ok('admin/devices',{id:ID})).rows[0].deviceKey;
  await ok('admin/revoke-device',{id:ID,deviceKey:dev});
  assert.equal((await send('check',{id:ID,fp:'device-A',ticket:first.ticket})).data.ok,false);
  const second=await activate('device-A');
  assert.equal((await send('check',{id:ID,fp:'device-A',ticket:first.ticket})).data.reason,'bad_ticket');
  assert.equal((await send('check',{id:ID,fp:'device-A',ticket:second.ticket})).data.ok,true);
  // 升级前的无 dg 旧格式票直接失效
  const exp=Math.floor(Date.now()/1000)+3600;
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',enc.encode(SIGN_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const sig=[...new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(ID+'|device-A|'+exp)))].map(x=>x.toString(16).padStart(2,'0')).join('');
  const legacy=await send('check',{id:ID,fp:'device-A',ticket:exp+'.'+sig});
  assert.equal(legacy.data.ok,false);assert.equal(legacy.data.reason,'bad_ticket');
});

test('S6 落库配置类型异常 503 且保留原值；state 坏记录标 unknown',async()=>{
  const {send,kv}=fixture();
  const raw=JSON.stringify({enforceVer:'false'});
  await kv.put('cfg',raw);
  assert.equal((await send('config')).status,503);
  assert.equal((await send('admin/config',{notice:'x'})).status,503);
  assert.equal(await kv.get('cfg'),raw);
  await kv.put('cfg',JSON.stringify({maxDev:99}));
  assert.equal((await send('config')).status,503);
  await kv.put('cfg',JSON.stringify({}));
  await kv.put('lic:'+ID,'{');
  await kv.put('last:'+ID,'not-json');
  const st=await send('admin/state',{ids:[ID]});
  assert.equal(st.data.ok,true);assert.equal(st.data.partial,true);
  const row=st.data.rows[0];
  assert.equal(row.granted,null);assert.equal(row.licUnknown,true);
  assert.equal(row.lastUnknown,true);assert.equal(row.last,null);
});
