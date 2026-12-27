const plain = x => !!x && Object.getPrototypeOf(x) === Object.prototype;
const validId = id => typeof id === 'string' && /^\d{6,20}$/.test(id);
const sha = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
class Failure extends Error {
  constructor(status,message) { super(message); this.status=status; }
}
function requireThat(ok,status=400,message='请检查提交的内容') {
  if (!ok) throw new Failure(status,message);
}
async function digest(input) {
  const bytes=await crypto.subtle.digest('SHA-256',typeof input==='string'?enc.encode(input):input);
  return Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');
}
function parse(raw,status) {
  try {
    return JSON.parse(raw,(key,value)=>{
      if (['constructor','prototype','__proto__'].includes(key)) throw Error();
      return value;
    });
  } catch { throw new Failure(status,'数据格式异常，已停止操作'); }
}
async function get(env,key,valid=plain) {
  const raw=await env.AUTH.get(key);
  if (raw==null) return null;
  const data=parse(raw,503);
  requireThat(valid(data),503,'记录异常，已保留原始数据');
  return data;
}
const put=(env,key,data,options)=>env.AUTH.put(key,JSON.stringify(data),options);
async function keys(env,prefix) {
  const result=[];
  let cursor;
  do {
    const page=await env.AUTH.list({prefix,cursor});
    result.push(...page.keys);
    cursor=page.list_complete?null:page.cursor;
    requireThat(page.list_complete!==false||cursor,503);
  } while(cursor);
  return result;
}
// 同一实例内排队。跨机房的发布、重绑仍须单人串行操作。
const pendingWrites=new Map();
async function serial(key,work) {
  const task=(pendingWrites.get(key)||Promise.resolve()).catch(()=>{}).then(work);
  pendingWrites.set(key,task);
  try { return await task; }
  finally { if (pendingWrites.get(key)===task) pendingWrites.delete(key); }
}

