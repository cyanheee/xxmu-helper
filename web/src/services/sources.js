import { ERR, err } from '../core/result.js';
import { TOPICS } from '../core/bus.js';

const auth = kind => [ERR.AUTH, ERR.CHALLENGE].includes(kind);
const resolve = v => typeof v === 'function' ? v() : v ?? '';
const courseKey = x => String(x.courseId ?? x.meta?.courseid ?? x.classroomId);

function merge(old, result, field) {
  const rows = result[field] || [];
  if (!result.partial) return rows;
  const covered = new Set((result.courseResults || []).filter(c => ['ok','empty'].includes(c.status)).map(courseKey));
  const identity = x => JSON.stringify([courseKey(x),String(x.externalId)]);
  const ids = new Set(rows.filter(x => x.externalId != null).map(identity));
  return rows.concat((old?.[field] || []).filter(x => !covered.has(courseKey(x)) && !ids.has(identity(x)))
    .map(x => ({ ...x, stale: true })));
}

export function createSourceHub({ storage, snaps, net, account, bus, clock = { nowMs: Date.now }, random = Math.random }) {
  const registry = new Map(), flights = new Map(), generations = new Map(), log = [];
  const get = id => registry.get(id);
  const list = () => [...registry.values()];
  function context(s) {
    const { user: accountId = '', epoch } = account.get();
    const region = resolve(s.region), host = resolve(s.host), term = resolve(s.term);
    const key = JSON.stringify([s.id,accountId,region,host,term]);
    return Object.freeze({ accountId, epoch, region, host, term, key, regionEpoch:resolve(s.regionEpoch), generation: generations.get(s.id) || 0 });
  }
  function define(spec) {
    const id = spec.id;
    const s = { ...spec, refresh: step => refresh(id, step), logout: () => logout(id),
      cached: () => snaps.getRecord(context(s).key).lastGood?.data,
      loggedIn: () => (spec.loggedIn ? spec.loggedIn() : storage.readRaw(context(s).key + '__bound') === '1') };
    registry.set(id, s);
    return s;
  }
  function bind(id) {
    const c = context(get(id));
    storage.writeRaw(c.key + '__bound', '1');
    net.resume?.(c.host);
    generations.set(id, c.generation + 1);
  }
  function logout(id) {
    const s = get(id), c = context(s), bridge = storage.bridge;
    generations.set(id, c.generation + 1);
    flights.delete(id);
    snaps.clearDomain(c.key);
    for (const k of [c.key + '__bound', c.key + ':retry', 'snap:' + c.key + '__bak']) storage.remove(k);
    s.onLogout?.();
    const domain = s.domain || c.host;
    if (domain && bridge) {
      if (bridge.has('clearCookieForDomain')) bridge.call('clearCookieForDomain', domain);
      else bridge.call('clearCookieFor', `https://${domain}/`);
    }
    bus.emit(TOPICS.HOMEWORK_CHANGED, { id });
  }
  function status() {
    return list().map(s => {
      const { key } = context(s);
      const { lastGood: good, lastAttempt: attempt } = snaps.getRecord(key);
      const data = good?.data, lastGoodAt = good?.committedAt ?? 0;
      const age = clock.nowMs() - lastGoodAt;
      const fresh = !!good && data.synced_at !== 0 && age >= 0 && age < (s.gapMs ?? 1800000);
      const kind = attempt && !attempt.ok ? attempt.kind : null;
      const works = data?.works.length || 0, exams = data?.exams.length || 0;
      const loggedIn = !!s.loggedIn();
      return { id: s.id, label: s.label, short: s.short, works, exams, count: works + exams, loggedIn,
        state: kind || (!loggedIn ? 'nologin' : data?.partial ? 'partial' : good ? 'ok' : 'idle'),
        stale: !!kind || !!data?.partial || !fresh, fresh, lastGoodAt, lastErrorKind: kind, error: attempt?.error || '',
        synced_at: data?.synced_at ?? 0, coverage: good?.coverage,
        nextRetryAt: storage.read(key + ':retry', {}).value.nextRetryAt || 0, attemptedAt: attempt?.at };
    });
  }
  function live() {
    const sources = status(), out = { sources, works: [], exams: [], source: 'multi', synced_at: 0 };
    for (const { id, stale, lastGoodAt, lastErrorKind, synced_at } of sources) {
      const data = get(id).cached();
      if (!data) continue;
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
    try { r = await s.fetch({ ...c, step, net: net.round(s.budgetMs, { auto, priority: auto ? 0 : 5 }) }); }
    catch { r = err(ERR.STRUCTURE, '读取来源时发生异常'); }
    if (JSON.stringify(c) !== JSON.stringify(context(s)) || !s.loggedIn()) return err(ERR.STALE, '登录或区域已变更');
    if (!r || (r.ok && (![r.works,r.exams].every(Array.isArray) ||
      (!r.works.length && !r.exams.length && !r.emptyConfirmed && !r.partial)))) r = err(ERR.STRUCTURE, '未能确认列表内容');
    const retryKey = key + ':retry';
    if (!r.ok || r.partial) {
      const count = Math.min(2, storage.read(retryKey, {}).value.count ?? 0);
      const delay = [60000,300000,900000][count] * (.9 + random() * .2);
      storage.write(retryKey, { count: count + 1, nextRetryAt: clock.nowMs() + Math.round(delay) });
    } else storage.remove(retryKey);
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
    } else net.resume?.(c.host);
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
  return { define, get, list, status, live, refresh, bind, logout, auto, autoDiag: () => log.slice(),
    refreshAll: () => Promise.all(list().map(s => refresh(s.id))), openLogin: id => get(id)?.openLogin?.() };
}
