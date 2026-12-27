import { TOPICS } from '../core/bus.js';
import { stableHash } from '../core/util.js';

const clean=s=>String(s ?? '').normalize('NFKC').trim();
const norm=s=>clean(s).replace(/\s+/g,'').toLowerCase();
function time(t) {
  const n=typeof t==='string' && /^\d{4}-\d\d?-\d\d? /.test(t)?Date.parse(t):Number(t);
  return Number.isFinite(n) && n>0 ? (n>=1e9 && n<1e11?n*1000:n) : null;
}
const kinds=['done','pending','overdue','unknown'];
const validRows=a=>Array.isArray(a) && a.every(x=>typeof x?.title==='string' && clean(x.title) && ['work','exam'].includes(x.type));
const dict=x=>x && typeof x==='object' && !Array.isArray(x);

// 时间统一为毫秒。无远端 ID 时保留截止时间作为区分依据，避免同名多场考试互吞。
export function normalizeHomeworkItem(x,source=x.source,typeHint) {
  const externalId=String(x.externalId ?? ''), courseId=clean(x.courseId ?? x.meta?.courseid), courseName=clean(x.courseName || x.course);
  const classid=clean(x.classid ?? x.meta?.classid);
  const title=clean(x.title || x.name), type=x.type || typeHint || (x.meta?.examid || externalId.includes(':exam:')?'exam':'work'), status=clean(x.status);
  const dueAt=time(x.dueAt ?? x.due ?? x.end), startAt=time(x.startAt ?? x.start);
  const fallback=[courseId,classid,norm(courseName),norm(title),startAt,dueAt];
  const suffix=externalId && (courseId || classid)?'|'+JSON.stringify([courseId,classid]):'';
  const key=`${source}|${externalId || '#'+stableHash(JSON.stringify(fallback))}|${type}${suffix}`;
  let statusKind=x.statusKind;
  if (!kinds.includes(statusKind)) {
    if (/已过期|逾期未交|超时未交/.test(status)) statusKind='overdue';
    else if (/已提交|已完成|已交/.test(status)) statusKind='done';
    else if (/未交|待做|未提交|未完成/.test(status)) statusKind='pending';
    else statusKind=x.doneReliable===true && typeof x.done==='boolean' ? (x.done?'done':'pending') : 'unknown';
  }
  return {key,source,externalId,courseId,classid,courseName,title,type,startAt,dueAt,status,statusKind,
    done:statusKind==='done',doneReliable:statusKind!=='unknown' && x.doneReliable!==false,updatedAt:time(x.updatedAt)};
}
export const normalizeHomework=normalizeHomeworkItem;
const shard=x=>JSON.stringify([clean(x.courseId),clean(x.classid),x.type]);

export function mergeObservation(old,next) {
  if (!old) return next;
  if (old.updatedAt && next.updatedAt && old.updatedAt>next.updatedAt) return old;
  const out={...old,...next,dueAt:next.dueAt ?? old.dueAt,startAt:next.startAt ?? old.startAt,updatedAt:next.updatedAt ?? old.updatedAt};
  if (old.dueAt && next.dueAt && old.dueAt!==next.dueAt) out.previousDueAt=old.dueAt;
  return out;
}

function related(a,b) {
  if (a.source===b.source || a.type!==b.type || norm(a.title)!==norm(b.title)) return false;
  if (!a.dueAt || !b.dueAt || Math.abs(a.dueAt-b.dueAt)>600000) return false;
  if (a.courseId && b.courseId) return a.courseId===b.courseId;
  return a.courseName && norm(a.courseName)===norm(b.courseName);
}

export function groupHomework(items) {
  const groups=[];
  for (const item of [...items].sort((a,b)=>a.key.localeCompare(b.key))) {
    const group=groups.find(g=>g.every(other=>related(item,other)));
    if (group) group.push(item);
    else groups.push([item]);
  }
  const out=[];
  for (const g of groups) {
    const groupId=g.length>1 ? stableHash(JSON.stringify(g.map(x=>x.key))) : null;
    for (const item of g) out.push({...item,groupId});
  }
  return out;
}

