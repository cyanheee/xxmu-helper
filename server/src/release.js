const positive=n=>Number.isSafeInteger(n)&&n>0;
const version=v=>typeof v==='string'&&/^\d{1,8}(\.\d{1,8}){1,3}$/.test(v);
const APK_TRUSTED_ORIGINS=['https://xxmu-auth.pages.dev','https://xxmu-auth.yg-xxmu.workers.dev','https://xxmu-auth.yg-xxmu.workers.dev'];
function urlOf(s){try{const u=new URL(String(s||''));return u.protocol==='https:'?u:null;}catch(e){return null;}}
function trustedOrigin(env,s){
  const u=urlOf(s); if(!u) return '';
  const o=u.origin;
  if (APK_TRUSTED_ORIGINS.includes(o)) return o;
  for (const k of ['ADMIN_ORIGIN','APK_ORIGIN']) {
    const v=urlOf(env[k]); if (v&&v.origin===o) return o;
  }
  return '';
}
// 服务端根据 sha256 生成规范下载地址，不信任客户端传来的任意地址。
function canonicalApkUrl(env,sha256,hint){
  const u=urlOf(hint);
  const origin=u&&u.pathname==='/v1/apk'?u.origin:(trustedOrigin(env,hint)||APK_TRUSTED_ORIGINS[0]);
  return origin+'/v1/apk?v='+String(sha256).slice(0,12);
}
function thresholdValid(m){
  return !!m&&(m.code>0||(version(m.version)&&m.version!=='0.0.0'));
}
function normalizeMin(input){
  requireThat(plain(input),400,'最低版本配置不合法');
  requireThat(Object.keys(input).every(k=>k==='code'||k==='version'),400,'最低版本配置不合法');
  const code=input.code, ver=input.version;
  requireThat(Number.isSafeInteger(code)&&code>=0,400,'最低版本编号不合法');
  requireThat(typeof ver==='string'&&(ver===''||version(ver)),400,'最低版本号不合法');
  if (code===0) return {code:0,version:(ver===''||ver==='0.0.0')?'0.0.0':ver};
  return {code,version:ver===''?'0.0.0':ver};
}
function isForcedUpdate(cfg,code,ver) {
  return cfg.enforceVer===true && (cmpVer(ver,cfg.min.version)<0 ||
    (cfg.min.code>0 && (code>0?code<cfg.min.code:!ver)));
}
const blockOld=(cfg,ver,code)=>isForcedUpdate(cfg,code,ver)?`请更新到 v${cfg.min.version} 后再使用`:null;
async function getCfg(env) {
  const c=await get(env,'cfg')||{};
  for (const k of ['latest','min','release']) if (k in c) requireThat(plain(c[k]),503);
  if (c.release) {
    requireThat(sha(c.release.sha256),503);
    if ('code' in c.release) requireThat(Number.isSafeInteger(c.release.code)&&c.release.code>=0,503);
    if ('version' in c.release) requireThat(typeof c.release.version==='string',503);
    if ('url' in c.release) requireThat(typeof c.release.url==='string',503);
  }
  if ('prevReleases' in c) requireThat(Array.isArray(c.prevReleases)&&c.prevReleases.every(x=>plain(x)&&sha(x.sha256)),503);
  if ('enforceVer' in c) requireThat(typeof c.enforceVer==='boolean',503);
  if ('requireGrant' in c) requireThat(typeof c.requireGrant==='boolean',503);
  if ('maxDev' in c) requireThat(Number.isSafeInteger(c.maxDev)&&c.maxDev>=1&&c.maxDev<=10,503);
  if ('updPolicy' in c) requireThat(typeof c.updPolicy==='string'&&['once','nag'].includes(c.updPolicy),503);
  for (const k of ['qq','notice','noticeTitle']) if (k in c) requireThat(typeof c[k]==='string',503);
  if ('noticeAt' in c) requireThat(Number.isSafeInteger(c.noticeAt)&&c.noticeAt>=0,503);
  if ('rebindAt' in c) requireThat(Number.isSafeInteger(c.rebindAt)&&c.rebindAt>=0,503);
  if ('min' in c) {
    requireThat(Number.isSafeInteger(c.min.code)&&c.min.code>=0&&typeof c.min.version==='string'&&
      (c.min.version===''||version(c.min.version)),503);
  }
  if ('latest' in c) {
    const l=c.latest;
    if ('code' in l) requireThat(Number.isSafeInteger(l.code)&&l.code>=0,503);
    for (const k of ['version','url','notes','sha256']) if (k in l) requireThat(typeof l[k]==='string',503);
    if ('size' in l) requireThat(Number.isSafeInteger(l.size)&&l.size>=0,503);
  }
  return {...DEFAULT_CFG,...c,latest:{...DEFAULT_CFG.latest,...c.latest},min:{...DEFAULT_CFG.min,...c.min}};
}
async function active(env,c) {
  if (c.release) return c.release;
  const old=await get(env,'apk:meta');
  if (!old&&!sha(c.latest.sha256)) return null;
  const hash=c.latest.sha256||old.sha256;
  requireThat(sha(hash),503);
  const meta=old?.sha256===hash?old:{};
  return {...c.latest,...meta,version:meta.version||meta.ver||c.latest.version,sha256:hash};
}
async function packageBytes(env,r) {
  const key='apk:pkg:'+r.sha256;
  let bytes=await env.AUTH.get(key,'arrayBuffer');
  if (!bytes) {
    const old=await get(env,'apk:meta');
    requireThat(old?.sha256===r.sha256,503,'安装包暂不可用');
    bytes=await env.AUTH.get('apk:blob','arrayBuffer');
    requireThat(bytes&&await digest(bytes)===r.sha256,503);
    await env.AUTH.put(key,bytes);
    await put(env,'apk:meta:'+r.sha256,r);
  } else requireThat(await digest(bytes)===r.sha256,503);
  return bytes;
}
async function handleApk(req,env) {
  const cfg=await getCfg(env), current=await active(env,cfg);
  const raw=new URL(req.url).searchParams.get('v');
  // 不带 v：当前包的旧链接，保持兼容
  if (raw===null) {
    requireThat(current,404,'暂无可用安装包');
    const produce=async()=>apkResponse(req,await packageBytes(env,current),current,false);
    return produce();
  }
  const v=raw.trim().toLowerCase();
  requireThat(v!==''&&/^[a-f0-9]+$/.test(v)&&[8,12,64].includes(v.length),404,'下载链接无效，请重新获取');
  const list=[current,...cfg.prevReleases||[]].filter(Boolean);
  // 8 位旧前缀：历史兼容，不报错；能唯一匹配就用它，否则仍给当前包（永不缓存）
  if (v.length===8) {
    const hits=list.filter(r=>r.sha256.startsWith(v));
    const r=hits.length===1?hits[0]:current;
    requireThat(r,404,'该版本暂不可用，请重新获取下载链接');
    const produce=async()=>apkResponse(req,await packageBytes(env,r),r,false);
    return produce();
  }
  const matches=list.filter(r=>r.sha256.startsWith(v));
  requireThat(matches.length===1&&matches[0],404,'该版本暂不可用，请重新获取下载链接');
  const r=matches[0];
  const produce=async()=>apkResponse(req,await packageBytes(env,r),r,true);
  return !req.headers.has('range')?edgeCache(req,31536000,produce,{sha256:r.sha256}):produce();
}
async function handleConfig(req,env) {
  const c=await getCfg(env), q=new URL(req.url).searchParams;
  const force=(q.has('code')||q.has('ver'))&&isForcedUpdate(c,Number(q.get('code')),q.get('ver'));
  return json({ok:true,latest:c.latest,min:c.enforceVer===true?c.min:DEFAULT_CFG.min,configuredMin:c.min,
    enforceVer:c.enforceVer===true,force,forceReason:force?'too_old':'',maxDev:maxDev(c),qq:c.qq,
    notice:c.notice,noticeTitle:c.noticeTitle,noticeAt:c.noticeAt,updPolicy:c.updPolicy,
    apk:await active(env,c),ts:now()});
}
function validatePatch(target,patch,fields) {
  requireThat(plain(patch));
  for (const [key,value] of Object.entries(patch)) {
    requireThat(Object.hasOwn(fields,key)&&fields[key](value));
    target[key]=value;
  }
}
const text=v=>typeof v==='string', bool=v=>typeof v==='boolean';
function cfgView(c,scope) {
  if (!scope||scope==='all') return {...c,configuredMin:c.min};
  return {latest:c.latest,min:c.min,configuredMin:c.min,enforceVer:c.enforceVer===true,
    maxDev:maxDev(c),qq:c.qq,notice:c.notice,noticeTitle:c.noticeTitle,noticeAt:c.noticeAt,
    updPolicy:c.updPolicy,requireGrant:c.requireGrant===true};
}
async function saveConfig(env,c) {
  if (c.enforceVer===true) {
    requireThat(thresholdValid(c.min),400,'开启强制更新前请至少设置一个有效门槛');
    const r=await active(env,c);
    requireThat(r&&r.url&&r.code>=0&&version(r.version),409,'请先发布对应的安装包');
    requireThat(r.code>=c.min.code&&cmpVer(r.version,c.min.version)>=0,409,'最低版本不能高于可下载版本');
    const u=urlOf(r.url);
    requireThat(u&&u.pathname==='/v1/apk'&&u.searchParams.get('v')===String(r.sha256).slice(0,12),409,'安装包下载地址异常，请重新发布');
    await packageBytes(env,r);
  }
  await put(env,'cfg',c);
}
async function handleSetCfg(req,env) {
  const c=await getCfg(env),body=env.body||{};
  const {latest,min,opId,...patch}=body;
  void opId;
  if ((patch.notice!==undefined&&patch.notice!==c.notice)||(patch.noticeTitle!==undefined&&patch.noticeTitle!==c.noticeTitle)) {
    c.noticeAt=(patch.notice??c.notice)?now():0;
  }
  validatePatch(c,patch,{notice:text,noticeTitle:text,noticeAt:n=>n===0||positive(n),qq:text,
    maxDev:n=>positive(n)&&n<=10,enforceVer:bool,requireGrant:bool,updPolicy:s=>['once','nag'].includes(s)});
  if (min!==undefined) {
    requireThat(plain(min),400,'最低版本配置不合法');
    requireThat(Object.keys(min).every(k=>k==='code'||k==='version'),400,'最低版本配置不合法');
    const hasCode=Object.hasOwn(min,'code'), hasVer=Object.hasOwn(min,'version');
    requireThat(hasCode||hasVer,400,'最低版本配置不合法');
    // 只给 code 的局部补丁保持旧接口语义（沿用已存 version）；code:0 单独出现仍视为非法
    if (hasCode&&!hasVer) requireThat(Number.isSafeInteger(min.code)&&min.code>0,400,'最低版本编号不合法');
    if (!hasCode&&hasVer) requireThat(typeof min.version==='string',400,'最低版本号不合法');
    const nm=normalizeMin({code:hasCode?min.code:c.min.code,version:hasVer?min.version:c.min.version});
    // 旧管理台在关闭强更时会把 min 以 {code:0,version:'0.0.0'} 的哨兵整表回写；不要因此清掉已配置门槛
    const sentinel=nm.code===0&&nm.version==='0.0.0';
    if (!(sentinel&&c.enforceVer!==true)) c.min=nm;
  }
  if (c.enforceVer===true) requireThat(thresholdValid(c.min),400,'开启强制更新前请至少设置一个有效门槛');
  if (latest!==undefined) {
    requireThat(plain(latest),400);
    const allowed=['version','code','notes','size','sha256','url'];
    requireThat(Object.keys(latest).every(k=>allowed.includes(k)),400);
    const l={...latest};
    if ('version' in l) requireThat(version(l.version),400,'版本号不合法');
    if ('code' in l) requireThat(positive(l.code),400);
    if ('notes' in l) requireThat(text(l.notes),400);
    if ('size' in l) requireThat(positive(l.size),400);
    if ('sha256' in l) requireThat(sha(l.sha256),400);
    if ('url' in l) requireThat(text(l.url)&&(l.url===''||/^https:\/\/[^\s]+$/.test(l.url)),400,'下载地址不合法');
    const r=await active(env,c);
    const cand={...c.latest,...l};
    requireThat(r&&['sha256','code','version','size'].every(k=>r[k]===cand[k]),409,'请先发布对应安装包');
    if ('url' in l&&l.url!=='') {
      const u=urlOf(l.url);
      requireThat(u&&u.pathname==='/v1/apk',400,'下载地址必须是安装包接口');
      const v=u.searchParams.get('v')||'';
      requireThat(v&&cand.sha256&&cand.sha256.startsWith(v),400,'下载地址与安装包摘要不一致');
    }
    const canonical=canonicalApkUrl(env,cand.sha256,r.url);
    c.latest={...c.latest,...l,url:canonical};
    if (c.release) c.release={...c.release,...c.latest};
  }
  await saveConfig(env,c);
  let warning='';
  try { await audit(env,'config',[]); } catch(e) { warning='审计记录写入失败'; }
  return json({ok:true,cfg:cfgView(c,env.scope),...(warning?{warning}:{})});
}
async function publish(env,hash,notes,opts) {
  const o=opts||{};
  requireThat(sha(hash)&&(notes===undefined||text(notes)));
  const c=await getCfg(env), old=await active(env,c);
  if (o.currentSha!==undefined) requireThat((old?.sha256||'')===o.currentSha,409,'线上版本已变化，请刷新后重试');
  if (old&&!c.release) await packageBytes(env,old);
  const history=[old,...c.prevReleases||[]].filter(Boolean);
  const r=history.find(x=>x.sha256===hash)||await get(env,'apk:meta:'+hash);
  requireThat(r&&r.sha256===hash&&version(r.version)&&positive(r.code),409,'找不到这个安装包');
  requireThat((await packageBytes(env,r)).byteLength===r.size,409);
  const rel={...r,notes:notes??r.notes??c.latest.notes,at:now(),url:canonicalApkUrl(env,hash,r.url)};
  c.release=c.latest=rel;
  c.prevReleases=history.filter(x=>x.sha256!==hash).slice(0,3);
  // 切换与历史在同一次 cfg 写入中提交
  await put(env,'cfg',c);
  let warning='';
  try { await audit(env,o.act||'publish',[]); } catch(e) { warning='审计记录写入失败'; }
  const result={ok:true,latest:rel,sha256:rel.sha256,version:rel.version,opId:o.opId||'',...(warning?{warning}:{})};
  if (o.opId) { try { await put(env,'apk:op:'+o.opId,result,{expirationTtl:7*DAY}); } catch(e) {} }
  return result;
}
async function handleUploadApk(req,env,url) {
  const q=url.searchParams,ver=q.get('ver'),code=Number(q.get('code'));
  const baseRaw=q.get('base')||url.origin;
  const bu=urlOf(baseRaw);
  requireThat(version(ver)&&positive(code)&&bu&&(bu.pathname==='/'||bu.pathname==='')&&!bu.search,400,'上传参数不合法');
  requireThat(bu.origin===url.origin||!!trustedOrigin(env,bu.origin),400,'上传地址必须是受信域名');
  const base=bu.origin;
  const buf=await req.arrayBuffer(), head=new Uint8Array(buf);
  requireThat(buf.byteLength>=1024&&head[0]===80&&head[1]===75,400,'这不是 APK 文件');
  const hash=await digest(buf), key='apk:meta:'+hash;
  let meta=await get(env,key);
  if (!meta) {
    meta={name:(q.get('name')||'app.apk').slice(0,80),version:ver,ver,code,sha256:hash,size:buf.byteLength,
      url:base+'/v1/apk?v='+hash.slice(0,12),at:now()};
    await env.AUTH.put('apk:pkg:'+hash,buf);
    await put(env,key,meta);
  }
  requireThat(meta.version===ver&&meta.code===code,409);
  await audit(env,'upload',[]);
  const published=q.get('publish')==='1'?await publish(env,hash):null;
  return json({ok:true,apk:meta,latest:published?published.latest:null});
}
async function handleApkDel(req,env) {
  const hash=env.body.sha256,c=await getCfg(env);
  requireThat(sha(hash));
  requireThat(![await active(env,c),c.latest,...c.prevReleases||[]].some(r=>r?.sha256===hash),409,'该版本仍在使用');
  await env.AUTH.delete('apk:meta:'+hash);
  await env.AUTH.delete('apk:pkg:'+hash);
  await audit(env,'apkdel',[]);
  return json({ok:true});
}
