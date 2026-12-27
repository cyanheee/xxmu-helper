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
  if (await env.AUTH.get('rev:' + id)) {
    return json({
      ok: false,
      reason: 'revoked',
      msg: '该学号已被管理员停用，请联系 ' + (cfg.qq ? 'QQ 群 ' + cfg.qq : '管理员'),
    });
  }
  if (await isAdminId(env, id)) {
    const ak = String(b.akey || '');
    const want = String(env.ADMIN_KEY || '');
    if (!want || ak.length !== want.length || !constEq(ak, want)) {
      return json({ ok: false, reason: 'need_admin_key', msg: '这个学号是管理员账号，需要管理口令才能进入' });
    }
    const expA = now() + 30 * DAY;
    const tkA = await makeTicket(env, id, fp, expA, 'admin', '');
    await env.AUTH.put('last:' + id, JSON.stringify({ at: now(), code:vcode, ver: b.ver || '', tag: b.tag || '' }), { expirationTtl: 60 * DAY });
    return json({ ok: true, ticket: tkA, exp: expA, role: 'admin', devCount: 1, maxDev: maxDev(cfg) });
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
    if (bind.retry) throw new Failure(503, '设备绑定状态暂时无法确认，请稍后重试');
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
  const ticket = await makeTicket(env, id, fp, exp, '', bind.gen);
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
  // 停用与版本策略先于管理员分支生效：被停用的管理员同样不能凭旧票进入
  if (await env.AUTH.get('rev:' + id)) {
    return json({ ok: false, reason: 'revoked', msg: '该学号已被管理员停用' });
  }
  const vcode2 = parseInt(b.vcode != null ? b.vcode : b.code || '0', 10) || 0;
  const blocked = blockOld(cfg, String(b.ver || ''), vcode2);
  if (blocked) {
    return json({ ok: false, reason: 'bad_ticket', too_old: true, force:true, msg: blocked });
  }
  if (await isAdminId(env, id)) {
    const t0 = await checkTicket(env, id, fp, b.ticket);
    if (!t0 || t0.role !== 'admin') {
      return json({ ok: false, reason: 'need_admin_key', msg: '管理员登录已过期，请重新输入管理口令' });
    }
    let tk = b.ticket, ex = t0.exp;
    if (t0.exp - now() < 20 * DAY) {
      ex = now() + 30 * DAY;
      tk = await makeTicket(env, id, fp, ex, 'admin', '');
    }
    return json({ ok: true, ticket: tk, exp: ex, role: 'admin' });
  }
  if (cfg.requireGrant && !(await env.AUTH.get('lic:' + id))) {
    return json({ ok: false, reason: 'not_granted', msg: '该学号未开通' });
  }
  const t1 = await checkTicket(env, id, fp, b.ticket);
  if (!t1||t1.role) {
    return json({ ok: false, reason: 'bad_ticket', msg: '登录凭证无效或已过期，请重新激活' });
  }
  if (rebindKicks((await batch(env)).rebindAt, t1.exp)) {
    return json({ ok: false, reason: 'bad_ticket', rebind: true, msg: '请重新登录一次教务网确认学号' });
  }
  const device = await getDevice(env, id, fp);
  if (!device || !t1.dg || t1.dg !== device.gen) {
    return json({ ok: false, reason: 'bad_ticket', msg: '这台设备已被解绑或重新登记，请重新激活' });
  }
  const exp0 = t1.exp;
  let ticket = b.ticket, exp = exp0;
  if (exp0 - now() < 20 * DAY) {
    exp = now() + 30 * DAY;
    ticket = await makeTicket(env, id, fp, exp, '', device.gen);
  }
  await put(env,'last:'+id,{at:now(),code:vcode2,ver:b.ver||'',tag:b.tag||''},{expirationTtl:60*DAY});
  return json({ ok: true, ticket, exp,force:false });
}
function isModernBatch(req,b) {
  if (b&&(b.batchProtocol==='v2'||b.batch===true||b.paged===true||typeof b.batchId==='string')) return true;
  if (b&&b.opId) return true;
  if (req&&req.headers&&req.headers.get('idempotency-key')) return true;
  return false;
}
function needUpgrade(total) {
  return json({ok:false,needUpgrade:true,truncated:true,total:total,
    msg:'待处理人数（'+total+'）超过旧版管理台单批上限，一次无法完整完成；请升级新版管理台后重试'});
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
  const coverageComplete = all.length===checked&&!unknown.length;
  const out={
    minCode, minVersion: minVer,
    checked, blocked, unknown, blockedSample:blocked,unknownCount:unknown.length,estimatedTotal:all.length,coverageComplete,
    truncated: all.length > use.length, total: all.length,
  };
  if (!coverageComplete && !isModernBatch(req,b)) {
    return json({ok:false,needUpgrade:true,truncated:true,
      msg:'预演只覆盖了部分名单（'+checked+'/'+all.length+'），旧版管理台无法区分抽样结果，请升级新版后重试',
      ...out});
  }
  return json({ok:true,...out});
}