// ---- 图库索引：每张图独立 metadata（phmeta:<k>）为准，ph:idx 仅作可重建列表缓存 ----
const PHOTO_KEY_RE=/^p[0-9a-z]{6,32}$/;
function photoRowNorm(r) {
  return {
    k:r.k,
    at:Number.isSafeInteger(r.at)?r.at:0,
    id:typeof r.id==='string'?r.id:'',
    cap:typeof r.cap==='string'?r.cap:'',
    w:Number.isSafeInteger(r.w)?r.w:0,
    h:Number.isSafeInteger(r.h)?r.h:0,
    st:typeof r.st==='string'?r.st:'p',
    rot:[0,90,180,270].includes(r.rot)?r.rot:0,
  };
}
const photoRowSame=(a,b)=>JSON.stringify(photoRowNorm(a))===JSON.stringify(photoRowNorm(b));
async function getPhotoIdx(env) {
  try {
    const rows=await get(env,PHOTO_IDX,x=>Array.isArray(x)&&x.every(r=>plain(r)&&
      typeof r.k==='string'&&PHOTO_KEY_RE.test(r.k))&&
      new Set(x.map(r=>r.k)).size===x.length);
    return {status:rows===null?'missing':'ok',rows:rows||[]};
  } catch(e) {
    if (!(e instanceof Failure)) throw e;
    return {status:'corrupt'};
  }
}
async function loadPhotoMetas(env) {
  const out=[];
  for (const {name,metadata} of await keys(env,'phmeta:')) {
    const k=name.slice(7);
    requireThat(PHOTO_KEY_RE.test(k),503,'图库记录异常');
    let row=metadata;
    if (!row) row=await get(env,name);
    requireThat(plain(row)&&row.k===k&&PHOTO_KEY_RE.test(row.k),503,'图库记录异常');
    out.push(photoRowNorm(row));
  }
  return out;
}
// 版本号校验 + 冲突重试的索引写入。mutate 在读到最新索引后执行。
async function updatePhotoIdx(env,mutate) {
  for (let attempt=0; attempt<5; attempt++) {
    const rev0=await env.AUTH.get('ph:idxRev');
    const idx=await getPhotoIdx(env);
    if (idx.status==='corrupt') throw new Failure(503,'图库索引异常，请先恢复索引');
    const rows=mutate(idx.rows.map(r=>({...r})));
    requireThat(Array.isArray(rows),503,'图库索引异常');
    requireThat(rows.length<=PHOTO_CAP,409,'图库满了，等管理员清理一些再传。');
    const rev1=await env.AUTH.get('ph:idxRev');
    if (rev0!==rev1) continue;
    const sorted=rows.slice().sort((a,b)=>b.at-a.at);
    await put(env,PHOTO_IDX,sorted);
    await put(env,'ph:idxRev',crypto.randomUUID());
    return sorted;
  }
  throw new Failure(409,'图库索引正忙，请重试');
}
async function photoRows(env,cleanup=false) {
  const index=await getPhotoIdx(env);
  requireThat(index.status==='ok'||(!cleanup&&index.status==='missing'),503,'图库索引异常，请先恢复索引');
  const metas=await loadPhotoMetas(env);
  let changed=index.status==='missing'&&metas.length>0;
  const merged=()=>{
    const map=new Map(index.rows.map(r=>[r.k,r]));
    for (const m of metas) {
      const cur=map.get(m.k);
      if (!cur||!photoRowSame(cur,m)) { map.set(m.k,m); changed=true; }
    }
    return [...map.values()].sort((a,b)=>b.at-a.at);
  };
  const rows=merged();
  if (!changed) return rows;
  // 索引与 phmeta 失步：按 phmeta 合并且重建索引
  return await updatePhotoIdx(env,current=>{
    const map=new Map(current.map(r=>[r.k,r]));
    for (const m of metas) map.set(m.k,m);
    return [...map.values()];
  });
}
async function savePhotoMeta(env,row) {
  const norm=photoRowNorm(row);
  await put(env,'phmeta:'+norm.k,norm,{metadata:norm});
  return norm;
}
async function scanOrphans(env,live) {
  const out=[];
  for (const {name,metadata} of await keys(env,'ph:')) {
    const k=name.slice(3), at=metadata?.at;
    if (PHOTO_KEY_RE.test(k)&&!live.has(k)&&Number.isSafeInteger(at)&&at>0&&at<now()-DAY) out.push({k,at});
  }
  return out;
}
const ORPHAN_TOKEN_RE=/^[a-z0-9-]{16,64}$/;
async function orphanPreview(env) {
  const rows=await photoRows(env,true);          // 索引必须存在且可解析
  const live=new Set(rows.map(x=>x.k));
  const candidates=await scanOrphans(env,live);
  const emptyIndex=live.size===0;
  const warn=emptyIndex&&candidates.length>5
    ? '索引为空但存在大量超期实体（可能索引丢失）；确认清理需显式传 ackEmptyIndex=true，请先核对索引'
    : '';
  const token=crypto.randomUUID().replace(/-/g,'');
  const expiresAt=now()+15*60;
  await put(env,'ph:orphan:'+token,{token,expiresAt,candidates,emptyIndex,
    idxRev:(await env.AUTH.get('ph:idxRev'))||'',createdAt:now()},{expirationTtl:20*60});
  return json({ok:true,preview:true,rows:candidates.map(c=>c.k),candidates,count:candidates.length,
    token,expiresAt,warning:warn,truncated:false});
}
async function orphanConfirm(env,b) {
  const token=String(b.token||'');
  requireThat(ORPHAN_TOKEN_RE.test(token),400,'缺少预览令牌，请先重新预览');
  const stored=await get(env,'ph:orphan:'+token);
  requireThat(stored&&Array.isArray(stored.candidates),409,'预览已失效，请重新预览');
  requireThat(Number.isSafeInteger(stored.expiresAt)&&stored.expiresAt>now(),409,'预览已过期，请重新预览');
  // 确认时重新读取索引并重算当前孤儿集合，只删除 token 候选与当前孤儿的交集
  const rows=await photoRows(env,true);
  const live=new Set(rows.map(x=>x.k));
  const current=await scanOrphans(env,live);
  const currentMap=new Map(current.map(c=>[c.k,c.at]));
  const picked=[];
  for (const c of stored.candidates) {
    const k=c&&typeof c.k==='string'?c.k:'';
    if (PHOTO_KEY_RE.test(k)&&!live.has(k)&&currentMap.has(k)) picked.push(k);
  }
  if (live.size===0&&picked.length>5&&b.ackEmptyIndex!==true) {
    throw new Failure(409,'索引为空但待清理实体异常多，请先核对索引；确认无误请传 ackEmptyIndex:true');
  }
  let removed=0; const removedKeys=[];
  for (const k of picked) {
    const fresh=await photoRows(env,true);
    if (fresh.some(r=>r.k===k)) continue;
    const ent=await env.AUTH.get('ph:'+k,'arrayBuffer');
    if (!ent) continue;
    const at=currentMap.get(k);
    await env.AUTH.put('ph:trash:'+token+':'+k,ent,{metadata:{k,at,orphanToken:token},expirationTtl:7*DAY});
    await env.AUTH.delete('ph:'+k);
    await env.AUTH.delete('phmeta:'+k);
    removed++; removedKeys.push(k);
  }
  await env.AUTH.delete('ph:orphan:'+token);
  await audit(env,'photo_orphan',[]);
  return json({ok:true,preview:false,removed,count:removed,rows:removedKeys,token});
}
async function orphanRestore(env,b) {
  const token=String(b.token||'');
  requireThat(ORPHAN_TOKEN_RE.test(token),400,'缺少预览令牌');
  const prefix='ph:trash:'+token+':';
  let restored=0; const rows=[];
  for (const {name,metadata} of await keys(env,prefix)) {
    const k=name.slice(prefix.length);
    if (!PHOTO_KEY_RE.test(k)) continue;
    const ent=await env.AUTH.get(name,'arrayBuffer');
    if (!ent) continue;
    if (await env.AUTH.get('ph:'+k)) continue;
    await env.AUTH.put('ph:'+k,ent,{metadata:{at:metadata?.at||now()}});
    await env.AUTH.delete(name);
    restored++; rows.push(k);
  }
  await audit(env,'photo_orphan_restore',[]);
  return json({ok:true,restored,rows});
}
async function orphan(env,b) {
  const confirm=b.confirm===true||b.act==='orphan_confirm';
  if (b.act==='orphan_restore') return await orphanRestore(env,b);
  if (!confirm) return await orphanPreview(env);
  return await orphanConfirm(env,b);
}
async function getFbIdx(env) {
  const old=await get(env,FB_IDX,x=>Array.isArray(x)&&x.every(r=>plain(r)&&/^f[0-9a-z]{6,32}$/.test(r.k)));
  const legacy=new Map((old||[]).map(r=>[r.k,r]));
  const rows=[];
  for (const {name,metadata} of await keys(env,'fb:')) {
    const k=name.slice(3);
    if (!/^f[0-9a-z]{6,32}$/.test(k)) continue;
    const row=metadata||legacy.get(k);
    if (row) rows.push({...row,k});
  }
  return rows.sort((a,b)=>b.at-a.at);
}
async function saveFeedback(env,row,rec) {
  requireThat(rec,409);
  await put(env,'fb:'+row.k,rec,{metadata:row,expirationTtl:180*DAY});
}
