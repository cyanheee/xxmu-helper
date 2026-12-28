/**
 * 教务课表同步胶水（boot）：登录成功 / 后台刷新 / 手动按钮共用同一套逻辑。
 * 与 ui/academic/schedule.js 里的同步请求保持一致（青果教务课表接口 + 原生 Cookie 桥）。
 */
import { parseScheduleHtml } from '../domain/schedule-parse.js';

export const KB_HOST = 'https://qgjw.hamu.edu.cn';

export function createSchoolSync({ net, account, epoch, scheduleStore, calState }) {
  let inflight = null;

  function termParts(termId) {
    const m = /^(\d{4})-(\d{4})-([12])$/.exec(String(termId || ''));
    if (!m) return null;
    return { year: m[1], xq: Number(m[3]) - 1, term: termId };
  }

  async function run(scopeOverride) {
    const cal = (() => { try { return calState() || {}; } catch { return {}; } })();
    const acc = account.get();
    const scope = scopeOverride || epoch.current();
    if (!acc.user) return { ok: false, kind: 'auth', error: '请先登录教务并确认学号' };
    if (!scope.account || scope.account !== acc.user) return { ok: false, kind: 'stale', error: '账号已变更，请重试' };
    const tp = termParts(scope.term || cal.termId);
    if (!tp) return { ok: false, kind: 'structure', error: '请先确认查询学期（如 2026-2027-1）' };
    const totalWeeks = cal.totalWeeks || 21;
    const params = btoa(`xn=${tp.year}&xq=${tp.xq}&xh=${scope.account}`);
    const url = `${KB_HOST}/student/wsxk.xskcb_excel10319.jsp?params=${encodeURIComponent(params)}`;
    const res = await net.request(url, {
      cookieUrl: KB_HOST,
      referer: KB_HOST + '/student/xkjg.wdkb.jsp?menucode=S20301',
    });
    if (!res || !res.ok) return { ok: false, kind: (res && res.kind) || 'network', error: (res && res.error) || '课表请求失败' };
    if (!epoch.isCurrent(scope)) return { ok: false, kind: 'stale', error: '账号或学期已变更，请重新同步' };
    const parsed = parseScheduleHtml(res.body, totalWeeks);
    try {
      return scheduleStore.commitSync(parsed, scope);
    } catch (e) {
      return { ok: false, kind: 'structure', error: String((e && e.message) || e) };
    }
  }

  function sync(scopeOverride) {
    if (inflight) return inflight;
    const p = Promise.resolve().then(() => run(scopeOverride)).catch((e) => ({ ok: false, kind: 'network', error: String((e && e.message) || e) }));
    inflight = p;
    p.then(() => { if (inflight === p) inflight = null; }, () => { if (inflight === p) inflight = null; });
    return p;
  }

  return { sync, termParts };
}
