import { ERR, err } from '../core/result.js';
import { TOPICS } from '../core/bus.js';

const auth = kind => [ERR.AUTH, ERR.CHALLENGE].includes(kind);
const resolve = v => typeof v === 'function' ? v() : v ?? '';
const courseKey = x => JSON.stringify([String(x.courseId ?? x.meta?.courseid ?? x.classroomId),String(x.classid ?? x.meta?.classid ?? '')]);

function merge(old, result, field) {
  const rows = result[field] || [];
  if (!result.partial && !result.courseResults?.some(c=>c.covered && !c.covered[field])) return rows;
  const covered = new Set((result.courseResults || []).filter(c => c.covered?.[field] ?? ['ok','empty'].includes(c.status)).map(courseKey));
  const identity = x => JSON.stringify([courseKey(x),String(x.externalId)]);
  const ids = new Set(rows.filter(x => x.externalId != null).map(identity));
  return rows.concat((old?.[field] || []).filter(x => !covered.has(courseKey(x)) && !ids.has(identity(x)))
    .map(x => ({ ...x, stale: true })));
}

export function createSourceHub({ storage, snaps, net, account, bus, clock = { nowMs: Date.now }, random = Math.random }) {
  const registry = new Map(), flights = new Map(), generations = new Map(), log = [];
  const locks=new Set(), retries=new Map();
  const lockKey=id=>'source:'+id+':loggedOutLocked';
  const locked=id=>locks.has(id)||storage.readRaw(lockKey(id))==='1';
  const retry=k=>retries.get(k)??storage.read(k,{}).value;
  function reset(key){retries.set(key+':retry',{});storage.remove(key+':retry');}
  function resume(s,c){for(const h of new Set([c.host,...(s.hosts||[])]))if(h)net.resume?.(h);}
  const get = id => registry.get(id);
  const list = () => [...registry.values()];
  function context(s) {
    const { user: accountId = '', epoch } = account.get();
    const region = resolve(s.region), host = resolve(s.host), term = resolve(s.term);
    const key = JSON.stringify([s.id,accountId,region,host,term]);
    return Object.freeze({ accountId, epoch, region, host, term, key, regionEpoch:resolve(s.regionEpoch), generation: generations.get(s.id) || 0 });
  }
  function define(spec) {
    const id = spec?.id;
    if(typeof id!=='string'||!id.trim()||typeof spec.fetch!=='function')return false;
    const legacy=!!spec.logout || (spec.gapMs>0 && spec.gapMs<10000);
    const s = { ...spec, gapMs:legacy && spec.gapMs<10000?spec.gapMs*1000:spec.gapMs,
      onLogout:spec.onLogout||spec.logout, refresh: step => refresh(id, step), logout: () => logout(id),
      cached: () => snaps.getRecord(context(s).key).lastGood?.data,
      loggedIn: () => !locked(id) && (spec.loggedIn ? spec.loggedIn() : storage.readRaw(context(s).key + '__bound') === '1') };
    registry.set(id, s);
    return s;
  }
  function bind(id) {
    const s=get(id),c = context(s);
    locks.delete(id);storage.remove(lockKey(id));reset(c.key);
    const rec=snaps.getRecord(c.key);
    if(auth(rec.lastAttempt?.kind))storage.write('snap:'+c.key,{...rec,lastAttempt:null});
    storage.writeRaw(c.key + '__bound', '1');
    resume(s,c);
    generations.set(id, c.generation + 1);
  }
  function logout(id) {
    const s = get(id), c = context(s), bridge = storage.bridge;
    locks.add(id);const persisted=storage.writeRaw(lockKey(id),'1');
    generations.set(id, c.generation + 1);
    flights.delete(id);
    snaps.clearDomain(c.key);
    for (const k of [c.key + '__bound', c.key + ':retry', 'snap:' + c.key + '__bak']) storage.remove(k);
    reset(c.key);
    let cleared=true;
    try {if(s.onLogout?.()===false)cleared=false;}catch{cleared=false;}
    const domain = s.domain || c.host;
    if (domain) {
      try {
        const r=bridge.has('clearCookieForDomain')?bridge.call('clearCookieForDomain',domain):bridge.call('clearCookieFor',`https://${domain}/`);
        if(!r.ok || r.value===false)cleared=false;
      }catch{cleared=false;}
    }
    bus.emit(TOPICS.HOMEWORK_CHANGED, { id });
    return {ok:!!persisted&&cleared,loggedOutLocked:true,error:!persisted?'退出标记保存失败，请勿重新启动':cleared?'':'本地退出标记已设，但 Cookie 清理未完全成功，重新登录前不会抓取'};
  }
  function status() {
    return list().map(s => {
      const { key } = context(s);
      const { lastGood: good, lastAttempt: attempt } = snaps.getRecord(key);
      const data = good?.data, lastGoodAt = good?.committedAt ?? 0;
      const age = clock.nowMs() - lastGoodAt;
      const fresh = !!good && age >= 0 && age < (s.gapMs ?? 1800000);
      const kind = attempt && !attempt.ok ? attempt.kind : null;
      const works = data?.works.length || 0, exams = data?.exams.length || 0;
      const loggedIn = !!s.loggedIn();
      return { id: s.id, label: s.label, short: s.short, works, exams, count: works + exams, loggedIn,
        state: kind || (!loggedIn ? 'nologin' : data?.partial ? 'partial' : good ? 'ok' : 'idle'),
        stale: !!kind || !!data?.partial || !fresh, fresh, lastGoodAt, lastErrorKind: kind, error: attempt?.error || '',
        synced_at: data?.synced_at ?? 0, coverage: good?.coverage,
        loggedOutLocked:locked(s.id),nextRetryAt: retry(key+':retry').nextRetryAt || 0, attemptedAt: retry(key+':retry').at ?? attempt?.at };
    });
  }
  function live() {
    const sources = status(), out = { sources, works: [], exams: [], source: 'multi', synced_at: 0 };
    for (const { id, stale, lastGoodAt, lastErrorKind, synced_at } of sources) {
      const data = get(id).cached();
      if (!data || locked(id)) continue;
      out.synced_at = Math.max(out.synced_at, synced_at);
      for (const field of ['works','exams']) for (const x of data[field]) {
        out[field].push({ ...x, _source: id, source: id, stale: stale || !!x.stale, lastGoodAt, lastErrorKind });
      }
    }
    return { ...out, total: out.works.length + out.exams.length };
  }
  async function execute(s, c, auto, step) {
    const { key, accountId: owner, region, term } = c;
    let r;
    try {
      // 旧 fetch(step) 调用函数，新适配器解构同一参数的上下文属性。
      const progress=(...args)=>{try{step?.(...args);}catch{ /* 进度显示失败不影响同步 */ }};
      r = await s.fetch(Object.assign(progress,{ ...c, step:progress, net: net.round(s.budgetMs, { auto, priority: auto ? 0 : 5 }) }));
      if(r && r.ok==null && Array.isArray(r.works))r={ok:true,exams:[],...r};
    }
    catch { r = err(ERR.STRUCTURE, '读取来源时发生异常'); }
    if (JSON.stringify(c) !== JSON.stringify(context(s)) || !s.loggedIn()) return err(ERR.STALE, '登录或区域已变更');
    if (!r || (r.ok && (![r.works,r.exams].every(Array.isArray) ||
      (!r.works.length && !r.exams.length && !r.emptyConfirmed && !r.partial)))) r = err(ERR.STRUCTURE, '未能确认列表内容');
    const retryKey = key + ':retry';
    if (!r.ok || r.partial) {
      const count = Math.min(2, retry(retryKey).count ?? 0);
      const delay = [60000,300000,900000][count] * (.9 + random() * .2);
      const at=clock.nowMs(),record={count:count+1,at,nextRetryAt:at+Math.round(delay)};
      retries.set(retryKey,record);storage.write(retryKey,record);
    } else reset(key);
    if (!r.ok) {
      snaps.recordFailure(key, r);
      if (auth(r.kind)) net.block?.(c.host, r.kind);
      return r;
    }
    const prev = s.cached(), ts = r.synced_at ?? r.syncedAt;
    const data = { works: merge(prev,r,'works'), exams: merge(prev,r,'exams'), partial: !!r.partial,
      synced_at: ts != null && Number.isFinite(+ts) ? +ts : Math.floor(clock.nowMs()/1000) };
    const saved = snaps.commitSuccess(key, data, { owner, region, term, source: s.id, coverage: r.coverage, meta: r.meta });
    if (!saved.ok) return err(ERR.CORRUPT, '快照保存失败');
    if(auth(r.authKind)) {
      snaps.recordFailure(key,err(r.authKind,'部分课程需要重新登录'));
      net.block?.(c.host,r.authKind);
    } else resume(s,c);
    bus.emit(TOPICS.HOMEWORK_CHANGED, { id: s.id });
    return r;
  }
  function refresh(id, step, auto = false) {
    const s = get(id);
    if (!s?.loggedIn()) return Promise.resolve(err(ERR.AUTH, '请先登录'));
    const c = context(s), token = JSON.stringify(c), current = flights.get(id);
    if (current?.token === token) return current.promise;
    const promise = execute(s,c,auto,step);
    function cleanup() {
      if (flights.get(id)?.promise === promise) flights.delete(id);
    }
    promise.then(cleanup,cleanup);
    flights.set(id, { token, promise });
    return promise;
  }
  async function auto(done) {
    const at = clock.nowMs(), skipped = [], jobs = [];
    for (const s of status()) {
      const reason = !s.loggedIn ? 'nologin' : auth(s.lastErrorKind) ? s.lastErrorKind :
        get(s.id).canAuto?.() === false ? 'manual' : at >= s.attemptedAt && at < s.nextRetryAt ? 'backoff' :
          !s.stale && s.fresh ? 'fresh' : null;
      if (reason) skipped.push({ id: s.id, reason });
      else jobs.push(refresh(s.id, null, true).then(r => ({ id: s.id, ok: r.ok, kind: r.kind })));
    }
    const entry = { at, skipped, results: await Promise.all(jobs) };
    log.unshift(entry);
    log.splice(8);
    done?.(entry);
    return entry;
  }
  function commitManual(id,data,meta={}){
    const s=get(id);
    if(!s || locked(id))return err(ERR.AUTH,'请先重新绑定');
    const c=context(s);
    if((meta.owner && meta.owner!==c.accountId)||(meta.term && c.term && meta.term!==c.term))return err(ERR.STALE,'账号或学期不符');
    if(data?.ok===false || ![data?.works,data?.exams].every(Array.isArray))return err(ERR.STRUCTURE,'导入数据格式有误');
    const result=snaps.commitSuccess(c.key,{works:data.works,exams:data.exams,state:data.state,synced_at:data.synced_at??data.syncedAt??0},
      {owner:c.accountId,term:c.term||meta.term,region:c.region,source:id,meta});
    if(result.ok){generations.set(id,c.generation+1);reset(c.key);bus.emit(TOPICS.HOMEWORK_CHANGED,{id});}
    return result;
  }
  function importLegacyCache(id,raw,meta){
    if(get(id)?.cached())return {ok:true,skipped:true};
    let data;try{data=typeof raw==='string'?JSON.parse(raw):raw;}catch{return err(ERR.CORRUPT,'旧缓存损坏');}
    return commitManual(id,data,meta);
  }
  return { define, get, list, status, live, refresh, bind, logout, auto,commitManual,importLegacyCache, autoDiag: () => log.slice(),
    refreshAll: () => Promise.all(list().map(s => refresh(s.id))), openLogin: id => get(id)?.openLogin?.() };
}