const validPatch=p=>dict(p) && Object.keys(p).every(k=>k==='dueAt' ? !!time(p[k]) : k==='statusKind' && kinds.includes(p[k]));
export function createHomeworkStore({storage,snaps,bus,scope=''}) {
  const prefix='homework:'+JSON.stringify(scope)+':';
  const sources=()=>storage.read(prefix+'sources',[],a=>Array.isArray(a) && a.every(s=>typeof s==='string' && s));
  const overrides=()=>storage.read(prefix+'manualOverrides',{},v=>dict(v) && Object.keys(v).every(k=>validPatch(v[k])));
  function register(source) {
    const r=sources();
    if (r.status==='corrupt') return {ok:false,blockedByCorrupt:true};
    if (!clean(source) || typeof source!=='string') return {ok:false,error:'缺少来源'};
    return r.value.includes(source) ? {ok:true} : storage.write(prefix+'sources',r.value.concat(source));
  }
  const key=s=>prefix+'source:'+s;
  function notify(w) {
    if (w.ok) bus.emit(TOPICS.HOMEWORK_CHANGED,getAggregated());
    return w;
  }
  function recordFailure(source,reason={}) {
    const w=register(source);
    if (!w.ok) return w;
    return notify(snaps.recordFailure(key(source),reason));
  }
  function commitSource(source,items,meta={}) {
    const coverage=meta.coverage;
    const ratio=dict(coverage)?coverage.done/coverage.total:coverage ?? 1;
    const partial=ratio<1 || !Number.isFinite(ratio) || meta.degraded || meta.partial;
    if (Array.isArray(items)) items=items.map(x=>dict(x)?normalizeHomeworkItem(x,source,meta.type):null);
    if (!validRows(items) || meta.ok===false || (!items.length && !(meta.coveredShards?.length || (meta.authoritativeEmpty && !partial)))) {
      recordFailure(source,{kind:validRows(items)?'degraded':'structure',error:'本次读取不完整，已保留上次记录'});
      return {ok:false};
    }
    const w=register(source);
    if (!w.ok) return w;
    const record=snaps.getRecord(key(source));
    const prev=record.lastGood?.data;
    if (record.corruptRaw || (record.lastGood && !validRows(prev))) return {ok:false,blockedByCorrupt:true,readError:'来源缓存损坏'};
    const old=new Map((validRows(prev)?prev:[]).map(x=>{
      const key=x.externalId?normalizeHomeworkItem(x,source).key:x.key;
      return [key,{...x,key}];
    }));
    const current=new Map();
    const covered=new Set([...items,...(meta.coveredShards || [])].map(shard));
    for (const n of items) {
      // 无 ID 且缺时间时，只继承唯一匹配的旧记录，不猜测多场同名考试。
      if (!n.externalId && !n.dueAt && !old.has(n.key)) {
        const candidates=[...old.values()].filter(x=>!x.externalId && shard(x)===shard(n)
          && norm(x.title)===norm(n.title) && norm(x.courseName)===norm(n.courseName) && x.startAt===n.startAt);
        if (candidates.length===1) n.key=candidates[0].key;
      }
      current.set(n.key,mergeObservation(current.get(n.key) || old.get(n.key),n));
    }
    for (const x of old.values()) {
      if (current.has(x.key)) continue;
      if (meta.merge || (!covered.has(shard(x)) && (covered.size || partial || (meta.type && meta.type!==x.type)))) current.set(x.key,x);
    }
    return notify(snaps.commitSuccess(key(source),[...current.values()],{...meta,source,count:current.size}));
  }
  function importLegacySnapshot(source,snapshot) {
    const {works=[],exams=[],synced_at}=snapshot || {};
    if (![works,exams].every(a=>Array.isArray(a) && a.every(dict)) || !time(synced_at)) return {ok:false,error:'旧快照格式无效'};
    return commitSource(source,[...works.map(x=>({...x,type:'work'})),...exams.map(x=>({...x,type:'exam'}))],
      {merge:true,committedAt:time(synced_at),authoritativeEmpty:true});
  }
  function setOverride(itemKey,patch) {
    const r=overrides();
    if (r.status==='corrupt') return {ok:false,blockedByCorrupt:true};
    if (!itemKey?.includes('|') || (patch!==null && !validPatch(patch))) return {ok:false,error:'请检查修正内容'};
    if (patch===null) delete r.value[itemKey];
    else r.value[itemKey]=patch;
    return notify(storage.write(prefix+'manualOverrides',r.value));
  }
  function getAggregated() {
    const index=sources(), manual=overrides();
    const items=[], attempts=[], conflicts=[], errors=[];
    if (index.status==='corrupt') errors.push('来源列表损坏');
    if (manual.status==='corrupt') errors.push('手动修正记录损坏');
    for (const source of index.value) {
      const r=snaps.getRecord(key(source));
      attempts.push({source,lastAttempt:r.lastAttempt});
      if (r.corruptRaw || (r.lastGood && !validRows(r.lastGood.data))) { errors.push(`${source} 缓存损坏`); continue; }
      for (const item of r.lastGood?.data || []) {
        const patch=manual.value[item.key] || {};
        for (const field of Object.keys(patch)) if (patch[field]!==item[field]) conflicts.push({key:item.key,field,remote:item[field],manual:patch[field]});
        const out={...item,...patch,stale:r.lastAttempt?.ok===false};
        if (patch.statusKind) { out.done=patch.statusKind==='done'; out.doneReliable=patch.statusKind!=='unknown'; }
        items.push(out);
      }
    }
    return {items:groupHomework(items),attempts,conflicts,readError:errors.join('；')};
  }
  return {getAggregated,commitSource,importLegacySnapshot,recordFailure,setOverride};
}
