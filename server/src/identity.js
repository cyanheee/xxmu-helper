async function handleActivate(req, env) {
  const b = await req.json().catch(() => null);
  if (!b) return bad('请求体不是合法 JSON');
  const id = String(b.id || '').trim();
  const fp = String(b.fp || '').trim();
  if (!/^\d{6,20}$/.test(id)) return bad('学号格式不对');
  if (!fp||fp.length>256||fp.includes('|')) return bad('缺少设备标识');
  const cfg = await getCfg(env);
  const vcode = parseInt(b.vcode != null ? b.vcode : b.code || '0', 10) || 0;
  const blocked = blockOld(cfg, String(b.ver || ''), vcode);
  if (blocked) return json({ ok: false, reason: 'too_old', msg: blocked });
  if (await isAdminId(env, id)) {
    const ak = String(b.akey || '');
    const want = String(env.ADMIN_KEY || '');
    if (!want || ak.length !== want.length || !constEq(ak, want)) {
      return json({ ok: false, reason: 'need_admin_key', msg: '这个学号是管理员账号，需要管理口令才能进入' });
    }
    const expA = now() + 30 * DAY;
    const tkA = await makeTicket(env, id, fp, expA, 'admin');
    await env.AUTH.put('last:' + id, JSON.stringify({ at: now(), code:vcode, ver: b.ver || '', tag: b.tag || '' }), { expirationTtl: 60 * DAY });
    return json({ ok: true, ticket: tkA, exp: expA, role: 'admin', devCount: 1, maxDev: maxDev(cfg) });
  }
  if (await env.AUTH.get('rev:' + id)) {
    return json({
      ok: false,
      reason: 'revoked',
      msg: '该学号已被管理员停用，请联系 ' + (cfg.qq ? 'QQ 群 ' + cfg.qq : '管理员'),
    });
  }
  if (cfg.requireGrant) {
    const lic = await env.AUTH.get('lic:' + id);
    if (!lic) {
      return json({
        ok: false,
        reason: 'not_granted',
        msg: '这个学号还没有开通。请先联系管理员在后台加入名单。',
      });
    }
  }
  const bind = await bindDevice(env, id, fp, String(b.tag || ''), maxDev(cfg));
  if (!bind.ok) {
    return json({
      ok: false,
      reason: 'device_limit',
      msg: '这个学号已绑定 ' + bind.devs.length + ' 台设备（上限 ' + bind.limit + ' 台）。'
        + '换手机请联系管理员解绑后再试。',
      devCount:bind.devs.length,maxDev:bind.limit,devices: bind.devs.map((_,i)=>({tag:`设备 ${i+1}`})),
    });
  }
  // 票据精度为秒。批次开始当秒的旧票失效，新登录按批次边界签发。
  const exp = Math.max(now(), (await batch(env)).rebindAt || 0) + 30 * DAY;
  const ticket = await makeTicket(env, id, fp, exp);
  const lastStale = bind.isNew || bind.touched;
  if (lastStale) {
    await env.AUTH.put('last:' + id, JSON.stringify({ at: now(), code:vcode, ver: b.ver || '', tag: b.tag || '' }), { expirationTtl: 60 * DAY });
  }
  const kb = String(b.kb || '').trim();
  const result=isKbId(kb)?await bindKbRow(env,id,kb,'self'):{};
  return json({ ok: true,...result, ticket: ticket, exp: exp, devCount: bind.devs.length, maxDev: maxDev(cfg) });
}
async function handleCheck(req, env) {
  const b = await req.json().catch(() => null);
  if (!b) return bad('请求体不是合法 JSON');
  const id = String(b.id || '').trim();
  const fp = String(b.fp || '').trim();
  if (!/^\d{6,20}$/.test(id)) return bad('学号格式不对');
  const cfg = await getCfg(env);
  if (await isAdminId(env, id)) {
    const t0 = await checkTicket(env, id, fp, b.ticket);
    if (!t0 || t0.role !== 'admin') {
      return json({ ok: false, reason: 'need_admin_key', msg: '管理员登录已过期，请重新输入管理口令' });
    }
    let tk = b.ticket, ex = t0.exp;
    if (t0.exp - now() < 20 * DAY) {
      ex = now() + 30 * DAY;
      tk = await makeTicket(env, id, fp, ex, 'admin');
    }
    return json({ ok: true, ticket: tk, exp: ex, role: 'admin' });
  }
  if (await env.AUTH.get('rev:' + id)) {
    return json({ ok: false, reason: 'revoked', msg: '该学号已被管理员停用' });
  }
  if (cfg.requireGrant && !(await env.AUTH.get('lic:' + id))) {
    return json({ ok: false, reason: 'not_granted', msg: '该学号未开通' });
  }
  const vcode2 = parseInt(b.vcode != null ? b.vcode : b.code || '0', 10) || 0;
  const blocked = blockOld(cfg, String(b.ver || ''), vcode2);
  if (blocked) {
    return json({ ok: false, reason: 'bad_ticket', too_old: true, force:true, msg: blocked });
  }
  const t1 = await checkTicket(env, id, fp, b.ticket);
  if (!t1||t1.role) {
    return json({ ok: false, reason: 'bad_ticket', msg: '登录凭证无效或已过期，请重新激活' });
  }
  if (rebindKicks((await batch(env)).rebindAt, t1.exp)) {
    return json({ ok: false, reason: 'bad_ticket', rebind: true, msg: '请重新登录一次教务网确认学号' });
  }
  const exp0 = t1.exp;
  if (!(await hasDevice(env, id, fp))) {
    return json({ ok: false, reason: 'bad_ticket', msg: '这台设备已被解绑，请重新激活' });
  }
  let ticket = b.ticket, exp = exp0;
  if (exp0 - now() < 20 * DAY) {
    exp = now() + 30 * DAY;
    ticket = await makeTicket(env, id, fp, exp);
  }
  await put(env,'last:'+id,{at:now(),code:vcode2,ver:b.ver||'',tag:b.tag||''},{expirationTtl:60*DAY});
  return json({ ok: true, ticket, exp,force:false });
}
async function handleVersionCheck(req, env) {
  const b = await req.json().catch(() => ({}));
  const minCode = parseInt(b.minCode || 0, 10) || 0;
  const minVer = String(b.minVersion || '');
  const idx0 = await getIdx(env);
  if (idx0 === null) return bad('名单索引读不出来，先修好 idx 再预演。', 500);
  const rev = await revokedSet(env);
  const CAP = 40;
  const all = idx0.filter(e => e && e.id);
  const use = all.slice(0, CAP);
  const blocked = [];
  const unknown = [];
  let checked = 0;
  for (const e of use) {
    const id = e.id;
    if (rev.has(id)) continue;           // 已停用的不算，他们本来就用不了
    const raw = await env.AUTH.get('last:' + id);
    checked++;
    if (!raw) { unknown.push({ id: id }); continue; }
    let info = {};
    try { info = JSON.parse(raw); } catch (x) {}
    const ver = String(info.ver || '');
    const code = parseInt(info.code || 0, 10) || 0;
    if ((minCode&&!code)||(minVer&&!ver)) unknown.push({id});
    if (isForcedUpdate({enforceVer:b.enforceVer??true,min:{version:minVer,code:minCode}},code,ver)) blocked.push({ id: id, ver: ver || '(太旧，没上报)', tag: info.tag || '', at: info.at || 0 });
  }
  return json({
    ok: true, minCode, minVersion: minVer,
    checked, blocked, unknown, blockedSample:blocked,unknownCount:unknown.length,estimatedTotal:all.length,coverageComplete:all.length===checked&&!unknown.length,
    truncated: all.length > use.length, total: all.length,
  });
}

