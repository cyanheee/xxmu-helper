/**
 * 快照仓库：核心不变量 —— 临时失败永远不覆盖 lastGood。
 * 每个源/域存一个记录：{ schema:1, lastGood, lastAttempt, revision }
 * lastGood: { data, committedAt, source, term, owner, coverage, meta }
 * lastAttempt: { at, ok, kind, error, count, durationMs }
 */
export function createSnapshotStore({ storage, clock = { nowMs: () => Date.now() } }) {
  const keyFor = (domain) => 'snap:' + domain;
  const isShape = (v) => !!(v && typeof v === 'object' && v.schema === 1);

  function getRecord(domain) {
    const r = storage.read(keyFor(domain), null, isShape);
    if (r.status === 'ok') return r.value;
    if (r.status === 'corrupt') return { schema: 1, lastGood: null, lastAttempt: { at: 0, ok: false, kind: 'corrupt', error: r.error }, revision: 0, corruptRaw: true };
    return { schema: 1, lastGood: null, lastAttempt: null, revision: 0 };
  }

  function commitSuccess(domain, data, meta = {}) {
    const prev = getRecord(domain);
    const now = clock.nowMs();
    const lastGood = {
      data,
      committedAt: meta.committedAt || now,
      source: meta.source || domain,
      term: meta.term || '',
      owner: meta.owner || '',
      region: meta.region || '',
      coverage: meta.coverage ?? 1,
      meta: meta.meta || {},
    };
    const rec = {
      schema: 1,
      lastGood,
      lastAttempt: { at: now, ok: true, kind: 'ok', error: '', count: meta.count ?? 0, durationMs: meta.durationMs || 0 },
      revision: (prev.revision || 0) + 1,
    };
    const w = storage.write(keyFor(domain), rec, { force: false });
    if (!w.ok) {
      // 原记录损坏阻断时，允许显式覆盖并保留 __corrupt 备份（上面已写）
      const w2 = storage.write(keyFor(domain), rec, { force: true });
      if (!w2.ok) return { ok: false, error: w2.error || 'write-failed' };
    }
    return { ok: true, record: rec };
  }

  function recordFailure(domain, { kind = 'network', error = '', durationMs = 0 } = {}) {
    const prev = getRecord(domain);
    const rec = {
      ...prev,
      lastAttempt: { at: clock.nowMs(), ok: false, kind, error: String(error || ''), durationMs },
    };
    // lastGood 原样保留
    const w = storage.write(keyFor(domain), rec);
    return { ok: w.ok, record: rec };
  }

  function clearDomain(domain) { storage.remove(keyFor(domain)); }

  return { getRecord, commitSuccess, recordFailure, clearDomain };
}
