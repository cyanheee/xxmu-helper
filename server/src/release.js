const positive=n=>Number.isSafeInteger(n)&&n>0;
const version=v=>typeof v==='string'&&/^\d{1,8}(\.\d{1,8}){1,3}$/.test(v);
function isForcedUpdate(cfg,code,ver) {
  return cfg.enforceVer===true && (cmpVer(ver,cfg.min.version)<0 ||
    (cfg.min.code>0 && (code>0?code<cfg.min.code:!ver)));
}
const blockOld=(cfg,ver,code)=>isForcedUpdate(cfg,code,ver)?`请更新到 v${cfg.min.version} 后再使用`:null;
async function getCfg(env) {
  const c=await get(env,'cfg')||{};
  for (const k of ['latest','min','release']) if (k in c) requireThat(plain(c[k]),503);
  if (c.release) requireThat(sha(c.release.sha256),503);
  if ('prevReleases' in c) requireThat(Array.isArray(c.prevReleases)&&c.prevReleases.every(x=>sha(x?.sha256)),503);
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
  const v=new URL(req.url).searchParams.get('v')?.toLowerCase();
  const pinned=/^(?:[a-f0-9]{12}|[a-f0-9]{64})$/.test(v);
  const matches=pinned?[current,...cfg.prevReleases||[]].filter(r=>r?.sha256.startsWith(v)):[current];
  requireThat(matches.length===1&&matches[0],404,'该版本暂不可用，请重新获取下载链接');
  const r=matches[0];
  const produce=async()=>apkResponse(req,await packageBytes(env,r),r,pinned);
  return pinned&&!req.headers.has('range')?edgeCache(req,31536000,produce,{sha256:r.sha256}):produce();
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
async function saveConfig(env,c) {
  if (c.enforceVer===true) {
    const r=await active(env,c);
    requireThat(r&&r.url&&r.code>=c.min.code&&cmpVer(r.version,c.min.version)>=0,409,'最低版本不能高于可下载版本');
    await packageBytes(env,r);
  }
  await put(env,'cfg',c);
}
async function handleSetCfg(req,env) {
  const c=await getCfg(env),{latest,min,opId,...patch}=env.body;
  if ((patch.notice!==undefined&&patch.notice!==c.notice)||(patch.noticeTitle!==undefined&&patch.noticeTitle!==c.noticeTitle)) {
    c.noticeAt=(patch.notice??c.notice)?now():0;
  }
  validatePatch(c,patch,{notice:text,noticeTitle:text,noticeAt:n=>n===0||positive(n),qq:text,
    maxDev:n=>positive(n)&&n<=10,enforceVer:bool,requireGrant:bool,updPolicy:s=>['once','nag'].includes(s)});
  if (min!==undefined) validatePatch(c.min,min,{code:positive,version});
  if (latest!==undefined) {
    const r=await active(env,c);
    validatePatch(c.latest,latest,{version,code:positive,notes:text,size:positive,sha256:sha,url:v=>text(v)&&/^https:\/\/[^\s]+$/.test(v)});
    requireThat(r&&['sha256','code','version','size'].every(k=>r[k]===c.latest[k]),409,'请先发布对应安装包');
    if (c.release) c.release={...c.release,...c.latest};
  }
  await saveConfig(env,c);
  await audit(env,'config',[]);
  return json({ok:true,cfg:c});
}
async function publish(env,hash,notes) {
  requireThat(sha(hash)&&(notes===undefined||text(notes)));
  const c=await getCfg(env), old=await active(env,c);
  if (old&&!c.release) await packageBytes(env,old);
  const history=[old,...c.prevReleases||[]].filter(Boolean);
  const r=history.find(x=>x.sha256===hash)||await get(env,'apk:meta:'+hash);
  requireThat(r&&r.sha256===hash&&version(r.version)&&positive(r.code),409);
  requireThat((await packageBytes(env,r)).byteLength===r.size,409);
  c.release=c.latest={...r,notes:notes??r.notes??c.latest.notes,at:now()};
  c.prevReleases=history.filter(x=>x.sha256!==hash).slice(0,3);
  await saveConfig(env,c);
  await audit(env,'publish',[]);
  return c.release;
}
async function handleUploadApk(req,env,url) {
  const q=url.searchParams,ver=q.get('ver'),code=Number(q.get('code'));
  const base=q.get('base')||url.origin;
  requireThat(version(ver)&&positive(code)&&/^https:\/\/[\w.-]+(:\d+)?\/?$/.test(base));
  const buf=await req.arrayBuffer(), head=new Uint8Array(buf);
  requireThat(buf.byteLength>=1024&&head[0]===80&&head[1]===75);
  const hash=await digest(buf), key='apk:meta:'+hash;
  let meta=await get(env,key);
  if (!meta) {
    meta={name:(q.get('name')||'app.apk').slice(0,80),version:ver,ver,code,sha256:hash,size:buf.byteLength,
      url:new URL('/v1/apk?v='+hash.slice(0,12),base).href,at:now()};
    await env.AUTH.put('apk:pkg:'+hash,buf);
    await put(env,key,meta);
  }
  requireThat(meta.version===ver&&meta.code===code,409);
  await audit(env,'upload',[]);
  return json({ok:true,apk:meta,latest:q.get('publish')==='1'?await publish(env,hash):null});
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