const devicePrefix=id=>'dev:'+id+':';
async function getDevs(env,id) {
  const prefix=devicePrefix(id);
  const old=await get(env,'dev:'+id,x=>Array.isArray(x)&&x.every(d=>plain(d)&&text(d.fp)&&d.fp));
  if (old) {
    for (const d of old) {
      const deviceKey=await digest(d.fp),key=prefix+deviceKey;
      if (!await get(env,key)) await put(env,key,{deviceKey,firstAt:(d.at||now())*1000,at:d.at,last:d.last,tag:d.tag});
    }
    await env.AUTH.delete('dev:'+id);
  }
  const rows=[];
  for (const {name} of await keys(env,prefix)) {
    const d=await get(env,name);
    requireThat(d&&sha(d.deviceKey)&&prefix+d.deviceKey===name&&positive(d.firstAt),503,'设备记录异常');
    rows.push(d);
  }
  return rows.sort((a,b)=>a.firstAt-b.firstAt||a.deviceKey.localeCompare(b.deviceKey));
}
async function bindDevice(env,id,fp,tag,limit) {
  const deviceKey=await digest(fp),key=devicePrefix(id)+deviceKey;
  let devs=await getDevs(env,id);
  const active=devs.find(d=>d.deviceKey===deviceKey);
  if (!active&&devs.length>=limit) return {ok:false,devs,limit};
  const row=active||{deviceKey,firstAt:Date.now(),tie:crypto.randomUUID(),at:now()};
  const touched=!active||now()-row.last>21600||!!tag&&tag!==row.tag;
  if (touched) await put(env,key,{...row,last:now(),tag:cleanText(tag||row.tag,64)});
  if (!active) {
    devs=(await getDevs(env,id)).slice(0,limit);
    if (!devs.some(d=>d.deviceKey===deviceKey)) {
      await env.AUTH.delete(key);
      return {ok:false,devs,limit};
    }
  }
  return {ok:true,devs,touched,isNew:!active};
}
async function hasDevice(env,id,fp) {
  const key=await digest(fp);
  return (await getDevs(env,id)).some(d=>d.deviceKey===key);
}
async function clearDevices(env,id) {
  for (const d of await getDevs(env,id)) await env.AUTH.delete(devicePrefix(id)+d.deviceKey);
}
async function handleRevokeDevice(req,env) {
  const {id,deviceKey}=env.body;
  requireThat(validId(id)&&sha(deviceKey));
  const devices=await getDevs(env,id);
  requireThat(devices.some(d=>d.deviceKey===deviceKey),404);
  await env.AUTH.delete(devicePrefix(id)+deviceKey);
  await audit(env,'revoke-device',[id]);
  return json({ok:true,count:devices.length-1});
}

