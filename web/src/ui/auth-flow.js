import { TOPICS } from '../core/bus.js';
import { systemClock } from '../core/clock.js';
import {bindPersonalData,adoptPersonalData} from '../domain/personal-storage.js';
import {readCalendar} from '../domain/calendar.js';

/**
 * 门控/账号授权状态机（纯逻辑，无 DOM 依赖）。
 *
 * 根治问题对照：
 * - B8：离线首次登记进入 offline_local，recheck({force:true}) 无条件绕过 6h 节流发起真实 HTTP；
 *       无 ticket 时走 /v1/activate 补领票据；device_limit / too_old / revoked 等明确拒绝进入 denied，
 *       持久化 denyReason，绝不把拒绝伪装成 verified。
 * - A5：reRegister 使旧 epoch 失效、清票据与内存管理 token、清教务域会话 Cookie、清遗留口令/核对键，
 *       但不删除待办/专注/成绩等个人创作，只标记「归属旧身份待确认」。
 * - A3/C3：signOutSession() 只清会话与票据（保个人数据）；wipeAllLocalData 仅在显式 confirm:true 时调用。
 * - B13：adminLogin 用口令换短期 scoped token，token（及口令）只存内存字段，绝不写 storage / Host.setPref；
 *       监听 ACCOUNT_CHANGED / AUTH_CHANGED 触发角色变化回调，UI 据此刷新管理入口。
 */

export const AUTH_STORAGE_KEY = 'auth_v3_state';
export const CHECK_GAP_MS = 6 * 3600 * 1000; // 6 小时节流
export const OFFLINE_GRACE_MS = 7 * 86400 * 1000;

export const AUTH_STATUS = Object.freeze({
  ANONYMOUS: 'anonymous',
  PENDING: 'pending',
  OFFLINE_LOCAL: 'offline_local',
  VERIFIED: 'verified',
  DENIED: 'denied',
  EXPIRED: 'expired',
});

/** 服务端明确业务拒绝（区别于断网/超时/限流/5xx 等临时性失败） */
const HARD_DENY_REASONS = new Set([
  'device_limit', 'too_old', 'revoked', 'not_granted', 'banned',
  'bad_ticket', 'need_admin_key',
]);

/** 教务域默认 Cookie 清理范围（只清学校教务相关域，绝不清全站 Cookie） */
export const DEFAULT_SCHOOL_DOMAINS = Object.freeze([
  'xxmu.edu.cn', '.xxmu.edu.cn',
]);

/** 个人创作类存储键（退出/重登记绝不删除，只列出来用于归属提示与核对） */
export const PERSONAL_DATA_KEYS = Object.freeze([
  'todo', 'mytodo', 'focus', 'grades', 'kb_ops', 'remind_todo', 'term_start', 'c_remark',
]);

/** 旧版遗留的授权/核对/口令键（重登记或退出时清理，避免旧身份数据串入新号） */
const LEGACY_AUTH_KEYS = Object.freeze([
  'ticket', 'ticket_exp', 'last_check', 'role', 'admin_key',
  'license', 'license_id', 'verified', 'acct_kb', 'acct_cx', 'dev_quota',
]);

function safeJsonParse(str) {
  if (typeof str !== 'string') return str;
  try { return JSON.parse(str); } catch { return null; }
}

/**
 * 兼容三种存储形态：
 * 1. platform/storage.js 的 createStorage：read()->{status,value} / write() / remove() / readRaw()
 * 2. localStorage 风格：getItem / setItem / removeItem
 * 3. 简单 Map 风格：get / set / delete 或 remove
 */
export function makeStoreAdapter(storage) {
  const fallbackMap = new Map();
  function readVal(key, def = null) {
    try {
      if (storage) {
        if (typeof storage.read === 'function') {
          const r = storage.read(key, def);
          if (r && typeof r === 'object' && 'status' in r && 'value' in r) {
            return r.status === 'corrupt' ? def : r.value;
          }
          return r === undefined ? def : r;
        }
        if (typeof storage.getItem === 'function') {
          const raw = storage.getItem(key);
          if (raw == null || raw === '') return def;
          const p = safeJsonParse(raw);
          return p === null && typeof raw === 'string' ? raw : p;
        }
        if (typeof storage.get === 'function') {
          const v = storage.get(key);
          if (v === undefined || v === null) return def;
          return typeof v === 'string' ? safeJsonParse(v) ?? v : v;
        }
      }
    } catch { /* 读失败走默认值 */ }
    return fallbackMap.has(key) ? fallbackMap.get(key) : def;
  }

  function writeVal(key, value) {
    try {
      if (storage) {
        if (typeof storage.write === 'function') {
          const written=storage.write(key, value, { force: true });
          return written!==false && written?.ok!==false;
        }
        if (typeof storage.setItem === 'function') {
          storage.setItem(key, JSON.stringify(value));
          return true;
        }
        if (typeof storage.set === 'function') {
          storage.set(key, JSON.stringify(value));
          return true;
        }
      }
    } catch { return false; }
    fallbackMap.set(key, value);
    return true;
  }

  function removeVal(key) {
    try {
      if (storage) {
        if (typeof storage.remove === 'function') { storage.remove(key); return; }
        if (typeof storage.removeItem === 'function') { storage.removeItem(key); return; }
        if (typeof storage.delete === 'function') { storage.delete(key); return; }
      }
    } catch { /* ignore */ }
    fallbackMap.delete(key);
  }

  return { readVal, writeVal, removeVal };
}

/** 统一调用原生桥（支持 createHostBridge 包装器或裸 Host 对象） */
export function callBridgeMethod(bridge, name, ...args) {
  if (!bridge) return { called: false, ok: false };
  try {
    if (typeof bridge[name] === 'function') {
      return { called: true, ok: true, value: bridge[name](...args) };
    }
    if (bridge.raw && typeof bridge.raw[name] === 'function') {
      return { called: true, ok: true, value: bridge.raw[name](...args) };
    }
    if (typeof bridge.call === 'function' && (typeof bridge.has !== 'function' || bridge.has(name))) {
      const r = bridge.call(name, ...args);
      if (r && typeof r === 'object' && 'ok' in r && ('value' in r || r.missing || 'error' in r)) {
        return { called: !r.missing, ok: !!r.ok, value: r.value, raw: r };
      }
      return { called: true, ok: true, value: r };
    }
  } catch (e) {
    return { called: true, ok: false, error: String((e && e.message) || e) };
  }
  return { called: false, ok: false };
}