const devicePrefix=id=>'dev:'+id+':';
async function getDevs(env,id) {
  const prefix=devicePrefix(id);
  const old=await get(env,'dev:'+id,x=>Array.isArray(x)&&x.every(d=>plain(d)&&text(d.fp)&&d.fp));
  if (old) {
    for (const d of old) {
      const deviceKey=await digest(d.fp),key=prefix+deviceKey;
      if (!await get(env,key)) await put(env,key,{deviceKey,gen:crypto.randomUUID(),firstAt:(d.at||now())*1000,at:d.at,last:d.last,tag:d.tag});
    }
    await env.AUTH.delete('dev:'+id);
  }
  const rows=[];
  for (const {name} of await keys(env,prefix)) {
    let d=await get(env,name);
    requireThat(d&&sha(d.deviceKey)&&prefix+d.deviceKey===name&&Number.isSafeInteger(d.firstAt)&&d.firstAt>0,503,'设备记录异常');
    if (typeof d.gen!=='string'||!d.gen) { d={...d,gen:crypto.randomUUID()}; await put(env,name,d); }
    rows.push(d);
  }
  return rows.sort((a,b)=>a.firstAt-b.firstAt||a.deviceKey.localeCompare(b.deviceKey));
}
// 直读单台设备记录（不依赖 list 的一致性）
async function getDevice(env,id,fp) {
  const deviceKey=await digest(fp), key=devicePrefix(id)+deviceKey;
  let d=await get(env,key);
  if (!d) return null;
  requireThat(d&&d.deviceKey===deviceKey&&key===devicePrefix(id)+d.deviceKey,503,'设备记录异常');
  if (typeof d.gen!=='string'||!d.gen) { d={...d,gen:crypto.randomUUID()}; await put(env,key,d); }
  return d;
}
async function bindDevice(env,id,fp,tag,limit) {
  const deviceKey=await digest(fp),key=devicePrefix(id)+deviceKey;
  // 已绑定同 fp：直读自身键，只要它存在就续票；不参与排名、不自删
  const self=await getDevice(env,id,fp);
  if (self) {
    const touched=now()-(self.last||0)>21600||(!!tag&&tag!==self.tag);
    let row=self;
    if (touched) { row={...self,last:now(),tag:cleanText(tag||self.tag,64)}; await put(env,key,row); }
    if (!await env.AUTH.get(key)) return {ok:false,retry:true,devs:[],limit};
    const devs=await getDevs(env,id);
    return {ok:true,devs:devs.length>limit?devs.slice(0,limit):devs,touched,isNew:false,gen:row.gen};
  }
  const before=await getDevs(env,id);
  if (before.length>=limit) return {ok:false,devs:before,limit};
  const maxFirst=before.reduce((m,d)=>Math.max(m,d.firstAt||0),0);
  const firstAt=Math.max(Date.now(),maxFirst+1);
  const row={deviceKey,gen:crypto.randomUUID(),firstAt,tie:crypto.randomUUID(),at:now(),last:now(),tag:cleanText(tag||'',64)};
  await put(env,key,row);
  // 写后直读确认自身键可见；读不到就返回可重试错误，绝不发无效票或删别人的键
  const mine=await getDevice(env,id,fp);
  if (!mine) return {ok:false,retry:true,devs:before,limit};
  // 收敛：只允许删除本次请求自己刚写入的本设备键
  const all=await getDevs(env,id);
  if (all.length>limit) {
    const sorted=all.slice().sort((a,b)=>a.firstAt-b.firstAt||a.deviceKey.localeCompare(b.deviceKey));
    const rank=sorted.findIndex(d=>d.deviceKey===deviceKey);
    if (rank<0) return {ok:false,retry:true,devs:before,limit};
    if (rank>=limit) {
      await env.AUTH.delete(key);
      return {ok:false,devs:sorted.slice(0,limit),limit};
    }
    return {ok:true,devs:sorted.slice(0,limit),touched:true,isNew:true,gen:row.gen};
  }
  return {ok:true,devs:all,touched:true,isNew:true,gen:row.gen};
}
async function hasMatchingDevice(env,id,fp,dg) {
  if (!dg) return false;
  const d=await getDevice(env,id,fp);
  return !!d&&d.gen===dg;
}
async function clearDevices(env,id) {
  for (const d of await getDevs(env,id)) {
    await env.AUTH.delete(devicePrefix(id)+d.deviceKey);
    await put(env,'rev:'+d.deviceKey,{at:now()},{expirationTtl:30*DAY});
  }
}
async function handleRevokeDevice(req,env) {
  const b=env.body||{};
  const {id}=b;
  requireThat(validId(id));
  const devices=await getDevs(env,id);
  let deviceKey=null;
  if (b.deviceKey!==undefined) {
    requireThat(sha(b.deviceKey),400,'设备标识不合法');
    deviceKey=b.deviceKey;
  } else {
    // 旧管理台传 8 位短前缀；只在同一声号下唯一匹配时允许删除
    const fp=String(b.fp||'').trim().toLowerCase();
    requireThat(/^[0-9a-f]{8}$/.test(fp),400,'设备标识不合法');
    const hits=devices.filter(d=>d.deviceKey.startsWith(fp));
    requireThat(hits.length>0,404,'没有匹配的设备，请刷新设备列表');
    requireThat(hits.length===1,409,'匹配到多台设备，请刷新设备列表后用完整设备标识解绑');
    deviceKey=hits[0].deviceKey;
  }
  requireThat(devices.some(d=>d.deviceKey===deviceKey),404,'没有匹配的设备，请刷新设备列表');
  await env.AUTH.delete(devicePrefix(id)+deviceKey);
  await put(env,'rev:'+deviceKey,{at:now()},{expirationTtl:30*DAY});
  await audit(env,'revoke-device',[id]);
  const remain=devices.length-1;
  return json({ok:true,count:remain,devCount:remain});
}

