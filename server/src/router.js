async function audit(env,act,ids=[]) {
  const row={at:now(),act,actor:env.actor||'app',n:ids.length,
    ids:await Promise.all(ids.slice(0,20).map(async id=>(await hmacHex(signKey(env),'audit:'+id)).slice(0,12)))};
  await put(env,`audit:${9999999999-row.at}:${crypto.randomUUID()}`,row,{metadata:row,expirationTtl:30*DAY});
}
async function handleAudit(env) {
  const {keys}=await env.AUTH.list({prefix:'audit:',limit:200});
  const rows=keys.map(k=>k.metadata);
  return json({ok:true,count:rows.length,rows});
}
const scopes=['review','release','all'];
// 统一权限矩阵：方法 + 动作名 → 允许的 scope；all / 主口令不受限
const SCOPE_ALLOW={
  review:{GET:['photos','photo/raw','feedback'],POST:['photo','feedback','config']},
  release:{GET:['releases'],POST:['publish','rollback','upload','apkdel','config','versioncheck']},
};
function scopeAllows(scope,method,name) {
  if (scope==='all') return true;
  const t=SCOPE_ALLOW[scope];
  if (!t) return false;
  return (t[method]||[]).includes(name);
}
const epoch=async(env,s)=>await env.AUTH.get('admEpoch:'+s)||'0';
async function login(req,env) {
  const scope=env.body.scope||'review';
  requireThat(scopes.includes(scope));
  const jti=crypto.randomUUID();
  const data={scope,exp:now()+7200,jti,admEpoch:await epoch(env,scope)};
  const body=btoa(JSON.stringify(data));
  const token=body+'.'+await hmacHex(signKey(env),'session:'+body);
  // 会话白名单：精确撤销单人会话用；25 小时 TTL 覆盖 2 小时有效期
  await env.AUTH.put('admSess:'+jti,JSON.stringify({scope:scope,exp:data.exp}),{expirationTtl:25*3600});
  env.actor='master';
  await audit(env,'login:'+scope);
  return json({ok:true,...data,token});
}
async function authenticate(req,env) {
  if (isAdmin(req,env)) return {actor:'master',scope:'all',jti:'',master:true};
  const m=/^Bearer ([\w+/=]{1,1024})\.([a-f0-9]{64})$/.exec(req.headers.get('authorization'));
  if (!m||!constEq(m[2],await hmacHex(signKey(env),'session:'+m[1]))) return null;
  let d=null;
  try { d=parse(atob(m[1]),403); } catch(e) { return null; }
  if (!d||!scopes.includes(d.scope)||typeof d.jti!=='string'||!/^[A-Za-z0-9_-]{8,64}$/.test(d.jti)) return null;
  if (!Number.isFinite(d.exp)||d.exp<=now()) return null;
  if (await env.AUTH.get('revokedJti:'+d.jti)) return null;
  if (d.admEpoch!==await epoch(env,d.scope)) return null;
  const raw=await env.AUTH.get('admSess:'+d.jti);
  if (raw==null) return null;
  let s=null;
  try { s=parse(raw,403); } catch(e) { return null; }
  if (!s||s.scope!==d.scope) return null;
  return {actor:d.scope+':'+d.jti,scope:d.scope,jti:d.jti};
}
async function removeAdmin(env,id) {
  await env.AUTH.delete('adm:'+id);
  for (const scope of scopes) await env.AUTH.put('admEpoch:'+scope,crypto.randomUUID());
}
async function opRecord(env,op) {
  if (!op) return null;
  const raw=await env.AUTH.get('apk:op:'+op);
  if (raw==null) return null;
  try {
    const d=JSON.parse(raw);
    return d&&d.ok?d:null;
  } catch(e) { return null; }
}
const adminRoutes=new Map(Object.entries({
  login,
  'revoke-session':async(req,env)=>{
    const b=env.body||{};
    if (b.jti!==undefined) {
      requireThat(typeof b.jti==='string'&&b.jti.length>=8&&b.jti.length<=128,400,'会话标识不合法');
      const sessKey='admSess:'+b.jti;
      const raw=await env.AUTH.get(sessKey);
      let sk='';
      if (raw!=null) { try { sk=parse(raw,403).scope||''; } catch(e) {} }
      if (b.scope!==undefined) requireThat(sk===b.scope,404,'没有这个会话');
      await env.AUTH.delete(sessKey);
      await env.AUTH.put('revokedJti:'+b.jti,'1',{expirationTtl:25*3600});
      await audit(env,'session-revoke:jti');
      return json({ok:true,revoked:1,jti:b.jti});
    }
    const {scope}=b;
    requireThat(scopes.includes(scope));
    await env.AUTH.put('admEpoch:'+scope,crypto.randomUUID());
    await audit(env,'session-revoke:'+scope);
    return json({ok:true,revoked:'scope',scope});
  },
  releases:async(req,env)=>{
    const c=await getCfg(env);
    return json({ok:true,release:await active(env,c),prevReleases:c.prevReleases||[]});
  },
  publish:async(req,env)=>{
    const op=env.opId;
    const rec=await opRecord(env,op);
    if (rec) {
      requireThat(rec.sha256===env.body.sha256,409,'同一操作号对应了不同安装包');
      return json(rec);
    }
    return json(await publish(env,env.body.sha256,env.body.notes,{opId:op,act:'publish'}));
  },
  rollback:async(req,env)=>{
    const c=await getCfg(env);
    const history=c.prevReleases||[];
    const target=env.body.targetSha||env.body.sha256||history[0]?.sha256;
    const op=env.opId;
    const rec=await opRecord(env,op);
    if (rec) {
      requireThat(rec.sha256===target,409,'同一操作号对应了不同回滚目标');
      return json(rec);
    }
    requireThat(history.some(r=>r.sha256===target),409,'没有可回滚的版本');
    const current=await active(env,c);
    if (env.body.currentSha!==undefined) {
      requireThat(current&&current.sha256===env.body.currentSha,409,'线上版本已变化，请刷新后重试');
    }
    return json(await publish(env,target,undefined,{opId:op,act:'rollback',
      currentSha:current?current.sha256:''}));
  }
}));

