/**
 * 多源作业/考试 hub 总装（boot 胶水层）
 * - 四个来源：学习通、雨课堂、知到、喜鹊儿
 * - 原生登录回调：openWebFor → REQ_CX；openLoginFor → REQ_SRC；
 *   教务登录 → REQ_LOGIN（喜鹊儿复用教务登录态）
 * - 旧缓存迁移后的快照导回 hub / hwStore
 */
import { TOPICS } from '../core/bus.js';
import { createSourceHub } from '../services/sources.js';
import { createChaoxing } from '../adapters/chaoxing.js';
import { createYuketang } from '../adapters/yuketang.js';
import { createZhihuishu } from '../adapters/zhihuishu.js';
import { createXiqueer } from '../adapters/xiqueer.js';
import { secretStr, HOME_KEY } from '../adapters/zhs-form.js';
import { normalizeHomeworkItem } from '../domain/homework.js';

export const SOURCE_IDS = Object.freeze(['chaoxing', 'yuketang', 'zhihuishu', 'xiqueer']);

export const CX_LOGIN_URL = 'https://passport2.chaoxing.com/login?fid=&refer=' + encodeURIComponent('https://i.chaoxing.com');
export const ZHS_LOGIN_URL = 'https://onlineweb.zhihuishu.com/';
export const ZHS_BAD_HINTS = '/login||passport||/signin||/qrcode||/bind';
export const YKT_BAD_HINTS = '/login||/passport||/signin||/qrcode||/bind';
export const ZHS_OK_SENTINEL = '/__xxmu_zhs_manual_done__/';
export const YKT_OK_SENTINEL = '/__xxmu_ykt_manual_done__/';
const YKT_REGION_NAMES = { changjiang: '长江', standard: '雨课堂', hetang: '荷塘', huanghe: '黄河' };
export const KB_HOST = 'https://qgjw.hamu.edu.cn/';
const ZHS_HOSTS = [
  'https://onlineservice-api.zhihuishu.com/',
  'https://studentexam-api.zhihuishu.com/',
  'https://online.zhihuishu.com/',
  'https://passport.zhihuishu.com/',
];
const CX_HOST = 'https://mooc1.chaoxing.com/';

export function hasCookie(bridge, url) {
  try {
    const r = bridge.call('hasCookieFor', url);
    return !!(r && r.ok && r.value);
  } catch { return false; }
}

