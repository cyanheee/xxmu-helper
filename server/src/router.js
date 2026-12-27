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
const epoch=async(env,s)=>await env.AUTH.get('admEpoch:'+s)||'0';
async function login(req,env) {
  const scope=env.body.scope||'review';
  requireThat(scopes.includes(scope));
  const data={scope,exp:now()+7200,jti:crypto.randomUUID(),admEpoch:await epoch(env,scope)};
  const body=btoa(JSON.stringify(data));
  await audit(env,'login:'+scope);
  return json({ok:true,...data,token:body+'.'+await hmacHex(signKey(env),'session:'+body)});
}
async function authenticate(req,env) {
  if (isAdmin(req,env)) return {actor:'master',scope:'all'};
  const m=/^Bearer ([\w+/=]{1,1024})\.([a-f0-9]{64})$/.exec(req.headers.get('authorization'));
  if (!m||!constEq(m[2],await hmacHex(signKey(env),'session:'+m[1]))) return null;
  const d=parse(atob(m[1]),403);
  if (d.exp<=now()||d.admEpoch!==await epoch(env,d.scope)) return null;
  return {actor:d.scope+':'+d.jti.slice(0,8),scope:d.scope};
}
async function removeAdmin(env,id) {
  await env.AUTH.delete('adm:'+id);
  for (const scope of scopes) await env.AUTH.put('admEpoch:'+scope,crypto.randomUUID());
}
const adminRoutes=new Map(Object.entries({
  login,
  'revoke-session':async(req,env)=>{
    const {scope}=env.body;
    requireThat(scopes.includes(scope));
    await env.AUTH.put('admEpoch:'+scope,crypto.randomUUID());
    await audit(env,'session-revoke:'+scope);
    return json({ok:true});
  },
  releases:async(req,env)=>{
    const c=await getCfg(env);
    return json({ok:true,release:await active(env,c),prevReleases:c.prevReleases||[]});
  },
  publish:async(req,env)=>json({ok:true,latest:await publish(env,env.body.sha256,env.body.notes)}),
  rollback:async(req,env)=>{
    const history=(await getCfg(env)).prevReleases||[];
    const hash=env.body.sha256||history[0]?.sha256;
    requireThat(history.some(r=>r.sha256===hash),409,'没有可回滚的版本');
    return json({ok:true,latest:await publish(env,hash)});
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
    const auth=await authenticate(req,env);
    if (admin) {
      requireThat(rlHit((auth?'adm:':'invalid:')+ip,auth?300:30,600000),429);
      requireThat(auth,403,'管理员凭据无效');
      if (['login','revoke-session','admins'].includes(name)) requireThat(auth.actor==='master',403);
      if (auth.scope==='review') requireThat(['photos','photo','photo/raw','feedback','config'].includes(name),403);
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
    await getCfg(env);
  }
  const request=new Request(req.url,{method:'POST',headers:req.headers,body:bytes});
  const run=()=>dispatch(request,env,url,p);
  const lock=['/v1/photo','/v1/admin/photo'].includes(p)?'photo':admin&&['upload','publish','rollback','apkdel','config'].includes(name)?'cfg':
    admin&&name.startsWith('rebind-')?'batch':null;
  const perform=()=>lock?serial(lock,run):run();
  const feedback=p==='/v1/feedback';
  const id=admin&&name!=='login'?b.opId:feedback?(b.reqId||req.headers.get('idempotency-key')):null;
  if (!id) return perform();
  requireThat(text(id)&&id.length<=128);
  const hash=await digest(JSON.stringify([p,env.actor||b.fp,id]));
  const key='once:'+hash;
  return serial(key,async()=>{
    const cached=await get(env,key);
    if (cached) return json(cached);
    if (feedback) env.feedbackKey='f'+hash.slice(0,24);
    const r=await perform();
    const data=await r.clone().json();
    if (data.ok) await put(env,key,data,{expirationTtl:DAY});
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
        if (p === '/v1/admin/list') return await handleList(env,url);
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
        if (!isAdmin(req, env)) return json({ ok: true, ver: 4 });
        const raw = String(req.headers.get('x-xxmu-ip') || '');
        const viaOk = req.headers.get('x-xxmu-via') === PROXY_TAG;
        const ip = clientIp(req);
        return json({
          ok: true,
          ver: 4,
          viaProxy: viaOk,              // Pages 那一层带了标记头吗
          ipForwarded: viaOk && raw.length > 0,  // 真实 IP 有没有到
          ipLooksInternal: ip.indexOf('2a06:98c0') === 0, // 还是不是 Cloudflare 自己的地址
        });
      }
      return bad('没有这个接口', 404);
}
