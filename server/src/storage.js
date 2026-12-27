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
async function getPhotoIdx(env) {
  try {
    const rows=await get(env,PHOTO_IDX,x=>Array.isArray(x)&&x.every(r=>plain(r)&&/^p[0-9a-z]{6,32}$/.test(r.k)));
    return {status:rows===null?'missing':'ok',rows:rows||[]};
  } catch(e) {
    if (!(e instanceof Failure)) throw e;
    return {status:'corrupt'};
  }
}
async function photoRows(env,cleanup=false) {
  const index=await getPhotoIdx(env);
  requireThat(index.status==='ok'||(!cleanup&&index.status==='missing'),503,'图库索引异常，请先恢复索引');
  return index.rows;
}
async function orphan(env,b) {
  const live=new Set((await photoRows(env,true)).map(x=>x.k));
  const rows=[];
  for (const {name,metadata} of await keys(env,'ph:')) {
    const k=name.slice(3), at=metadata?.at;
    if (/^p[0-9a-z]{6,32}$/.test(k)&&!live.has(k)&&Number.isSafeInteger(at)&&at>0&&at<now()-DAY) rows.push(k);
  }
  let removed=0;
  if (b.confirm===true) {
    for (const k of rows) {
      if ((await photoRows(env,true)).some(r=>r.k===k)) continue;
      await env.AUTH.delete('ph:'+k);
      removed++;
    }
    await audit(env,'photo_orphan',[]);
  }
  return json({ok:true,rows,removed,preview:b.confirm!==true});
}
async function putPhotoIdx(env,rows) {
  const merged=new Map((await photoRows(env)).map(r=>[r.k,r]));
  const {k,act}=env.body||{};
  if (act==='del') merged.delete(k);
  for (const row of rows) if (row.k===k || (!act&&!merged.has(row.k))) merged.set(row.k,row);
  requireThat(merged.size<=PHOTO_CAP,409);
  await put(env,PHOTO_IDX,[...merged.values()].sort((a,b)=>b.at-a.at));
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