export function createSources({ bridge, storage, snaps, net, account, bus, clock, calState }) {
  const term = () => {
    try { const c = calState(); return (c && c.termId) || ''; } catch { return ''; }
  };
  const cx = createChaoxing({ bridge, clock });
  const ykt = createYuketang({ storage });
  const zhs = createZhihuishu({ storage, bridge });
  const xq = createXiqueer({ storage, clock });
  const hub = createSourceHub({ storage, snaps, net, account, bus, clock });

  const cxLogin = () => {
    bridge.call('openWebFor', CX_LOGIN_URL, '登录学习通', true);
    return true;
  };
  const yktLogin = () => {
    const regionId = ykt.region();
    const title = '登录 / 绑定雨课堂 · ' + (YKT_REGION_NAMES[regionId] || regionId);
    bridge.call('openLoginFor', ykt.host() + '/web', title, YKT_BAD_HINTS, YKT_OK_SENTINEL, '', '__onSrcDone_yuketang');
    return true;
  };
  const zhsLogin = () => {
    bridge.call('openLoginFor', ZHS_LOGIN_URL, '登录知到（智慧树）', ZHS_BAD_HINTS, ZHS_OK_SENTINEL, '', '__onSrcDone_zhihuishu');
    return true;
  };
  const xqLogin = () => {
    bridge.call('openLogin');
    return true;
  };

  hub.define({
    ...cx,
    label: '学习通',
    short: '超星',
    term,
    region: () => '',
    openLogin: cxLogin,
  });
  hub.define({
    ...ykt,
    label: '雨课堂',
    short: '雨课堂',
    term,
    region: () => '',
    loggedIn: () => storage.readRaw('ykt_auth') === '1' && hasCookie(bridge, ykt.host() + '/'),
    openLogin: yktLogin,
  });
  hub.define({
    ...zhs,
    label: '知到 / 智慧树',
    short: '知到',
    term,
    region: () => '',
    openLogin: zhsLogin,
  });
  hub.define({
    ...xq,
    label: '喜鹊儿 / 青果',
    short: '喜鹊',
    term,
    region: () => '',
    host: () => '',
    loggedIn: () => hasCookie(bridge, KB_HOST),
    openLogin: xqLogin,
  });

  /** 给 authFlow.verifyPlatformSession 用：知到 B 通道课程查询业务成功（允许空数组） */
  async function verifyPlatformSession(platform) {
    if (!/^(zhihuishu|zhs|知到)$/i.test(String(platform || ''))) return { ok: false };
    const origin = 'https://onlineservice-api.zhihuishu.com';
    try {
      const res = await net.request(origin + '/gateway/t/v1/student/course/share/queryShareCourseInfo', {
        method: 'POST',
        ct: 'application/x-www-form-urlencoded',
        body: 'secretStr=' + encodeURIComponent(secretStr({ status: 0, pageNo: 1, pageSize: 1 }, HOME_KEY)),
        cookieUrl: origin + '/',
        referer: origin + '/',
        timeoutMs: 15000,
      });
      if (!res || !res.ok) return { ok: false, kind: res && res.kind, msg: (res && res.error) || '网络未返回' };
      const j = JSON.parse(res.body);
      const dtos = j && j.result && j.result.courseOpenDtos !== undefined ? j.result.courseOpenDtos : j && j.courseOpenDtos;
      if (Number(j && j.code) === 200 && Array.isArray(dtos)) return { code: 200, result: { courseOpenDtos: dtos } };
      return { ok: false, msg: '平台未确认登录' };
    } catch (e) {
      return { ok: false, msg: String((e && e.message) || e) };
    }
  }

  /** 标记某来源登录成功并刷新；只在确实检测到 Cookie 后才写登录标记 */
  async function markSourceLoggedIn(id) {
    if (id === 'yuketang') {
      if (!hasCookie(bridge, ykt.host() + '/')) return { ok: false, reason: 'no-cookie' };
      if (!storage.writeRaw('ykt_auth', '1')) return { ok: false, reason: 'storage' };
    } else if (id === 'zhihuishu') {
      if (!ZHS_HOSTS.some((u) => hasCookie(bridge, u))) return { ok: false, reason: 'no-cookie' };
      if (!storage.writeRaw('zhs_auth', '1')) return { ok: false, reason: 'storage' };
    } else if (id === 'chaoxing') {
      if (!hasCookie(bridge, CX_HOST)) return { ok: false, reason: 'no-cookie' };
    }
    try { hub.bind(id); } catch { /* 忽略 */ }
    let r = { ok: false };
    try { r = await hub.refresh(id); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    return r;
  }

  /** 来源登录结果（取消不清旧态；成功需 Cookie 核验） */
  async function handleSourceLogin(id, ok, acct, toast) {
    const key = id === 'cx' ? 'chaoxing' : id === 'xxt' ? 'chaoxing' : id === 'ykt' ? 'yuketang' : id === 'zhs' || id === 'zhidao' ? 'zhihuishu' : id;
    if (!SOURCE_IDS.includes(key)) return { ok: false, ignored: true };
    if (key === 'xiqueer') return { ok: false, ignored: true };
    if (!ok) {
      try { toast && toast(key === 'chaoxing' ? '已取消学习通登录' : '已取消登录'); } catch { /* 忽略 */ }
      return { ok: false, cancelled: true };
    }
    const r = await markSourceLoggedIn(key);
    if (!r.ok && r.reason === 'no-cookie') {
      try { toast && toast('没检测到登录态，请在页面里登录后再点右上角「完成」'); } catch { /* 忽略 */ }
      return { ok: false, reason: 'no-cookie' };
    }
    try {
      toast && toast(r.ok ? (key === 'chaoxing' ? '学习通已登录，正在刷新作业' : '已登录，正在刷新作业') : '登录成功，刷新稍后重试');
    } catch { /* 忽略 */ }
    return r;
  }

  return {
    hub,
    adapters: { chaoxing: cx, yuketang: ykt, zhihuishu: zhs, xiqueer: xq },
    verifyPlatformSession,
    markSourceLoggedIn,
    handleSourceLogin,
    loginUrls: { chaoxing: CX_LOGIN_URL, zhihuishu: ZHS_LOGIN_URL },
  };
}

/**
 * 把迁移后 SnapshotStore 里的旧来源快照（domain = 来源 id）喂给 hub，
 * 旧用户首屏即可看到旧作业/考试；已有 hub 快照则跳过。
 */
export function importLegacySnapshots({ hub, snaps, account, calState, bus }) {
  const owner = (account && account.get && account.get().user) || '';
  let termId = '';
  try { const c = calState(); termId = (c && c.termId) || ''; } catch { /* 忽略 */ }
  const imported = [];
  for (const id of SOURCE_IDS) {
    if (!hub || !hub.get(id)) continue;
    let rec = null;
    try { rec = snaps.getRecord(id); } catch { rec = null; }
    const data = rec && rec.lastGood && rec.lastGood.data;
    if (!data || !Array.isArray(data.works) && !Array.isArray(data.exams)) continue;
    let cached = null;
    try { cached = hub.get(id).cached(); } catch { cached = null; }
    if (cached) continue;
    try {
      const r = hub.importLegacyCache(id, JSON.stringify({ works: data.works || [], exams: data.exams || [], synced_at: data.synced_at || 0 }), { owner, term: termId });
      if (r && r.ok && !r.skipped) imported.push(id);
    } catch { /* 单个来源导入失败不影响其余 */ }
  }
  if (imported.length) { try { bus && bus.emit(TOPICS.HOMEWORK_CHANGED, { legacy: true, ids: imported }); } catch { /* 忽略 */ } }
  return imported;
}

/** 把 hub 快照归一化后写入 hwStore（NOVA 汇总与提醒共用 hwStore） */
export function syncHubToHwStore({ hub, hwStore, bus }) {
  if (!hub || !hwStore) return () => {};
  function syncOne(id) {
    const src = hub.get(id);
    if (!src) return false;
    let data = null;
    try { data = src.cached(); } catch { data = null; }
    if (!data) return false;
    const norm = (x, type) => normalizeHomeworkItem({
      ...x,
      type,
      title: x.title || x.name,
      courseName: x.courseName || x.course,
      startAt: x.startAt ?? x.start_ts ?? x.start,
      dueAt: x.dueAt ?? x.end_ts ?? x.end ?? x.due,
      doneReliable: x.doneReliable ?? x.statusReliable,
    }, id, type);
    const items = [...(data.works || []).map((x) => norm(x, 'work')), ...(data.exams || []).map((x) => norm(x, 'exam'))];
    const committedAt = data.synced_at ? Number(data.synced_at) * 1000 : undefined;
    try {
      return hwStore.commitSource(id, items, {
        ok: true,
        merge: true,
        partial: !!data.partial,
        authoritativeEmpty: !data.partial,
        committedAt,
      });
    } catch { return false; }
  }
  const off = bus.on(TOPICS.HOMEWORK_CHANGED, (payload) => {
    const id = payload && payload.id;
    if (id && SOURCE_IDS.includes(id)) syncOne(id);
    else for (const sid of SOURCE_IDS) syncOne(sid);
  });
  for (const sid of SOURCE_IDS) syncOne(sid);
  return off;
}