function toMs(exp) {
  const n = Number(exp) || 0;
  if (n <= 0) return 0;
  return n > 1e11 ? n : n * 1000;
}

function makeFp() {
  const rand = (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function')
    ? globalThis.crypto.getRandomValues(new Uint8Array(16))
    : Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
  return Array.from(rand, b => b.toString(16).padStart(2, '0')).join('');
}

function normalizeHttpResponse(raw) {
  if (raw == null) throw new Error('empty-http-response');
  let data = raw;
  let httpStatus = null;
  if (typeof raw === 'string') {
    // 兼容旧 XXMU.net 的 "<code>|<body>" 格式
    const m = /^(\d{3})\|([\s\S]*)$/.exec(raw);
    if (m) {
      httpStatus = Number(m[1]);
      data = safeJsonParse(m[2]);
    } else if (/^ERR:/.test(raw)) {
      throw new Error(raw);
    } else {
      data = safeJsonParse(raw);
    }
  } else if (typeof raw === 'object') {
    if (typeof raw.code === 'number' && typeof raw.body === 'string' && raw.code !== 200) {
      httpStatus = raw.code;
    } else if (typeof raw.status === 'number' && typeof raw.body === 'string') {
      httpStatus = raw.status;
    }
    if (typeof raw.body === 'string' && (httpStatus !== null || 'code' in raw || 'status' in raw)) {
      data = safeJsonParse(raw.body);
    } else if (raw.data && typeof raw.data === 'object' && raw.ok === undefined) {
      data = raw.data;
      if (typeof raw.status === 'number') httpStatus = raw.status;
    }
  }
  if (!data || typeof data !== 'object') throw new Error('invalid-json-response');
  if (httpStatus == null && typeof data.http === 'number') httpStatus = data.http;
  if (httpStatus != null) {
    data = { ...data, http: data.http != null ? data.http : httpStatus };
    if (httpStatus >= 400 && data.ok !== false) data = { ...data, ok: false };
  }
  return data;
}

function defaultDenyMsg(reason, res) {
  if (res && res.msg) return String(res.msg);
  switch (reason) {
    case 'device_limit': return '该学号绑定的设备数量已达上限，请联系管理员解绑旧设备后再试';
    case 'too_old': return '当前版本已停止使用，请升级到最新版本后再使用';
    case 'revoked': return '该学号已被管理员停用，请联系管理员核实或解除停用';
    case 'not_granted': return '该学号尚未开通使用资格，请联系管理员加入名单';
    case 'need_admin_key': return '管理员会话已失效或需要管理口令，请重新验证管理员身份';
    case 'banned': return '该账号已被限制使用，请联系管理员';
    default: return '服务端拒绝了本次请求（' + reason + '）';
  }
}

function classifyDenyKind(reason, tooOld) {
  if (tooOld || reason === 'too_old') return 'version';
  if (reason === 'device_limit') return 'device';
  return 'authorization';
}

function parseBridgeJson(value) {
  if (typeof value === 'string') return safeJsonParse(value) || { raw: value };
  return value && typeof value === 'object' ? value : null;
}

export function createAuthFlow(options = {}) {
  const {
    bridge = null,
    storage = null,
    bus = { on() {}, off() {}, emit() {} },
    account = null,
    net = null,
    httpJson = null,
    clock = systemClock,
    baseUrl = 'https://www.xxmuhelper.top',
    ver = '3.0.0',
    vcode = 0,
    schoolDomains = DEFAULT_SCHOOL_DOMAINS,
    timeoutMs = 15000,
    // 管理登录接口约定（与 server-release 对齐）：
    // 默认 POST {baseUrl}/v1/admin/login，JSON body { password, key: password }，
    // 同时携带 X-Admin-Key 头兼容未升级的旧 Worker 校验路径；
    // 新服务端返回 { ok:true, token, scope, exp } 后，日常管理请求使用 Authorization: Bearer <token>。
    adminLoginPath = '/v1/admin/login',
    adminPasswordField = 'password',
    adminCompatKeyHeader = 'X-Admin-Key',
    adminSendCompatHeader = true,
  } = options;

  const reqFn = typeof httpJson === 'function'
    ? httpJson
    : (typeof net === 'function' ? (req) => net(req) : (net && typeof net.httpJson === 'function' ? (req) => net.httpJson(req) : null));

  if (typeof reqFn !== 'function') {
    throw new TypeError('createAuthFlow 需要显式传入 httpJson({url, method, headers, body}) 函数');
  }

  const now = () => (typeof clock === 'function' ? clock() : clock.nowMs());
  const store = makeStoreAdapter(storage);
  const cleanBase = String(baseUrl || '').replace(/\/+$/, '');

  const saved = store.readVal(AUTH_STORAGE_KEY, null) || {};
  let state = {
    status: saved.status || AUTH_STATUS.ANONYMOUS,
    id: saved.id || '',
    fp: saved.fp || makeFp(),
    ticket: saved.ticket || '',
    exp: saved.exp || 0,
    lastCheck: saved.ver===String(ver) ? Number(saved.lastCheck) || 0 : 0,
    schoolOwner:saved.schoolOwner || '',
    pendingAt: Number(saved.pendingAt) || 0,
    denyReason: saved.denyReason || '',
    denyMsg: saved.denyMsg || '',
    denyKind: saved.denyKind || '',
    tooOld: saved.tooOld===true,
    devices: Array.isArray(saved.devices) ? saved.devices : null,
    lastError: saved.lastError || '',
    ver: String(ver),
    updatedAt: Number(saved.updatedAt) || 0,
  };
  if (saved.fp !== state.fp || saved.ver!==state.ver) store.writeVal(AUTH_STORAGE_KEY, { ...state });
  if (saved.id!==undefined) account?.setUser?.(state.id,state.status===AUTH_STATUS.VERIFIED && saved.schoolOwner!==state.id?'pending':state.status);

  // 纯内存敏感会话：绝不写入 storage 或 bridge.setPref
  let adminSession = null; // { token, scope, exp, at }
  let legacyAdminKey = ''; // 旧服务端兼容：仅在内存持有，重启即消失
  let epoch = 1; // 内部代次：registerLocal/reRegister/signOut 时递增，丢弃迟到回包
  let opSeq = 0;
  let currentOpId = null;
  const roleListeners = new Set();
  const disposers = [];
  let disposed = false;
  function setTerm(calendar) {
    if (calendar?.termId && account?.epoch && account.epoch.current().term!==calendar.termId) account.epoch.bump({term:calendar.termId});
  }
  if (storage?.readRaw) setTerm(readCalendar(storage).value);
  const offTerm=bus.on?.(TOPICS.SCHEDULE_CHANGED,e=>setTerm(e?.calendar));
  if (typeof offTerm==='function') disposers.push(offTerm);

  function persist(nextPatch = {}) {
    if (('id' in nextPatch && nextPatch.id!==state.id) || nextPatch.status===AUTH_STATUS.PENDING) state.schoolOwner='';
    state = { ...state, ...nextPatch, updatedAt: now() };
    store.writeVal(AUTH_STORAGE_KEY, { ...state });
    if ('id' in nextPatch && storage?.writeRaw) {
      if (state.id) storage.writeRaw('user',state.id);
      else storage.remove('user');
    }
    return state;
  }

  function isTicketExpired(st = state) {
    const expMs = toMs(st.exp);
    if (!expMs) return false; // 没写 exp 不据此误判
    return now() > expMs + OFFLINE_GRACE_MS;
  }

  function effectiveStatus() {
    if (state.status === AUTH_STATUS.VERIFIED && isTicketExpired(state)) {
      return AUTH_STATUS.EXPIRED;
    }
    return state.status;
  }

  function getState() {
    const status = effectiveStatus();
    return { ...state, status, epoch, isAdmin: isAdmin() };
  }

  function getStatus() { return effectiveStatus(); }

  function canUseOffline() {
    return [AUTH_STATUS.OFFLINE_LOCAL, AUTH_STATUS.VERIFIED, AUTH_STATUS.EXPIRED].includes(effectiveStatus());
  }

  /** 本地已有课表是否仍可只读查看（denied 只保只读缓存，不谎称已验证可用） */
  function canViewLocalSchedule() {
    return getStatus() !== AUTH_STATUS.ANONYMOUS || false;
  }

  function capabilities() {
    const st = getStatus();
    return {
      status: st,
      verified: st === AUTH_STATUS.VERIFIED,
      offlineLocal: st === AUTH_STATUS.OFFLINE_LOCAL,
      denied: st === AUTH_STATUS.DENIED,
      localReadOnly: st === AUTH_STATUS.DENIED || st === AUTH_STATUS.OFFLINE_LOCAL || st === AUTH_STATUS.VERIFIED || st === AUTH_STATUS.EXPIRED,
      canSyncSchedule: st === AUTH_STATUS.VERIFIED || st === AUTH_STATUS.OFFLINE_LOCAL,
      onlineVerified: st === AUTH_STATUS.VERIFIED,
      pureNotice: st === AUTH_STATUS.OFFLINE_LOCAL ? '未联网核验，联网后会自动补登记' : (st === AUTH_STATUS.DENIED ? denyHint(state.denyReason) : ''),
    };
  }

  function denyHint(reason) {
    if (reason === 'device_limit') return '本机已有课表仍可只读查看；设备名额已满，请联系管理员解绑设备后再复核';
    if (reason === 'too_old') return '当前版本已停止使用，请升级到最新版本后再联网复核';
    return '本机已有课表仍可只读查看；请联系管理员核实账号状态，处理后再点联网复核';
  }

  function emitAuth(extra = {}) {
    if (bus && typeof bus.emit === 'function') {
      bus.emit(TOPICS.AUTH_CHANGED, { ...getState(), ...extra });
    }
  }

  function syncAccountStatus(status, id) {
    if (!account) return;
    // 票据签发只代表门控授权通过，不等于教务身份已核验；
    // account 模型的 'verified' 只由 loginWithSchoolResult(confirmed) 授予。
    let acctStatus = status === AUTH_STATUS.DENIED ? 'rejected' : status;
    if (status === AUTH_STATUS.VERIFIED) {
      try { acctStatus = (account.get && account.get().status === 'verified') ? 'verified' : 'pending'; } catch { acctStatus = 'pending'; }
    }
    try {
      if (typeof account.markStatus === 'function' && account.get && account.get().user === id) {
        account.markStatus(acctStatus);
      } else if (typeof account.setUser === 'function') {
        const curUser = typeof account.get === 'function' ? account.get().user : undefined;
        if (curUser !== id) account.setUser(id, acctStatus);
        else if (typeof account.markStatus === 'function') account.markStatus(acctStatus);
      }
    } catch { /* account 模型异常不阻断门控状态机 */ }
  }

  async function postJson(path, bodyObj, extraHeaders = {}) {
    if (disposed) throw new Error('auth-flow-disposed');
    const headers = { 'Content-Type': 'application/json', ...extraHeaders };
    const body = JSON.stringify(bodyObj);
    const url = cleanBase + path;
    let timer = null;
    const reqPromise = Promise.resolve().then(() => reqFn({ url, method: 'POST', headers, body }));
    try {
      const raw = timeoutMs > 0
        ? await Promise.race([
          reqPromise,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('http-timeout')), timeoutMs);
            if (timer && typeof timer.unref === 'function') timer.unref();
          }),
        ])
        : await reqPromise;
      return normalizeHttpResponse(raw);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function enterOfflineLocal(reasonMsg, myEpoch) {
    if (myEpoch !== epoch) return { ok: false, stale: true, status: getStatus() };
    persist({
      status: AUTH_STATUS.OFFLINE_LOCAL,
      denyReason: '',
      denyMsg: '',
      denyKind: '',
      tooOld: false,
      lastError: String(reasonMsg || '网络不通'),
    });
    scheduleRetry('network-error');
    const msg = '未联网核验，当前可使用本机已有功能；联网后会自动补登记';
    emitAuth({ reason: 'offline' });
    return { ok: false, offline: true, status: AUTH_STATUS.OFFLINE_LOCAL, localUsable: true, reason: 'offline', msg, detail: String(reasonMsg || '') };
  }

  function enterDenied(res, myEpoch, fallbackReason) {
    if (myEpoch !== epoch) return { ok: false, stale: true, status: getStatus() };
    const serverReason = String((res && res.reason) || fallbackReason || 'unknown');
    const tooOld = serverReason === 'too_old' || res?.too_old===true || res?.tooOld===true;
    const denyReason = tooOld ? 'too_old' : serverReason;
    const denyKind = classifyDenyKind(denyReason, tooOld);
    const denyMsg = defaultDenyMsg(denyReason, res);
    persist({
      status: AUTH_STATUS.DENIED,
      ticket: '',
      exp: 0,
      denyReason,
      denyMsg,
      denyKind,
      tooOld,
      devices: res && Array.isArray(res.devices || res.devs) ? (res.devices || res.devs) : null,
      lastError: '',
    });
    clearRetryPlan();
    syncAccountStatus(AUTH_STATUS.DENIED, state.id);
    const hint = denyHint(denyReason);
    emitAuth({ reason: denyReason, denyKind });
    notifyRoleChange('denied');
    return {
      ok: false,
      denied: true,
      status: AUTH_STATUS.DENIED,
      reason: denyReason,
      denyReason,
      serverReason,
      denyKind,
      tooOld,
      msg: denyMsg + '（' + hint + '）',
      devices: state.devices,
      localReadOnly: true,
    };
  }

  function applyTicketSuccess(res, myEpoch) {
    if (myEpoch !== epoch) return { ok: false, stale: true, status: getStatus() };
    // 一次性原子写入完整票据与状态
    persist({
      status: AUTH_STATUS.VERIFIED,
      ticket: String(res.ticket || ''),
      exp: Number(res.exp) || 0,
      lastCheck: now(),
      pendingAt: state.pendingAt || now(),
      denyReason: '',
      denyMsg: '',
      denyKind: '',
      tooOld: false,
      devices: null,
      lastError: '',
    });
    store.removeVal('deny_reason');
    clearRetryPlan();
    syncAccountStatus(AUTH_STATUS.VERIFIED, state.id);
    emitAuth({ reason: 'verified' });
    notifyRoleChange('verified');
    return {
      ok: true,
      status: AUTH_STATUS.VERIFIED,
      verified: true,
      id: state.id,
      ticket: state.ticket,
      exp: state.exp,
      role: res.role === 'admin' ? 'admin' : 'user',
    };
  }

  function isExplicitDeny(res) {
    if (!res || res.ok === true) return false;
    const r = String(res.reason || '');
    if (res.too_old===true || res.tooOld===true) return true;
    if (HARD_DENY_REASONS.has(r)) return true;
    // HTTP 401/403 带明确业务拒绝也视为拒绝；429 限流与 5xx 不视为封禁
    if ((res.http === 401 || res.http === 403) && r && r !== 'rate_limit') return true;
    return false;
  }

  function scheduleRetry(reason) {
    const prev = retryPlan || { attempts: 0 };
    const attempts = (prev.attempts || 0) + 1;
    const delayMs = Math.min(30 * 60 * 1000, 2 * 60 * 1000 * Math.pow(2, Math.min(attempts - 1, 4)));
    retryPlan = {
      active: true,
      reason,
      attempts,
      delayMs,
      nextAt: now() + delayMs,
      pendingSince: state.pendingAt || now(),
    };
  }

  let retryPlan = null;
  function clearRetryPlan() { retryPlan = null; }
  function getRetryPlan() { return retryPlan ? { ...retryPlan } : null; }

  /** 到期补登记重试（供 APP_RESUME / NETWORK_ONLINE 或定时器调用） */
  async function runDueRetry() {
    if (!retryPlan || !retryPlan.active) return { ok: false, skipped: true, reason: 'no-retry-plan' };
    if (now() < retryPlan.nextAt) return { ok: false, skipped: true, reason: 'not-due' };
    return recheck({ force: true });
  }

  /**
   * 首次/重新本地登记：格式校验 → pending(+pendingAt) → 立即联网激活。
   * 网络失败进入 offline_local（不谎报 verified，提示未联网核验并设置重试计划）。
   */
  async function registerLocal(id, opts = {}) {
    const sid = String(id || '').trim();
    if (!/^\d{6,20}$/.test(sid)) {
      return { ok: false, reason: 'bad_id', msg: '学号格式不对（应为 6-20 位数字）', status: getStatus() };
    }
    const myEpoch = ++epoch;
    const prevId = state.id;
    if (prevId && prevId !== sid) clearAdmin('account-changed');
    const fp = String(opts.fp || state.fp || makeFp());
    currentOpId = 'act-' + now().toString(36) + '-' + (++opSeq).toString(36);

    persist({
      status: AUTH_STATUS.PENDING,
      id: sid,
      fp,
      ticket: prevId === sid ? state.ticket : '',
      exp: prevId === sid ? state.exp : 0,
      pendingAt: now(),
      denyReason: '',
      denyMsg: '',
      denyKind: '',
      tooOld: false,
      lastError: '',
    });
    if (!account || typeof account.get !== 'function' || account.get().user !== sid) {
      syncAccountStatus(AUTH_STATUS.PENDING, sid);
    } else {
      syncAccountStatus(AUTH_STATUS.PENDING, sid);
    }
    emitAuth({ reason: 'register-pending' });

    const body = {
      id: sid, fp, ver: state.ver || String(ver),
      code: '', opId: currentOpId,
    };
    if (vcode) body.vcode = vcode;
    if (opts.akey) body.akey = opts.akey; // 不持久化，仅当次请求使用

    try {
      const res = await postJson('/v1/activate', body);
      if (myEpoch !== epoch) return { ok: false, stale: true, status: getStatus() };
      if (res && res.ok && res.ticket) return applyTicketSuccess(res, myEpoch);
      if (isExplicitDeny(res)) return enterDenied(res, myEpoch);
      return enterOfflineLocal((res && (res.msg || res.reason)) || 'server-rejected-temporarily', myEpoch);
    } catch (e) {
      return enterOfflineLocal(String((e && e.message) || e), myEpoch);
    }
  }

  /**
   * 联网复核：force=true 强制绕过 6 小时节流；无 ticket 或 offline_local/pending 也真实发请求。
   * 代次核对：发起后若发生 reRegister / 新 registerLocal，迟到回包直接丢弃。
   */
  async function recheck(opts = {}) {
    const force = !!(opts && opts.force);
    const id = state.id || (account && typeof account.get === 'function' ? account.get().user : '') || '';
    if (!/^\d{6,20}$/.test(String(id))) {
      return { ok: false, reason: 'not_activated', status: getStatus(), msg: '尚未登记有效学号，无法联网复核' };
    }
    if (!force && state.lastCheck > 0 && (now() - state.lastCheck) < CHECK_GAP_MS) {
      return { ok: true, throttled: true, cached: true, reason: 'throttled', status: getStatus(), msg: '距上次联网复核不足 6 小时' };
    }

    const myEpoch = epoch;
    const fp = state.fp || makeFp();
    const verBody = { ver: state.ver || String(ver) };
    if (vcode) verBody.vcode = vcode;

    const doActivateFallback = async () => postJson('/v1/activate', { id: String(id), fp, code: '', ...verBody });

    try {
      let res;
      if (state.ticket) {
        res = await postJson('/v1/check', { id: String(id), ticket: state.ticket, fp, ...verBody });
        if (myEpoch !== epoch) return { ok: false, stale: true, status: getStatus() };
        // 票据过期/被解绑导致 bad_ticket：学号未被封时补领一次新票（仅一次，有界）
        if (res && res.ok === false && res.reason === 'bad_ticket' && res.too_old!==true && res.tooOld!==true) {
          res = await doActivateFallback();
        }
      } else {
        // 本地无票据（典型：离线首次登记后补核验）：走 /v1/activate 才能触发 device_limit 等真实校验
        res = await doActivateFallback();
      }

      if (myEpoch !== epoch) return { ok: false, stale: true, status: getStatus() };

      if (res && res.ok && (res.ticket || (state.ticket && res.exp))) {
        const merged = { ...res, ticket: res.ticket || state.ticket, exp: res.exp || state.exp };
        return applyTicketSuccess(merged, myEpoch);
      }
      if (isExplicitDeny(res)) {
        // 明确拒绝也记录本次确实联过网，但绝不进入 verified
        persist({ lastCheck: now() });
        return enterDenied(res, myEpoch);
      }
      // 限流 429 / 5xx / 服务端软失败：按网络层临时失败处理
      return enterOfflineLocal((res && (res.msg || res.reason)) || 'recheck-soft-fail', myEpoch);
    } catch (e) {
      if (myEpoch !== epoch) return { ok: false, stale: true, status: getStatus() };
      // 已经 verified 且票据未过宽限期：网络抖动不推翻已验证状态，但也不谎报本次复核成功
      if (state.status === AUTH_STATUS.VERIFIED && !isTicketExpired(state)) {
        scheduleRetry('recheck-network-error');
        const msg = '当前网络不通，沿用本机已保存的验证状态，联网后会再次复核';
        return { ok: true, offline: true, status: getStatus(), reason: 'offline', msg };
      }
      return enterOfflineLocal(String((e && e.message) || e), myEpoch);
    }
  }

  function clearSessionArtifacts() {
    clearRetryPlan();
    clearAdmin('session-clear');
    // 清会话票据键与遗留核对/口令键（不动个人创作键）
    for (const k of LEGACY_AUTH_KEYS) {
      store.removeVal(k);
      if (bridge && typeof bridge.removePref === 'function') {
        try { bridge.removePref('xxmu_' + k); } catch { /* ignore */ }
      } else if (bridge && typeof bridge.call === 'function') {
        callBridgeMethod(bridge, 'removePref', 'xxmu_' + k);
      }
    }
  }

  function markPersonalOwnershipPending(previousId, nextId) {
    const marker = {
      pendingConfirm: true,
      previousId: String(previousId || ''),
      nextId: String(nextId || ''),
      markedAt: now(),
      reason: 'reRegister',
      note: '本机个人创作（待办、专注、成绩、改课指令等）未删除，归属旧身份，需用户确认后再决定归属新号或隔离查看。',
    };
    store.writeVal('personal_owner_review', marker);
    return marker;
  }

  function getPersonalDataReview() {
    return store.readVal('personal_owner_review', null);
  }

  /** 用户确认旧个人创作归属：adopt=true 归新身份继续使用；false 保留标记由用户自行备份清理 */
  function resolvePersonalDataReview({ adopt = false } = {}) {
    const cur = getPersonalDataReview();
    if (!cur) return { ok: true, review: null };
    if (adopt && (cur.nextId!==state.id || !adoptPersonalData(storage,cur))) return {ok:false,msg:'个人数据归属不符或存在冲突，已保留原记录'};
    const next = { ...cur, pendingConfirm: false, resolvedAt: now(), adoptedByNewAccount: !!adopt };
    if (!store.writeVal('personal_owner_review', next)) return {ok:false,msg:'归属确认未能保存'};
    return { ok: true, review: next };
  }

  /**
   * 重新填学号/换人重登记（治 A5 身份混用）：
   * 先断旧会话（signOutSession / 清票据键 + 清教务域 Cookie + 清内存管理 token + epoch 失效），
   * 个人创作标记「归属旧身份待确认」而不删除；再切换 account 为新号 pending。
   */
  function sessionFailure(r) {
    const detail=parseBridgeJson(r.value);
    if (r.called && (!r.ok || r.value===false || (detail && detail.ok!==true))) {
      return {ok:false,partial:true,clearedSession:false,detail:detail || r.raw || r.error || r.value,msg:'原生会话未完整清理，请重试'};
    }
  }
  function reRegister({ newId } = {}) {
    const nextId = String(newId == null ? '' : newId).trim();
    if (nextId && !/^\d{6,20}$/.test(nextId)) {
      return { ok: false, reason: 'bad_id', msg: '新学号格式不对（应为 6-20 位数字）' };
    }
    const oldId = state.id || (account && typeof account.get === 'function' ? account.get().user : '') || '';
    ++epoch; // 旧在途请求全部失效
    currentOpId = null;

    // 1) 原生桥退出会话（只清票据/会话，保个人创作）；桥不支持时手动清票据键
    const so = callBridgeMethod(bridge, 'signOutSession');
    const failed=sessionFailure(so);
    if (failed) return failed;
    if (!bindPersonalData(storage,oldId)) return {ok:false,partial:true,msg:'个人数据归属未能保存'};

    // 2) 清教务域会话 Cookie（按域精确清，绝不清全站 Cookie）
    const clearedDomains = [];
    for (const d of schoolDomains) {
      const r = callBridgeMethod(bridge, 'clearCookieForDomain', d);
      if (sessionFailure(r)) return sessionFailure(r);
      if (r.called) clearedDomains.push(d);
    }

    // 3) 清内存管理 token、票据与遗留核对键
    clearSessionArtifacts();

    // 4) 个人创作不删，标记归属旧身份待确认
    const review = markPersonalOwnershipPending(oldId, nextId);

    // 5) 切到新身份 pending 状态
    persist({
      status: nextId ? AUTH_STATUS.PENDING : AUTH_STATUS.ANONYMOUS,
      id: nextId,
      ticket: '',
      exp: 0,
      lastCheck: 0,
      pendingAt: nextId ? now() : 0,
      denyReason: '',
      denyMsg: '',
      denyKind: '',
      tooOld: false,
      devices: null,
      lastError: '',
    });
    if (account && typeof account.setUser === 'function') {
      try { account.setUser(nextId, 'pending'); } catch { /* ignore */ }
    }
    if (bus && typeof bus.emit === 'function') {
      bus.emit(TOPICS.ACCOUNT_CHANGED, {
        user: nextId, id: nextId, previousId: oldId, status: state.status,
        reason: 'reRegister', personalReview: review,
      });
    }
    emitAuth({ reason: 'reRegister', previousId: oldId });
    notifyRoleChange('reRegister');

    return {
      ok: true,
      status: state.status,
      id: nextId,
      previousId: oldId,
      epoch,
      clearedSession: true,
      signOutBridgeUsed: so.called,
      clearedDomains,
      personalReview: review,
      uiHints: {
        clearSensitiveDom: true,
        reloadCachedSchedule: true,
        suppressAutoSyncUntilVerified: true,
      },
      msg: '已清理旧账号的登录会话与票据，本机个人创作已保留并标记为旧身份数据待确认，请重新登录教务后再同步。',
    };
  }

  /**
   * 普通退出登录（只清票据/会话与内存管理 token，保个人创作与偏好）——治 A3/C3。
   * 与 reRegister 区别：不切换到新号、不弹回重填新号以外，账号置 anonymous。
   */
  function signOut({ clearSchoolCookie = false } = {}) {
    ++epoch;
    const oldId = state.id || account?.get?.().user || '';
    const failed=sessionFailure(callBridgeMethod(bridge, 'signOutSession'));
    if (failed) return failed;
    if (!bindPersonalData(storage,oldId)) return {ok:false,partial:true,msg:'个人数据归属未能保存'};
    if (clearSchoolCookie) {
      for (const d of schoolDomains) {
        const error=sessionFailure(callBridgeMethod(bridge, 'clearCookieForDomain', d));
        if (error) return error;
      }
    }
    clearSessionArtifacts();
    persist({
      status: AUTH_STATUS.ANONYMOUS, id: '', ticket: '', exp: 0, lastCheck: 0,
      pendingAt: 0, denyReason: '', denyMsg: '', denyKind: '', tooOld: false, devices: null,
    });
    if (account && typeof account.setUser === 'function') {
      try { account.setUser('', 'anonymous'); } catch { /* ignore */ }
    }
    if (bus && typeof bus.emit === 'function') {
      bus.emit(TOPICS.ACCOUNT_CHANGED, { user: '', id: '', previousId: oldId, status: 'anonymous', reason: 'signOut' });
    }
    emitAuth({ reason: 'signOut' });
    notifyRoleChange('signOut');
    return { ok: true, status: 'anonymous', personalDataKept: true };
  }

  /** 显式全量清空：必须用户二次确认 {confirm:true} 才调用原生 wipeAllLocalData */
  let wipe=null;
  function handleWipeResult(raw) {
    const result=parseBridgeJson(raw);
    if (!wipe || !result || result.pending || result.requestId!==wipe.requestId || typeof result.ok!=='boolean') return false;
    wipe.finish({ok:result.ok===true,result,called:true});
    return true;
  }
  const offWipe=bus.on?.('native:wipe-result',handleWipeResult);
  if (typeof offWipe==='function') disposers.push(offWipe);
  function wipeAllData({ confirm = false, includeExternal = false } = {}) {
    if (confirm !== true) {
      return { ok: false, reason: 'need-confirm', msg: '全量清除本机数据需要明确二次确认（confirm:true）' };
    }
    if (wipe) return wipe.promise;
    const r = callBridgeMethod(bridge, 'wipeAllLocalData', JSON.stringify({ confirm: true, includeExternal: !!includeExternal }));
    clearAdmin('wipe-all');
    clearRetryPlan();
    ++epoch;
    const result=parseBridgeJson(r.value);
    if (!r.ok || !result?.pending || result.requestId==null) return {ok:r.ok && result?.ok===true && !result.pending,called:r.called,result};
    const {requestId}=result;
    let resolve;
    const promise=new Promise(done=>{resolve=done;});
    function finish(value) {
      if (wipe?.promise!==promise) return;
      clearTimeout(timer);
      wipe=null;
      resolve(value);
    }
    const timer=setTimeout(()=>finish({ok:false,timeout:true,requestId}),options.wipeTimeoutMs ?? 25000);
    wipe={requestId,promise,finish};
    bus.emit?.('native:wipe-start',{requestId});
    return promise;
  }

  /**
   * 教务登录结果处理：
   * - confirmed（或旧布尔 true 且 verifiedAccount 匹配当前绑定号）→ markStatus('verified') 并触发同步；
   * - cancelled → 不动现有状态、不改号、不上报（不发 HTTP）；
   * - unverified → 标 pending，但不改绑定学号、不补报，提示用户手动同步或确认。
   */
  function loginWithSchoolResult(result, extra = {}) {
    if (typeof extra==='string') extra={verifiedAccount:extra};
    extra=extra || {};
    const status=typeof result==='string'?result:result?.status;
    if (result===false || (result?.ok===false && !status && !result.unverified)) result='cancelled';
    if (result === 'cancelled' || (result && typeof result === 'object' && (result.status === 'cancelled' || result.cancelled === true))) {
      return { ok: false, cancelled: true, changed: false, reported: false, status: getStatus(), id: state.id, msg: '已取消教务登录，保持原有账号与状态不变' };
    }
    if (result === 'unverified' || (result && typeof result === 'object' && (result.status === 'unverified' || result.unverified === true))) {
      const platform=extra.platform || result.platform;
      const verify=extra.verifyPlatformSession || result.verifyPlatformSession || options.verifyPlatformSession;
      if (platform && typeof verify==='function') return verifySession(platform,verify);
      if (platform) return {ok:false,unverified:true,retry:true,platform,msg:'平台会话待核验，请重试'};
      persist({ status: AUTH_STATUS.PENDING, pendingAt: now() });
      if (account && typeof account.markStatus === 'function') {
        try { account.markStatus('pending'); } catch { /* ignore */ }
      }
      emitAuth({ reason: 'school-unverified' });
      return {
        ok: false,
        unverified: true,
        retry: true,
        status: AUTH_STATUS.PENDING,
        id: state.id,
        changedAccount: false,
        reported: false,
        needManualSync: true,
        needConfirm: true,
        msg: '本次教务登录结果尚未核验通过：已标记为待验证，未修改绑定学号也不会自动上报。请确认登录账号或稍后手动同步。',
      };
    }

    const verifiedAccount = String(
      (result && typeof result === 'object' && (result.verifiedAccount || result.account))
      || extra.verifiedAccount || extra.account
      || '',
    ).trim();
    const success=result===true || result?.ok===true;
    const explicit=['ACCOUNT_CONFIRMED','confirmed'].includes(status) || result?.confirmed===true;
    if (status==='SESSION_OK' || (success && !explicit && !verifiedAccount) || ((success || explicit) && !state.id)) {
      persist({status:AUTH_STATUS.PENDING,pendingAt:now()});
      account?.markStatus?.('pending');
      return {ok:false,status:'session_ok_pending_owner',needConfirm:true,reported:false,triggerSync:false,msg:'教务会话已建立，请核对本人学号'};
    }
    const isConfirmed = result?.ok!==false && (explicit || success && !!verifiedAccount);

    if (!isConfirmed) {
      return { ok: false, status: getStatus(), id: state.id, msg: '未收到明确的教务登录成功确认，保持当前状态' };
    }

    if (verifiedAccount && state.id && verifiedAccount !== state.id) {
      return {
        ok: false,
        mismatch: true,
        reason: 'account_mismatch',
        status: getStatus(),
        msg: '教务登录账号与当前登记学号不一致，已阻止同步，避免把他人课表混入当前身份',
      };
    }

    persist({ status: AUTH_STATUS.VERIFIED, schoolOwner:state.id, denyReason: '', denyMsg: '', denyKind: '', lastError: '' });
    if (account && typeof account.markStatus === 'function') {
      try { account.markStatus('verified'); } catch { /* ignore */ }
    } else if (account && typeof account.setUser === 'function' && state.id) {
      try { account.setUser(state.id, 'verified'); } catch { /* ignore */ }
    }
    emitAuth({ reason: 'school-confirmed', triggerSync: true, verifiedAccount: verifiedAccount || state.id });
    // 触发同步（事件总线 + 回调两种通道供 app 层订阅）
    if (bus && typeof bus.emit === 'function') {
      bus.emit('sync:request', { reason: 'school-login-confirmed', id: state.id, verifiedAccount: verifiedAccount || state.id });
    }
    if (typeof options.onRequestSync === 'function') {
      try { options.onRequestSync({ reason: 'school-login-confirmed', id: state.id }); } catch { /* ignore */ }
    }
    return { ok: true, status: AUTH_STATUS.VERIFIED, verified: true, id: state.id, triggerSync: true, reported: false };
  }

  async function verifySession(platform,verify) {
    let timer;
    const started=epoch;
    const failure=(reason,msg)=>({ok:false,platform,unverified:true,retry:true,reason,msg});
    try {
      const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve({timeout:true}),options.verifyTimeoutMs ?? timeoutMs);});
      const response=await Promise.race([verify(platform),timeout]);
      if (epoch!==started || disposed) return failure('stale','账号已变更');
      if (response?.timeout || response?.kind==='timeout') return failure('timeout','平台核验超时，请重试');
      const valid=/^(zhihuishu|zhs|知到)$/i.test(platform) ? Number(response?.code)===200 && Array.isArray(response.result?.courseOpenDtos ?? response.courseOpenDtos) : response?.ok===true;
      return valid?{ok:true,verified:true,platform}:failure('business','平台未确认登录，请重新登录');
    } catch (e) {
      return /timeout|超时/i.test(String(e))?failure('timeout','平台核验超时，请重试'):failure('network','平台核验失败，请重试');
    } finally { clearTimeout(timer); }
  }

  function isAdmin() {
    if (!adminSession || !adminSession.token) return false;
    if (adminSession.exp && toMs(adminSession.exp) <= now()) {
      adminSession = null;
      return false;
    }
    return true;
  }

  function adminSnapshot() {
    return {
      isAdmin: isAdmin(),
      role: isAdmin() ? 'admin' : 'user',
      scope: isAdmin() ? adminSession.scope : '',
      exp: adminSession ? adminSession.exp : 0,
      hasLegacyKey: !isAdmin() && !!legacyAdminKey,
    };
  }

  function notifyRoleChange(reason = '') {
    const snap = { ...adminSnapshot(), reason };
    for (const fn of Array.from(roleListeners)) {
      try { fn(snap); } catch { /* UI 回调异常隔离 */ }
    }
  }

  function clearAdmin(reason = 'clear') {
    adminSession = null;
    legacyAdminKey = '';
    notifyRoleChange(reason);
  }

  /**
   * 管理员登录：口令换短期 scoped Bearer token。
   * 安全约束：
   * - 口令只出现在本次 HTTP 请求 body / 兼容 header 中，绝不写 storage 或 Host.setPref；
   * - 返回的 token/scope/exp 只保存在模块闭包内存字段，重启后需重新验证；
   * - 绝不回填口令到 DOM（本模块无 DOM）。
   */
  async function adminLogin({ password, useLegacyFallback = true } = {}) {
    const pwd = String(password || '');
    if (!pwd) return { ok: false, reason: 'empty_password', msg: '请输入管理口令' };

    const headers = {};
    if (adminSendCompatHeader) headers[adminCompatKeyHeader] = pwd;
    const body = { [adminPasswordField]: pwd, key: pwd };

    try {
      const res = await postJson(adminLoginPath, body, headers);
      if (res && res.ok && res.token) {
        adminSession = {
          token: String(res.token),
          scope: String(res.scope || 'admin'),
          exp: Number(res.exp) || 0,
          at: now(),
        };
        legacyAdminKey = '';
        notifyRoleChange('admin-login');
        return { ok: true, token: adminSession.token, scope: adminSession.scope, exp: adminSession.exp, mode: 'bearer' };
      }
      if (res && res.ok && !res.token) {
        // 兼容尚未签发 token 的旧服务端：仅在内存持有本次口令供会话内请求使用
        adminSession = null;
        legacyAdminKey = pwd;
        notifyRoleChange('admin-login-legacy');
        return { ok: true, scope: 'admin', mode: 'legacy-header', note: '服务端未签发短期 token，口令仅保留在当前内存会话中' };
      }
      // 旧服务端没有 /v1/admin/login（404）：回退用 X-Admin-Key 头请求 /v1/admin/list 验证一次
      if (useLegacyFallback && (res && (res.http === 404 || res.reason === 'not_found'))) {
        const lr = await postJson('/v1/admin/list', { key: pwd }, { [adminCompatKeyHeader]: pwd });
        if (lr && lr.ok !== false && lr.http !== 401 && lr.http !== 403) {
          legacyAdminKey = pwd;
          adminSession = null;
          notifyRoleChange('admin-login-legacy');
          return { ok: true, scope: 'admin', mode: 'legacy-header' };
        }
      }
      clearAdmin('admin-login-failed');
      return { ok: false, reason: (res && res.reason) || 'admin_login_failed', msg: (res && (res.msg || res.message)) || '管理员口令验证失败' };
    } catch (e) {
      return { ok: false, reason: 'offline', msg: '无法连接服务器验证管理口令：' + String((e && e.message) || e) };
    }
  }

  /** 日常管理操作携带的鉴权请求头（供适配层注入 httpJson headers） */
  function getAdminAuthHeader() {
    if (isAdmin()) return { Authorization: 'Bearer ' + adminSession.token };
    if (legacyAdminKey) return { [adminCompatKeyHeader]: legacyAdminKey };
    return {};
  }

  /** 供管理接口调用方复用：带内存鉴权头发起请求，仍不持久化任何凭证 */
  async function adminFetch({ path, method = 'POST', body } = {}) {
    const auth = getAdminAuthHeader();
    if (!auth || Object.keys(auth).length === 0) {
      return { ok: false, reason: 'admin_not_authenticated', msg: '管理员未验证或会话已过期，请重新输入管理口令' };
    }
    const url = cleanBase + path;
    const raw = await reqFn({
      url,
      method,
      headers: { 'Content-Type': 'application/json', ...auth },
      body: body == null ? '{}' : (typeof body === 'string' ? body : JSON.stringify(body)),
    });
    const res = normalizeHttpResponse(raw);
    if (res && (res.http === 401 || res.http === 403) && adminSession) {
      clearAdmin('admin-token-rejected');
    }
    return res;
  }

  function onRoleChange(fn) {
    if (typeof fn !== 'function') return () => {};
    roleListeners.add(fn);
    return () => roleListeners.delete(fn);
  }

  // 账号/认证变化 → 防管理角色残留（B13）与掉线补登记
  const unsubAccount = bus && typeof bus.on === 'function'
    ? bus.on(TOPICS.ACCOUNT_CHANGED, (p) => {
      const nextUser = p && (p.user ?? p.id);
      if (typeof nextUser === 'string' && state.id && nextUser !== state.id && adminSession) {
        clearAdmin('account-switched');
      }
      notifyRoleChange('account-event');
    })
    : null;
  const unsubAuth = bus && typeof bus.on === 'function'
    ? bus.on(TOPICS.AUTH_CHANGED, () => {
      if (adminSession && state.status === AUTH_STATUS.DENIED) clearAdmin('auth-denied');
    })
    : null;
  const unsubOnline = bus && typeof bus.on === 'function'
    ? bus.on(TOPICS.NETWORK_ONLINE, () => {
      if (retryPlan && retryPlan.active && !disposed) {
        runDueRetry().catch(() => {});
      }
    })
    : null;
  for (const u of [unsubAccount, unsubAuth, unsubOnline]) {
    if (typeof u === 'function') disposers.push(u);
  }

  function dispose() {
    wipe?.finish({ok:false,cancelled:true,requestId:wipe.requestId});
    disposed = true;
    for (const fn of disposers) { try { fn(); } catch { /* ignore */ } }
    disposers.length = 0;
    roleListeners.clear();
    clearRetryPlan();
    clearAdmin('dispose');
  }

  return {
    // 状态查询
    getState,
    getStatus,
    getEpoch: () => epoch,
    capabilities,
    canUseOffline,
    canViewLocalSchedule,
    // 门控与复核
    registerLocal,
    recheck,
    reRegister,
    signOut,
    wipeAllData,
    handleWipeResult,
    loginWithSchoolResult,
    // 重试计划（供定时器 / 网络恢复驱动）
    getRetryPlan,
    runDueRetry,
    // 个人创作归属确认
    getPersonalDataReview,
    resolvePersonalDataReview,
    // 管理员短期会话（仅内存）
    adminLogin,
    clearAdmin: () => clearAdmin('manual'),
    isAdmin,
    getAdminSession: () => (isAdmin() ? { scope: adminSession.scope, exp: adminSession.exp } : null),
    getAdminAuthHeader,
    adminFetch,
    onRoleChange,
    dispose,
  };
}