async function readLimited(req,max) {
  requireThat(!tooBig(req,max),413);
  const reader=req.body?.getReader(),chunks=[];
  let total=0;
  while (reader) {
    const {value,done}=await reader.read();
    if (done) break;
    total+=value.byteLength;
    if (total>max) { await reader.cancel(); throw new Failure(413,'上传内容过大'); }
    chunks.push(value);
  }
  const bytes=new Uint8Array(total);
  let offset=0;
  for (const chunk of chunks) {bytes.set(chunk,offset);offset+=chunk.byteLength;}
  return bytes;
}
async function readOnce(env,key,bodyHash) {
  const raw=await env.AUTH.get(key);
  if (raw==null) return null;
  let d=null;
  try { d=JSON.parse(raw); } catch(e) { throw new Failure(503,'去重记录异常，请稍后重试'); }
  if (!d||typeof d!=='object') throw new Failure(503,'去重记录异常，请稍后重试');
  if (Object.hasOwn(d,'r')&&Object.hasOwn(d,'d')) {
    if (d.d!==bodyHash) throw new Failure(409,'同一个操作号不能用于不同的请求内容');
    return d.r;
  }
  return d; // 旧格式（裸响应）
}
async function route(req,env,url,p,admin) {
  const name=p.slice(10), ip=clientIp(req);
  const dual=['/v1/photo','/v1/feedback','/v1/admin/feedback'].includes(p);
  const writable=admin?!['list','audit','photos','photo/raw','code','releases'].includes(name):['/v1/check','/v1/activate','/v1/kbbind'].includes(p);
  const allowed=dual?['GET','POST']:[writable?'POST':'GET'];
  if (req.method==='OPTIONS') return new Response(null,{status:204,headers:CORS});
  if (!allowed.includes(req.method)) {
    const r=bad('请求方式不正确',405);
    r.headers.set('allow',allowed.join(', ')); return r;
  }
  requireThat(rlHit('all:'+ip,600,60000),429);
  if (admin||p==='/v1/kbbind') {
    if (admin) {
      // 缺失/弱配置与错误密钥走同一个失败桶，返回统一 500，不泄露内部细节
      const okInvalid=rlHit('invalid:'+ip,30,600000);
      if (serverKeyProblem(env,true)) {
        requireThat(okInvalid,429);
        throw new Failure(500,'服务端配置错误，请联系管理员');
      }
    } else if (serverKeyProblem(env,false)) {
      throw new Failure(500,'服务端配置错误，请联系管理员');
    }
    const auth=await authenticate(req,env);
    if (admin) {
      requireThat(rlHit((auth?'adm:':'invalid:')+ip,auth?300:30,600000),429);
      requireThat(auth,403,'管理员凭据无效');
      requireThat(scopeAllows(auth.scope,req.method,name),403,'当前管理权限不能执行这个操作');
      if (['login','revoke-session','admins'].includes(name)) requireThat(auth.actor==='master',403);
    } else if (auth&&auth.actor!=='master'&&auth.scope!=='all') {
      throw new Failure(403,'当前管理权限不能执行这个操作');
    }
    Object.assign(env,auth);
  }
  if (req.method==='GET') return dispatch(req,env,url,p);
  const apk=p==='/v1/admin/upload',photo=p==='/v1/photo';
  const type=req.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  requireThat(apk?['application/vnd.android.package-archive','application/octet-stream'].includes(type):
    photo?['image/jpeg','image/webp','image/png','application/octet-stream'].includes(type):type==='application/json',415);
  const bytes=await readLimited(req,apk?24*1024*1024:photo?PHOTO_MAX:65536);
  const b=env.body=apk||photo?{}:parse(new TextDecoder().decode(bytes),400);
  requireThat(plain(b));
  if (admin) {
    if (env.scope==='review'&&name==='config') requireThat(Object.keys(b).every(k=>['notice','noticeAt','noticeTitle','opId'].includes(k)),403);
    if (env.scope==='release'&&name==='config') requireThat(Object.keys(b).every(k=>['latest','min','enforceVer','maxDev','qq','updPolicy','opId'].includes(k)),403);
    await getCfg(env);
  }
  const request=new Request(req.url,{method:'POST',headers:req.headers,body:bytes});
  const run=()=>dispatch(request,env,url,p);
  const lock=['/v1/photo','/v1/admin/photo'].includes(p)?'photo':admin&&['upload','publish','rollback','apkdel','config'].includes(name)?'cfg':
    admin&&name.startsWith('rebind-')?'batch':null;
  const perform=()=>lock?serial(lock,run):run();
  const feedback=p==='/v1/feedback';
  let id=null, idKind='';
  if (admin&&name!=='login') {
    idKind='admin';
    id=(b&&b.opId!==undefined&&b.opId!==null&&b.opId!=='')?b.opId:req.headers.get('idempotency-key');
  } else if (feedback) {
    idKind='fb';
    id=(b.reqId!==undefined&&b.reqId!==null&&b.reqId!=='')?b.reqId:req.headers.get('idempotency-key');
  }
  if (!id) return perform();
  requireThat(text(id)&&id.length<=128,400,'操作号不合法');
  const bodyHash=await digest(bytes);
  let subject, legacyActor;
  if (admin) {
    if (env.actor==='master') subject='master:'+(await digest(String(env.ADMIN_KEY||''))).slice(0,16);
    else subject=String(env.actor||'adm');
    legacyActor=env.actor==='master'?'master':(env.jti?env.scope+':'+env.jti.slice(0,8):env.actor);
  } else {
    const fp=String((b&&b.fp)||'').trim();
    subject=fp?'fp:'+(await digest(fp)).slice(0,16):'anon';
    legacyActor=fp||undefined;
  }
  const parts=[p,req.method,subject,id];
  // 匿名反馈没有稳定主体：把内容摘要并入键，避免不同人同 reqId 串到一起
  if (feedback&&subject==='anon') parts.push(bodyHash);
  const hash=await digest(JSON.stringify(parts));
  const key='once:'+hash;
  const legacyHash=await digest(JSON.stringify([p,legacyActor,id]));
  return serial(key,async()=>{
    const cached=await readOnce(env,key,bodyHash);
    if (cached) return json(cached);
    if (legacyHash!==hash) {
      const oldRaw=await env.AUTH.get('once:'+legacyHash);
      if (oldRaw!=null) {
        let old=null;
        try { old=JSON.parse(oldRaw); } catch(e) {}
        if (old&&old.ok) return json(old);
      }
    }
    if (idKind==='admin') env.opId=id;
    if (feedback) env.feedbackKey='f'+hash.slice(0,24);
    const r=await perform();
    const data=await r.clone().json().catch(()=>null);
    if (data&&data.ok) await put(env,key,{d:bodyHash,r:data},{expirationTtl:DAY});
    return r;
  });
}
export default {
  async fetch(req,bindings) {
    const url=new URL(req.url),p=url.pathname.replace(/\/+$/,'')||'/';
    const admin=p.startsWith('/v1/admin/');
    let r;
    try {r=await route(req,{...bindings},url,p,admin);}
    catch(e) {
      if (e instanceof Failure) r=bad(e.message,e.status);
      else {
        const requestId=crypto.randomUUID();
        console.error('worker',requestId,e.name);
        r=json({ok:false,error:'服务暂时不可用',requestId},500);
      }
    }
    const h=new Headers(r.headers);
    h.set('x-content-type-options','nosniff');
    h.set('referrer-policy','strict-origin-when-cross-origin');
    if (admin||!r.ok||!h.has('cache-control')) h.set('cache-control','no-store');
    if (admin) {
      h.delete('access-control-allow-origin');
      const origin=req.headers.get('origin');
      if ([url.origin,'https://xxmu-auth.pages.dev',bindings.ADMIN_ORIGIN].includes(origin)&&origin) h.set('access-control-allow-origin',origin);
    }
    return new Response(r.body,{status:r.status,headers:h});
  }
};
async function dispatch(req,env,url,p) {
      if (p === '/v1/config') return await handleConfig(req, env);
      if (p === '/v1/apk') return await handleApk(req, env);
      if (p === '/v1/photos') return await handlePhotos(req, env);
      if (p === '/v1/photo' && req.method === 'GET') return await handlePhoto(req, url, env);
      if (p === '/v1/feedback' && req.method === 'GET') return await handleFeedbackList(req, env);
      if (p === '/v1/photo' && req.method === 'POST') return await handlePhotoUpload(req, url, env);
      if (p === '/v1/feedback' && req.method === 'POST') return await handleFeedbackPost(req, env, url);
      if (p === '/v1/activate' && req.method === 'POST') {
        if (!rlHit('act:ip:' + clientIp(req), 200, 10 * 60 * 1000)) {
          return bad('请求太频繁，等几分钟再试。', 429);
        }
        requireServerKeys(env,false);
        return await handleActivate(req, env);
      }
      if (p === '/v1/kbbind' && req.method === 'POST') {
        if (!rlHit('kb:ip:' + clientIp(req), 200, 10 * 60 * 1000)) {
          return bad('请求太频繁，等几分钟再试。', 429);
        }
        return await handleKbBind(req, env);
      }
      if (p === '/v1/check' && req.method === 'POST') {
        if (!rlHit('chk:ip:' + clientIp(req), 200, 6 * 60 * 1000)) {
          return bad('请求太频繁，等几分钟再试。', 429);
        }
        requireServerKeys(env,false);
        return await handleCheck(req, env);
      }
      if (p.startsWith('/v1/admin/')) {
        if (adminRoutes.has(p.slice(10))) return adminRoutes.get(p.slice(10))(req,env,url);
        if (p === '/v1/admin/grant') return await handleGrant(req, env);
        if (p === '/v1/admin/revoke') return await handleRevoke(req, env);
        if (p === '/v1/admin/unrevoke') return await handleUnrevoke(req, env);
        if (p === '/v1/admin/revoke-device') return await handleRevokeDevice(req, env);
        if (p === '/v1/admin/ungrant') return await handleUngrant(req, env);
        if (p === '/v1/admin/unbind') return await handleUnbind(req, env);
        if (p === '/v1/admin/devices') return await handleDevices(req, env);
        if (p === '/v1/admin/state') return await handleState(req, env);
        if (p === '/v1/admin/codes') return await handleCodes(req, env);
        if (p === '/v1/admin/audit') return await handleAudit(env);
        if (p === '/v1/admin/config') return await handleSetCfg(req, env);
        if (p === '/v1/admin/upload') return await handleUploadApk(req, env, url);
        if (p === '/v1/admin/apkdel') return await handleApkDel(req, env);
        if (p === '/v1/admin/versioncheck') return await handleVersionCheck(req, env);
        if (p === '/v1/admin/migrate-step') return await handleMigrateStep(env);
        if (p === '/v1/admin/list') return await handleList(env,url,req);
        if (p === '/v1/admin/kbfix' && req.method === 'POST') return await handleKbFix(req, env);
        if (p === '/v1/admin/rebind-all' && req.method === 'POST') return await handleRebindAll(req, env);
        if (p === '/v1/admin/rebind-undo' && req.method === 'POST') return await handleRebindUndo(req, env);
        if (p === '/v1/admin/code') return await handleCode(url, env);
        if (p === '/v1/admin/admins') return await handleAdmins(req, env);
        if (p === '/v1/admin/photos') return await handleAdminPhotos(env);
        if (p === '/v1/admin/photo') return await handleAdminPhotoAct(req, env);
        if (p === '/v1/admin/photo/raw') return await handleAdminPhotoRaw(req, url, env);
        if (p === '/v1/admin/feedback') {
          return req.method === 'GET'
            ? await handleAdminFeedback(env, url)
            : await handleAdminFeedbackAct(req, env);
        }
        return bad('没有这个管理接口', 404);
      }
      if (p === '/' || p === '/v1') {
        return json({ ok: true, name: 'xxmu-auth', ver: 2, ts: now() });
      }
      if (p === '/v1/_diag') {
        // 公开固定返回：不因任何管理员头变化，也不泄露内部配置
        return json({ ok: true, ver: 4 });
      }
      return bad('没有这个接口', 404);
}