const saveUser=(env,row)=>put(env,'usr:'+row.id,row,{metadata:row});
async function migrate(env) {
  const old=await get(env,'idx',x=>Array.isArray(x)&&x.every(r=>plain(r)&&validId(r.id)));
  if (!old) return;
  for (const r of old) {
    if (!await get(env,'usr:'+r.id)) await saveUser(env,{...r,source:'self'});
  }
  await env.AUTH.delete('idx');
}
async function getIdx(env) {
  await migrate(env);
  const rows=[];
  for (const k of await keys(env,'usr:')) {
    const row=k.metadata||await get(env,k.name);
    requireThat(validId(row?.id)&&k.name==='usr:'+row.id,503);
    rows.push(row);
  }
  return rows;
}
async function idxApply(env,adds,dels) {
  await migrate(env);
  for (const id of dels) await env.AUTH.delete('usr:'+id);
  for (const {id,note} of adds) {
    const old=await get(env,'usr:'+id);
    await saveUser(env,{at:now(),id,source:'admin',...old,note:cleanText(note,100)});
  }
}
async function bindKbRow(env,id,kb,source) {
  await migrate(env);
  const old=await get(env,'usr:'+id);
  if (!old&&(await keys(env,'usr:')).length>=IDX_CAP) return {bound:false,capped:true};
  if (source==='self'&&old&&old.source!=='self'&&old.kb) return {bound:old.kb===kb,changed:false};
  const changed=old?.kb!==kb||old?.source!==source;
  if (changed) await saveUser(env,{id,at:now(),note:'',...old,kb,kbAt:now(),source});
  return {bound:true,changed};
}
async function handleKbBind(req,env) {
  const {id,kb,fp,ticket}=env.body;
  requireThat(validId(id)&&text(kb)&&isKbId(kb));
  if (!env.actor) {
    const t=fp&&await checkTicket(env,id,fp,ticket);
    requireThat(t&&!t.role&&!rebindKicks((await batch(env)).rebindAt,t.exp)&&
      !await env.AUTH.get('rev:'+id)&&await hasDevice(env,id,fp),403,'请先重新登录');
  }
  return json({ok:true,...await bindKbRow(env,id,kb,env.actor?'admin':'ticket')});
}
async function handleKbFix(req,env) {
  const r=await handleKbBind(req,env);
  await audit(env,'kbfix',[env.body.id]);
  return r;
}
async function handleList(env,url) {
  const all=await getIdx(env),rev=await revokedSet(env),seen=new Set();
  const oddRows=[],rows=[];
  let confirmedCount=0,pendingCount=0,conflictCount=0;
  for (const r of all) {
    const row={...r,revoked:rev.has(r.id)};
    if (oddShape(r.id)) oddRows.push(row);
    if (r.kb&&seen.has(r.kb)) conflictCount++;
    if (r.kb) seen.add(r.kb);
    if (!r.kb||!['ticket','admin'].includes(r.source)) pendingCount++; else confirmedCount++;
    rows.push(row);
  }
  const start=Number(url.searchParams.get('cursor')),limit=Number(url.searchParams.get('limit')||100);
  requireThat(Number.isSafeInteger(start)&&start>=0&&positive(limit)&&limit<=500);
  const page=rows.slice(start,start+limit),hasMore=start+limit<rows.length;
  return json({ok:true,rows:page,totalCount:rows.length,count:page.length,hasMore,cursor:hasMore?String(start+limit):null,
    confirmedCount,pendingCount,conflictCount,oddCount:oddRows.length,oddRows:page.filter(r=>oddShape(r.id)),hidden:0,
    revokedCount:rows.filter(r=>r.revoked).length});
}
async function batch(env) {
  const m=await get(env,'rebind:meta');
  if (!m) return {phase:'idle',rebindAt:(await getCfg(env)).rebindAt||0};
  if (m.batchId && await env.AUTH.get('rebind:done:'+m.batchId)) m.phase='active';
  return m;
}
function cleared(row,batchId) {
  const {kb,kbAt,...rest}=row;
  return {...rest,batchId};
}
async function handleRebindAll(req,env) {
  let m=await batch(env);
  if (m.phase==='idle') {
    const batchId=crypto.randomUUID(),backupKey='rebind:backup:'+batchId;
    await put(env,backupKey,{rows:(await getIdx(env)).filter(r=>r.kb),previous:m.rebindAt});
    m={phase:'applying',batchId,backupKey,rebindAt:Math.max(now()+1,m.rebindAt+1)};
    await put(env,'rebind:meta',m);
  }
  requireThat(m.phase==='applying',409,'已有重绑批次，请先撤销');
  const {rows}=await get(env,m.backupKey);
  const progress='rebind:apply:'+m.batchId+':';
  requireThat(!await env.AUTH.get('rebind:undo:'+m.batchId),409,'正在撤销重绑');
  const offset=(await keys(env,progress)).length*100;
  for (const r of rows.slice(offset,offset+100)) {
    if (JSON.stringify(await get(env,'usr:'+r.id))===JSON.stringify(r)) await saveUser(env,cleared(r,m.batchId));
  }
  if (offset+100<rows.length) {
    await env.AUTH.put(progress+offset,'1');
    return json({ok:true,hasMore:true,batchId:m.batchId,processed:offset+100});
  }
  await env.AUTH.put('rebind:done:'+m.batchId,'1');
  await audit(env,'rebind-all',[]);
  return json({ok:true,rows:rows.length,rebindAt:m.rebindAt,batchId:m.batchId});
}
async function handleRebindUndo(req,env) {
  const m=await batch(env);
  requireThat(m.backupKey&&m.phase!=='idle',409,'没有可撤销的批次');
  const {rows,previous}=await get(env,m.backupKey);
  const undo='rebind:undo:'+m.batchId;
  if (!await env.AUTH.get(undo)) await env.AUTH.put(undo,'1');
  const pages=await keys(env,undo+':');
  const offset=pages.length*100;
  let count=0;
  for (const r of rows.slice(offset,offset+100)) {
    if (JSON.stringify(await get(env,'usr:'+r.id))===JSON.stringify(cleared(r,m.batchId))) {
      await saveUser(env,r);
      count++;
    }
  }
  if (offset+100<rows.length) {
    await put(env,undo+':'+offset,{count},{metadata:{count}});
    return json({ok:true,hasMore:true,batchId:m.batchId,processed:offset+100});
  }
  count+=pages.reduce((n,k)=>n+k.metadata.count,0);
  await put(env,'rebind:meta',{phase:'idle',rebindAt:previous});
  await env.AUTH.delete(m.backupKey);
  await audit(env,'rebind-undo',[]);
  return json({ok:true,rows:count});
}