const saveUser=(env,row)=>put(env,'usr:'+row.id,row,{metadata:row});
const MIG_BATCH=50;
async function migrateRow(env,r) {
  if (await get(env,'usr:'+r.id)) return;
  const row={...r,id:r.id,source:'self'};
  delete row.verified;
  delete row.verifiedBy;
  // 旧 v1.1.63 的 kb:1 标记不是真实学号，迁移时丢弃并保持待核对状态
  if (!(typeof row.kb==='string'&&isKbId(row.kb))) delete row.kb;
  await saveUser(env,row);
}
async function migrate(env) {
  if (await env.AUTH.get('mig:done')) return;
  const old=await get(env,'idx',x=>Array.isArray(x)&&x.every(r=>plain(r)&&validId(r.id)));
  if (!old) { await put(env,'mig:done',{at:now(),count:0}); return; }
  const total=old.length;
  if (total<=MIG_BATCH) {
    for (const r of old) await migrateRow(env,r);
    await env.AUTH.delete('idx');
    await put(env,'mig:done',{at:now(),count:total});
    return;
  }
  // 大表按游标分批：每次请求最多处理一批，剩余交给后续请求或 admin/migrate-step
  let cursor=parseInt(await env.AUTH.get('mig:cursor')||'0',10);
  if (!Number.isSafeInteger(cursor)||cursor<0) cursor=0;
  const end=Math.min(total,cursor+MIG_BATCH);
  for (let i=cursor;i<end;i++) await migrateRow(env,old[i]);
  cursor=end;
  if (cursor>=total) {
    await env.AUTH.delete('idx');
    await put(env,'mig:done',{at:now(),count:total});
  } else {
    await put(env,'mig:cursor',cursor);
  }
}
async function handleMigrateStep(env) {
  await migrate(env);
  if (await env.AUTH.get('mig:done')) return json({ok:true,done:true,cursor:null,remaining:0});
  const old=await get(env,'idx',x=>Array.isArray(x)&&x.every(r=>plain(r)&&validId(r.id)));
  if (!old) { await put(env,'mig:done',{at:now(),count:0}); return json({ok:true,done:true,cursor:null,remaining:0}); }
  const cursor=parseInt(await env.AUTH.get('mig:cursor')||'0',10)||0;
  return json({ok:true,done:false,cursor,remaining:Math.max(0,old.length-cursor),total:old.length});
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
function kbConfirmed(r) {
  return r.verifiedBy==='admin'||(!r.verifiedBy&&r.source==='admin');
}
async function bindKbRow(env,id,kb,source) {
  await migrate(env);
  const old=await get(env,'usr:'+id);
  if (!old&&(await keys(env,'usr:')).length>=IDX_CAP) return {bound:false,capped:true};
  const verified=!!old&&kbConfirmed(old);
  // 普通自报/票据补报不能覆盖或降级管理员已确认的教务号
  if (source!=='admin'&&verified) {
    return old.kb===kb?{bound:true,changed:false,verifiedBy:'admin'}:{bound:false,changed:false,locked:true,verifiedBy:'admin'};
  }
  const next={id,at:now(),note:'',...old,kb,kbAt:now(),source,verified:source==='admin',verifiedBy:source};
  const changed=old?.kb!==kb||old?.source!==source||old?.verified!==next.verified||old?.verifiedBy!==next.verifiedBy;
  if (changed) await saveUser(env,next);
  return {bound:true,changed,verifiedBy:next.verifiedBy};
}
async function handleKbBind(req,env) {
  const {id,kb,fp,ticket}=env.body||{};
  requireThat(validId(id)&&text(kb)&&isKbId(kb));
  const source=env.actor?'admin':'ticket';
  if (!env.actor) {
    const t=fp&&await checkTicket(env,id,fp,ticket);
    requireThat(t&&!t.role&&!rebindKicks((await batch(env)).rebindAt,t.exp)&&
      !await env.AUTH.get('rev:'+id)&&await hasMatchingDevice(env,id,fp,t.dg),403,'请先重新登录');
    const cfg=await getCfg(env);
    if (cfg.requireGrant&&!(await env.AUTH.get('lic:'+id))) requireThat(false,403,'该学号未开通');
  }
  return json({ok:true,...await bindKbRow(env,id,kb,source)});
}
async function handleKbFix(req,env) {
  const r=await handleKbBind(req,env);
  await audit(env,'kbfix',[env.body.id]);
  return r;
}
async function handleList(env,url,req) {
  const all=await getIdx(env),rev=await revokedSet(env),seen=new Set();
  const oddRows=[],rows=[];
  let confirmedCount=0,pendingCount=0,conflictCount=0;
  for (const r of all) {
    const ok=kbConfirmed(r);
    const row={...r,revoked:rev.has(r.id),verified:ok};
    if (oddShape(r.id)) oddRows.push(row);
    if (r.kb&&seen.has(r.kb)) conflictCount++;
    if (r.kb) seen.add(r.kb);
    if (!r.kb||!ok) pendingCount++; else confirmedCount++;
    rows.push(row);
  }
  const start=Number(url.searchParams.get('cursor')),limit=Number(url.searchParams.get('limit')||100);
  requireThat(Number.isSafeInteger(start)&&start>=0&&positive(limit)&&limit<=500);
  const page=rows.slice(start,start+limit),hasMore=start+limit<rows.length;
  const q=url.searchParams;
  const modern=q.has('cursor')||q.has('limit')||q.get('batchProtocol')==='v2'||
    (req&&req.headers&&!!req.headers.get('idempotency-key'));
  if (!modern&&hasMore) {
    return json({ok:false,needUpgrade:true,truncated:true,totalCount:rows.length,count:0,rows:[],
      hasMore:true,cursor:null,confirmedCount,pendingCount,conflictCount,oddCount:oddRows.length,oddRows:[],
      msg:'名单人数较多（共 '+rows.length+' 人），旧版管理台只显示第一页会误以为完成；请升级新版后使用分页查看'});
  }
  return json({ok:true,rows:page,totalCount:rows.length,count:page.length,hasMore,cursor:hasMore?String(start+limit):null,
    truncated:hasMore,confirmedCount,pendingCount,conflictCount,oddCount:oddRows.length,oddRows:page.filter(r=>oddShape(r.id)),hidden:0,
    revokedCount:rows.filter(r=>r.revoked).length});
}
async function batch(env) {
  const m=await get(env,'rebind:meta');
  if (!m) return {phase:'idle',rebindAt:(await getCfg(env)).rebindAt||0};
  if (m.batchId && await env.AUTH.get('rebind:done:'+m.batchId)) m.phase='active';
  return m;
}
function cleared(row,batchId) {
  const {kb,kbAt,verified,verifiedBy,...rest}=row;
  return {...rest,batchId};
}
async function handleRebindAll(req,env) {
  let m=await batch(env);
  const modern=isModernBatch(req,env.body||{});
  if (!modern) {
    if (m.phase==='idle') {
      const todo=(await getIdx(env)).filter(r=>r.kb).length;
      if (todo>100) return needUpgrade(todo);
    } else {
      requireThat(m.phase==='applying',409,'已有重绑批次，请先撤销');
      const {rows}=await get(env,m.backupKey);
      const offset=(await keys(env,'rebind:apply:'+m.batchId+':')).length*100;
      if (rows.length-offset>100) return needUpgrade(rows.length-offset);
    }
  }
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
  const pages=await keys(env,undo+':');
  const offset=pages.length*100;
  if (!isModernBatch(req,env.body||{})&&rows.length-offset>100) return needUpgrade(rows.length-offset);
  if (!await env.AUTH.get(undo)) await env.AUTH.put(undo,'1');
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
