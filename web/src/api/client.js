/**
 * 河医大助手 v3 —— Worker 后端 API 客户端（纯 JS，无 DOM / 存储依赖）
 *
 * 关键约束：
 * - HTTP 只通过注入的 fetchImpl(url, opts)（默认全局 fetch），可用内存 mock 测试。
 * - 写请求（POST）默认只发 1 次，绝不因超时/网络失败盲目换入口重发；
 *   只有调用方显式传 idempotentRetry:true 且具备 reqId（body.reqId / opts.reqId）时才允许换备用入口重试 1 次。
 * - 管理 token/scope/exp 只存于本工厂闭包内存；adminKey 仅发给 /v1/admin/login，
 *   不写 localStorage / Host prefs，日常管理请求只带 Authorization: Bearer <token>。
 */

import { ERR, classifyHttp } from '../core/result.js';
import { systemClock } from '../core/clock.js';

export const DEFAULT_BASE_URLS = Object.freeze([
  'https://www.xxmuhelper.top',
  'https://xxmu-auth.pages.dev',
]);

const HEX64_RE = /^[0-9a-f]{64}$/i;

/** 解析正整数（数字或纯数字字符串），非有效正整数返回 0 */
function posInt(v) {
  if (typeof v === 'number') {
    return Number.isSafeInteger(v) && v > 0 ? v : 0;
  }
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) {
    const n = Number(v.trim());
    return Number.isSafeInteger(n) && n > 0 ? n : 0;
  }
  return 0;
}

function toNum(v, fallback = null) {
  const n = Number(v);
  return v !== null && v !== undefined && v !== '' && Number.isFinite(n) ? n : fallback;
}

function versionTuple(v) {
  const s = String(v == null ? '' : v).trim().replace(/^v/i, '');
  if (!s) return [];
  return s.split('.').map(seg => {
    const m = /^(\d+)/.exec(seg.trim());
    return m ? Number(m[1]) : 0;
  });
}

/**
 * 点分数字版本号比较：a < b 返回 -1，相等返回 0，a > b 返回 1。
 * 支持 '1.2' 与 '1.2.0' 视为相等、前导 v 忽略。
 */
export function compareVersion(a, b) {
  const x = versionTuple(a);
  const y = versionTuple(b);
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) {
    const p = x[i] || 0;
    const q = y[i] || 0;
    if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

/**
 * 单项目标（min 或 latest）相对客户端是否「高于」客户端版本。
 * 优先用双方有效正整数 code 比较，否则用 version 点分元组比较。
 */
function compareTargetToClient(target, client) {
  const t = target && typeof target === 'object' ? target : {};
  const c = client && typeof client === 'object' ? client : {};
  const tc = posInt(t.code);
  const cc = posInt(c.code);
  if (tc > 0 && cc > 0) return tc - cc > 0 ? 1 : (tc === cc ? 0 : -1);
  const tv = t.version != null ? String(t.version).trim() : '';
  const cv = c.version != null ? String(c.version).trim() : '';
  if (tv && tv !== '0' && tv !== '0.0.0' && cv) return compareVersion(tv, cv) > 0 ? 1 : (compareVersion(tv, cv) === 0 ? 0 : -1);
  return 0;
}

function minIsActive(min) {
  const m = min && typeof min === 'object' ? min : {};
  if (posInt(m.code) > 0) return true;
  const mv = m.version != null ? String(m.version).trim() : '';
  return !!(mv && mv !== '0' && mv !== '0.0.0');
}

function validDownloadUrl(url) {
  if (typeof url !== 'string') return false;
  const u = url.trim();
  if (!u || /\s/.test(u)) return false;
  if (u.includes('\\')) return false;
  if (/^\//.test(u)) return /^\/[^/]/.test(u);
  try {
    const p = new URL(u);
    return /^https?:\/\//i.test(u) && !!p.hostname && !p.username && !p.password;
  } catch {
    return false;
  }
}

/**
 * 统一客户端更新判据（纯函数）。
 * - 只有 cfg.enforceVer === true（严格布尔 true）且客户端低于 min 才可能强更；
 * - 强更还要求 latest.url 合法且 latest.sha256 为 64 位 hex，否则降级软提示并 configInvalid:true。
 */
export function decideClientUpdate(cfg, client) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const latest = c.latest && typeof c.latest === 'object' ? c.latest : {};
  const min = c.min && typeof c.min === 'object' ? c.min : {};
  const enforceFlag = c.enforceVer === true;

  const belowMin = minIsActive(min) && compareTargetToClient(min, client) > 0;
  const belowLatest = compareTargetToClient(latest, client) > 0;
  const url = typeof latest.url === 'string' ? latest.url.trim() : '';
  const sha256 = typeof latest.sha256 === 'string' ? latest.sha256.trim() : '';

  let level = 'none';
  if (belowMin) {
    level = enforceFlag ? 'force' : 'soft';
  } else if (belowLatest) {
    level = 'soft';
  }

  let configInvalid = false;
  let reason = 'up-to-date';
  if (level === 'force') {
    const urlOk = validDownloadUrl(url);
    const shaOk = HEX64_RE.test(sha256);
    const meetsMin = posInt(latest.code)>=posInt(min.code) &&
      (!minIsActive({version:min.version}) || (latest.version && compareVersion(latest.version,min.version)>=0));
    if (!urlOk || !shaOk || !meetsMin) {
      level = 'soft';
      configInvalid = true;
      reason = 'force-config-invalid';
    } else {
      reason = 'below-min-enforced';
    }
  } else if (level === 'soft') {
    reason = belowMin ? 'below-min-soft' : 'below-latest';
  }

  const force = level === 'force';
  const needUpdate = level !== 'none';
  let message = '当前版本已满足要求';
  if (level === 'force') message = '当前版本过低，需升级到最新版本后继续使用';
  else if (configInvalid) message = '有新版本可用（强更包信息不完整，已改为普通提示）';
  else if (belowMin) message = '当前版本低于建议最低版本，建议尽快升级';
  else if (belowLatest) message = '发现新版本，可升级体验最新功能';

  return {
    level,
    mode: level,
    force,
    soft: level === 'soft',
    needUpdate,
    updateAvailable: needUpdate,
    belowMin,
    belowLatest,
    enforceVer: enforceFlag,
    configInvalid,
    reason,
    url,
    sha256: sha256.toLowerCase(),
    notes: latest.notes || '',
    latest,
    min,
    message,
  };
}

function firstFinite(...vals) {
  for (const v of vals) {
    if (v === null || v === undefined || v === '') continue;
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/**
 * 强更预演安全判据（纯函数）。
 * 只要存在截断、未覆盖全量或未知样本，verdictTone 只能是 warn / partial，
 * 文案固定包含「仅检查 X/Y 台，仍有未知」，绝不输出误导性的全量安全结论。
 */
export function previewUpdateSafety(serverResult, localCfg = {}) {
  const r = serverResult && typeof serverResult === 'object' ? serverResult : {};
  if (!serverResult || r.ok === false) {
    const msg = '预演未完成：' + ((r && (r.msg || r.message || r.error)) || '服务端未返回有效预演结果') + '，不能据此判断拦截影响';
    return {
      ok: false,
      verdictTone: 'warn',
      tone: 'warn',
      complete: false,
      partial: true,
      checked: 0,
      total: null,
      estimatedTotal: null,
      unknownCount: 0,
      blockedCount: 0,
      blocked: [],
      message: msg,
      text: msg,
    };
  }

  const checked = Math.max(0, firstFinite(r.checked, 0) || 0);
  const total = firstFinite(r.total, null);
  const estimatedTotal = firstFinite(r.estimatedTotal, null);
  const denom = total !== null ? total : (estimatedTotal !== null ? estimatedTotal : Math.max(checked, checked));
  const unknownArrCount = Array.isArray(r.unknown) ? r.unknown.length : 0;
  const unknownCount = Math.max(0, firstFinite(r.unknownCount, null) ?? unknownArrCount);
  const blockedArr = Array.isArray(r.blocked) ? r.blocked : [];
  const blockedCount = Math.max(0, firstFinite(r.blockedCount, null) ?? blockedArr.length);

  const truncated = r.truncated === true;
  const coverageIncomplete = r.coverageComplete === false;
  const shortfall = denom > checked || (estimatedTotal !== null && estimatedTotal > checked);
  const hasUnknown = unknownCount > 0;
  const isPartial = truncated || coverageIncomplete || shortfall || hasUnknown;

  if (isPartial) {
    const y = denom;
    const msg = `仅检查 ${checked}/${y} 台，仍有未知` +
      (unknownCount > 0 ? `（其中 ${unknownCount} 台版本未知）` : '') +
      '；开启强更前请先确认所有设备都能拿到安装包';
    return {
      ok: true,
      verdictTone: truncated || coverageIncomplete ? 'partial' : 'warn',
      tone: truncated || coverageIncomplete ? 'partial' : 'warn',
      complete: false,
      partial: true,
      truncated,
      coverageComplete: r.coverageComplete === true ? true : false,
      checked,
      total: denom,
      estimatedTotal,
      unknownCount,
      blockedCount,
      blocked: blockedArr,
      message: msg,
      text: msg,
    };
  }

  let msg = `已完整核查 ${checked} 台设备，均在最低版本要求范围内`;
  if (blockedCount > 0) msg = `已完整核查 ${checked} 台设备，其中 ${blockedCount} 台会被拦截，请先准备安装包`;
  return {
    ok: true,
    verdictTone: blockedCount > 0 ? 'warn' : 'ok',
    tone: blockedCount > 0 ? 'warn' : 'ok',
    complete: true,
    partial: false,
    truncated: false,
    coverageComplete: true,
    checked,
    total: total !== null ? total : checked,
    estimatedTotal,
    unknownCount: 0,
    blockedCount,
    blocked: blockedArr,
    message: msg,
    text: msg,
  };
}

let idCounter = 0;

/** 生成防重 ID：优先 crypto.getRandomValues，退化到时间+计数+随机哈希 */
function makeId(prefix) {
  idCounter = (idCounter + 1) % 0xffffffff;
  const g = globalThis.crypto;
  if (g && typeof g.getRandomValues === 'function') {
    const buf = new Uint8Array(16);
    g.getRandomValues(buf);
    // 设置 v4 variant/version 位，便于阅读（非安全用途）
    buf[6] = (buf[6] & 0x0f) | 0x40;
    buf[8] = (buf[8] & 0x3f) | 0x80;
    const hex = Array.from(buf, b => b.toString(16).padStart(2, '0')).join('');
    return `${prefix}_${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  const seed = `${Date.now()}:${idCounter}:${Math.random()}:${prefix}`;
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}_${h.toString(36)}`;
}

let nativeSerial=0;
// 主壳将 __onHttpDone(key, raw) 同时转给 net 和此实例；未知或过期 key 返回 false。
export function createNativeFetch(bridge,{defaultHeaders={}}={}) {
  const pending=new Map();
  function nativeFetch(url,{method='GET',body='',headers={},signal}={}) {
    return new Promise((resolve,reject)=>{
      const key=`api-${++nativeSerial}`;
      const all={'Content-Type':'application/json',...defaultHeaders,...headers};
      if(Object.entries(all).some(([k,v])=>/[\r\n:]/.test(k)||/[\r\n]/.test(v)))throw Error('请求头无效');
      const lines=Object.entries(all).map(([k,v])=>`${k}: ${v}`).join('\n');
      const timer=setTimeout(()=>cancel('TimeoutError'),30000);
      function abort(){cancel('AbortError');}
      function finish(raw,error){
        pending.delete(key);clearTimeout(timer);signal?.removeEventListener('abort',abort);
        if(error || !/^\d{3}\|/.test(raw))return reject(error||Error('原生网络请求失败'));
        const status=Number(raw.slice(0,3)),text=raw.slice(4);
        resolve({ok:status>=200&&status<300,status,headers:{get:()=>null},text:async()=>text,json:async()=>JSON.parse(text)});
      }
      function cancel(name){
        finish('',Object.assign(Error('请求已终止'),{name}));
        try{bridge.call('cancelHttp',key);}catch{}
      }
      if(signal?.aborted)return finish('',Object.assign(Error('请求已取消'),{name:'AbortError'}));
      pending.set(key,finish);signal?.addEventListener('abort',abort,{once:true});
      try{
        if(!bridge.call('httpFetchAsync',key,String(url),method,body,all['Content-Type'],lines,'0').ok)finish('');
      }catch(e){finish('',e);}
    });
  }
  nativeFetch.handleHttpDone=(key,raw)=>{
    const finish=pending.get(key);if(!finish)return false;
    finish(String(raw));return true;
  };
  return nativeFetch;
}

function readHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const low = name.toLowerCase();
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === low) return headers[k];
  }
  return null;
}

function parseRetryAfterMs(headerVal, nowMs, consecutive429) {
  if (headerVal != null && String(headerVal).trim() !== '') {
    const s = String(headerVal).trim();
    if (/^\d+(\.\d+)?$/.test(s)) {
      return Math.max(0, Math.round(parseFloat(s) * 1000));
    }
    const when = Date.parse(s);
    if (Number.isFinite(when)) return Math.max(0, when - nowMs);
  }
  const base = 1000 * (2 ** Math.min(6, Math.max(0, consecutive429 - 1)));
  return Math.min(60000, base);
}

class RequestTimeoutError extends Error {
  constructor(ms) {
    super(`request timeout after ${ms}ms`);
    this.name = 'TimeoutError';
    this.isTimeout = true;
  }
}

function normalizeBase(u) {
  return String(u || '').trim().replace(/\/+$/, '');
}

function normalizeAdminPath(path) {
  let p = String(path || '');
  if (/^https?:\/\//i.test(p)) {
    // 只允许相对路径进管理通道，避免 Bearer token 被带去第三方 origin
    try {
      const u = new URL(p);
      p = u.pathname + u.search;
    } catch {
      p = '/' + p;
    }
  }
  if (!p.startsWith('/')) p = '/' + p;
  if (p !== '/v1' && !p.startsWith('/v1/')) {
    if (p.startsWith('/admin')) p = '/v1' + p;
    else p = '/v1/admin' + (p.startsWith('/') ? p : '/' + p);
  }
  return p;
}

function buildQuery(query) {
  if (!query || typeof query !== 'object') return '';
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) for (const item of v) params.append(k, String(item));
    else params.set(k, String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}

function msgOf(data, fallback) {
  if (data && typeof data === 'object') {
    const m = data.msg || data.message || data.error;
    if (m) return String(m);
  }
  return fallback;
}

/**
 * 创建 Worker API 客户端。
 * @param {object} opts
 * @param {string[]} [opts.baseUrls] 主入口在前、备用入口在后
 * @param {Function} [opts.fetchImpl] (url, opts) => Promise<ResponseLike>
 * @param {object} [opts.clock] 带 nowMs() 的时钟（默认 systemClock）
 * @param {number} [opts.timeoutMs=12000] 单次请求超时
 * @param {number} [opts.retryDelayMs=120] GET 切备用入口前的短暂延迟
 */
export function createApiClient({
  baseUrls = DEFAULT_BASE_URLS,
  fetchImpl,
  clock = systemClock,
  timeoutMs = 12000,
  retryDelayMs = 120,
} = {}) {
  const bases = (Array.isArray(baseUrls) && baseUrls.length ? baseUrls : DEFAULT_BASE_URLS)
    .map(normalizeBase).filter(Boolean);
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : ((u, o) => fetch(u, o));
  const nowMs = () => (clock && typeof clock.nowMs === 'function' ? clock.nowMs() : Date.now());

  // 管理会话：仅存于闭包内存，绝不落盘
  let session = null; // { token, scope, exp } | null
  let consecutive429 = 0;

  /**
   * 单次底层请求（不重试、不换 origin），带独立 AbortController 与超时竞态清理。
   */
  async function fetchOnce(origin, path, { method = 'GET', headers = {}, body, timeoutMs: tmo } = {}) {
    const url = origin + path;
    const controller = new AbortController();
    const limit = Number(tmo) > 0 ? Number(tmo) : timeoutMs;
    let timer = null;
    let timedOut = false;

    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        try { controller.abort(); } catch {}
        reject(new RequestTimeoutError(limit));
      }, limit);
    });

    const init = { method, headers: { ...headers }, signal: controller.signal };
    if (body !== undefined) init.body = body;

    const fetchPromise = Promise.resolve().then(() => doFetch(url, init)).then(readResponse);
    // 防止超时后底层 fetch 迟到 reject 触发 unhandledRejection
    fetchPromise.catch(() => {});

    try {
      return await Promise.race([fetchPromise, timeoutPromise]);
    } catch (e) {
      const isTimeout = timedOut || (e && (e.isTimeout === true || e.name === 'AbortError' && timedOut));
      return {
        transportError: true,
        timeout: !!isTimeout,
        err: e || null,
      };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }

  }

  async function readResponse(res) {
    const status = Number(res && res.status) || 0;
    const okHttp = res && typeof res.ok === 'boolean'
      ? res.ok
      : (status >= 200 && status < 300);

    let data = null;
    let parseFailed = false;
    try {
      if (res && typeof res.text === 'function') {
        const text = await res.text();
        if (text != null && String(text).trim() !== '') data = JSON.parse(text);
      } else if (res && typeof res.json === 'function') {
        data = await res.json();
      }
    } catch (e) {
      if(!(e instanceof SyntaxError))throw e;
      parseFailed = true;
    }

    return { transportError: false, status, okHttp, data, parseFailed, headers: res && res.headers };
  }

  function makeHttpResult(r, method, originUsed) {
    const meta = { status: r.status, http: r.status, baseUrl: originUsed, method };

    if (r.status === 429) {
      consecutive429 += 1;
      const retryAfterMs = parseRetryAfterMs(readHeader(r.headers, 'retry-after'), nowMs(), consecutive429);
      const msg = msgOf(r.data, '操作太频繁，请稍后再试');
      return {
        ...(r.data && typeof r.data === 'object' ? r.data : {}),
        ok: false,
        kind: ERR.RATE_LIMIT,
        status: 429,
        http: 429,
        retryAfterMs,
        error: msg,
        msg,
        message: msg,
        meta,
      };
    }
    consecutive429 = 0;

    if (!r.okHttp) {
      const classified = classifyHttp(r.status, '') ||
        (r.status >= 500 || r.status === 0 ? ERR.NETWORK : ERR.REJECTED);
      const fallbackMsg = r.status === 401 || r.status === 403 ? '没有权限或凭据不正确'
        : r.status === 404 ? '接口不存在或内容已被删除'
        : `请求未成功（HTTP ${r.status}）`;
      const msg = msgOf(r.data, fallbackMsg);
      return {
        ...(r.data && typeof r.data === 'object' ? r.data : {}),
        ok: false,
        kind: (r.data && r.data.kind) || classified,
        status: r.status,
        http: r.status,
        error: msg,
        msg,
        message: msg,
        meta,
      };
    }

    if (r.parseFailed || r.data === null || typeof r.data !== 'object') {
      if (r.data !== null && typeof r.data !== 'object' && !r.parseFailed) {
        return { ok: true, value: r.data, meta };
      }
      const msg = '服务端响应格式异常（非有效 JSON）';
      return { ok: false, kind: ERR.STRUCTURE, status: r.status, http: r.status, error: msg, msg, message: msg, meta };
    }

    const out = { ...r.data, meta };
    if (out.ok === false) {
      out.kind = out.kind || ERR.REJECTED;
      out.http = out.http || r.status;
      out.status = out.status || r.status;
      out.error = out.error || out.message || out.msg || out.reason || '请求被拒绝';
      out.msg = out.msg || out.error;
      out.message = out.message || out.msg || out.error;
    } else {
      out.ok = true;
    }
    return out;
  }

  function makeTransportFailResult({ timeout, err }, { method, canRetry, retryAttempted, originUsed, reqId }) {
    const isGet = method === 'GET';
    if (timeout) {
      if (!isGet && !canRetry) {
        const msg = '请求超时，结果待确认，请刷新查看';
        return {
          ok: false, kind: ERR.TIMEOUT, timeout: true, indeterminate: true,
          retryAttempted: !!retryAttempted, reqId: reqId || undefined,
          error: msg, msg, message: msg,
        };
      }
      const msg = `请求超时${retryAttempted ? '（已切换备用入口重试仍超时）' : ''}，请稍后再试`;
      return {
        ok: false, kind: ERR.TIMEOUT, timeout: true,
        indeterminate: !isGet,
        retryAttempted: !!retryAttempted, reqId: reqId || undefined,
        error: msg, msg, message: msg,
      };
    }
    const msg = `网络连接失败（${(err && err.message) || 'network error'}）` +
      (!isGet ? '；如已提交请刷新确认，避免重复操作' : '');
    return {
      ok: false, kind: ERR.NETWORK, networkError: true,
      indeterminate: !isGet && !canRetry ? true : undefined,
      retryAttempted: !!retryAttempted, reqId: reqId || undefined,
      error: msg, msg, message: msg,
    };
  }

  /**
   * 通用请求调度：
   * - GET：网络失败/超时可在备用 origin 重试 1 次（带短暂延迟）；HTTP 错误响应不换 origin。
   * - POST：默认只发 1 次（只打主入口或指定 origin）；只有 idempotentRetry:true 且 reqId 存在时，
   *   网络失败/超时允许换备用入口重试 1 次，并自动附带 Idempotency-Key。
   */
  async function request({ method = 'GET', path, body, headers = {}, base, timeoutMs: tmo, retryDelayMs: rd, idempotentRetry = false, reqId }) {
    const cleanPath = path.startsWith('/') ? path : '/' + path;
    const primary = base ? normalizeBase(base) : bases[0];
    const fallbackPool = (base && !bases.includes(primary) ? [normalizeBase(base), ...bases] : bases)
      .filter(b => b && b !== primary);
    const isGet = method === 'GET';
    const canRetry = isGet
      ? fallbackPool.length > 0
      : (idempotentRetry === true && !!reqId && fallbackPool.length > 0);

    const hdrs = { ...headers };
    const reqBody = body !== undefined && body !== null && typeof body !== 'string'
      ? JSON.stringify(body)
      : body;
    if (reqBody !== undefined && !Object.keys(hdrs).some(k => k.toLowerCase() === 'content-type')) {
      hdrs['Content-Type'] = 'application/json';
    }
    if (!isGet && reqId && !Object.keys(hdrs).some(k => k.toLowerCase() === 'idempotency-key')) {
      hdrs['Idempotency-Key'] = String(reqId);
    }

    const first = await fetchOnce(primary, cleanPath, { method, headers: hdrs, body: reqBody, timeoutMs: tmo });
    if (!first.transportError) return makeHttpResult(first, method, primary);

    if (canRetry) {
      const delay = rd !== undefined ? Math.max(0, Number(rd) || 0) : retryDelayMs;
      if (delay > 0) await new Promise(r => setTimeout(r, delay));
      const secondOrigin = fallbackPool[0];
      const second = await fetchOnce(secondOrigin, cleanPath, { method, headers: hdrs, body: reqBody, timeoutMs: tmo });
      if (!second.transportError) return makeHttpResult(second, method, secondOrigin);
      return makeTransportFailResult(second, {
        method, canRetry, retryAttempted: true, originUsed: secondOrigin, reqId,
      });
    }

    return makeTransportFailResult(first, {
      method, canRetry: false, retryAttempted: false, originUsed: primary, reqId,
    });
  }

  function adminHeaders() {
    const h = { 'Content-Type': 'application/json' };
    if (session && session.token) h['Authorization'] = `Bearer ${session.token}`;
    return h;
  }

  // ---------------- 公开与客户端接口 ----------------

  async function getConfig({ base } = {}) {
    return request({ method: 'GET', path: '/v1/config', base });
  }

  async function getFeedbackList({ limit = 30, offset = 0, base } = {}) {
    const lim = Math.max(1, Number(limit) || 30);
    const off = Math.max(0, Number(offset) || 0);
    const res = await request({
      method: 'GET',
      path: `/v1/feedback${buildQuery({ limit: lim, offset: off })}`,
      base,
    });
    if (!res || res.ok !== true) return res;
    const rows = Array.isArray(res.rows) ? res.rows : (Array.isArray(res.list) ? res.list : []);
    const total = toNum(res.total, rows.length);
    const respOffset = toNum(res.offset, off);
    const hasMore = res.hasMore !== undefined ? !!res.hasMore
      : (res.truncated !== undefined ? !!res.truncated : (respOffset + rows.length < total));
    return { ...res, rows, count: rows.length, total, offset: respOffset, limit: lim, hasMore };
  }

  async function submitFeedback(payload = {}, opts = {}) {
    const body = { ...(payload || {}) };
    if (body.content !== undefined && body.text === undefined) body.text = body.content;
    if (body.text !== undefined && body.content === undefined) body.content = body.text;
    if (body.kind === undefined || body.kind === '') body.kind = '其它';
    if (body.contact === undefined) body.contact = '';
    const reqId = opts.reqId || body.reqId || makeId('req');
    body.reqId = reqId;
    const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': String(reqId) };
    const res = await request({
      method: 'POST',
      path: '/v1/feedback',
      body,
      headers,
      idempotentRetry: opts.idempotentRetry === true,
      reqId: String(reqId),
      timeoutMs: opts.timeoutMs,
      retryDelayMs: opts.retryDelayMs,
    });
    if (res && typeof res === 'object') res.reqId = res.reqId || reqId;
    return res;
  }

  async function activate(body = {}, opts = {}) {
    // activate 带 id + fp 在服务端幂等：默认仍只发 1 次；
    // 显式 idempotentRetry:true 时自动补齐 reqId 并允许切备用入口重试 1 次。
    const wantRetry = opts.idempotentRetry === true;
    const reqId = opts.reqId || body.reqId || (wantRetry ? makeId('act') : undefined);
    const payload = reqId ? { ...body, reqId } : { ...body };
    return request({
      method: 'POST',
      path: '/v1/activate',
      body: payload,
      headers: reqId ? { 'Idempotency-Key': String(reqId) } : {},
      idempotentRetry: wantRetry,
      reqId: reqId ? String(reqId) : undefined,
      base: opts.base,
      timeoutMs: opts.timeoutMs,
      retryDelayMs: opts.retryDelayMs,
    });
  }

  async function check(body = {}, opts = {}) {
    const wantRetry = opts.idempotentRetry === true;
    const reqId = opts.reqId || body.reqId || undefined;
    const payload = reqId ? { ...body, reqId } : { ...body };
    return request({
      method: 'POST',
      path: '/v1/check',
      body: payload,
      headers: reqId ? { 'Idempotency-Key': String(reqId) } : {},
      idempotentRetry: wantRetry,
      reqId: reqId ? String(reqId) : undefined,
      base: opts.base,
      timeoutMs: opts.timeoutMs,
      retryDelayMs: opts.retryDelayMs,
    });
  }

  // ---------------- 管理会话与管理接口 ----------------

  async function adminLogin(adminKey) {
    session = null;
    const key = String(adminKey == null ? '' : adminKey).trim();
    const res = await request({
      method: 'POST',
      path: '/v1/admin/login',
      body: { adminKey: key },
      headers: { 'Content-Type': 'application/json', 'x-admin-key': key },
      idempotentRetry: false,
    });
    if (res && res.ok === true && res.token) {
      session = {
        token: String(res.token),
        scope: res.scope || '',
        exp: res.exp,
      };
      return { ok: true, token: session.token, scope: session.scope, exp: session.exp };
    }
    return res || { ok: false, kind: ERR.AUTH, error: '登录失败', msg: '登录失败' };
  }

  function getAdminToken() {
    return session && session.token ? session.token : '';
  }

  function getAdminSession() {
    return session ? { token: session.token, scope: session.scope, exp: session.exp } : null;
  }

  function hasAdminScope(needed) {
    if (!session) return false;
    const scope = String(session.scope || '');
    const list = Array.isArray(session.scope) ? session.scope : scope.split(/[\s,]+/).filter(Boolean);
    if (list.includes('all') || scope === 'all') return true;
    return needed.split(/[\s,]+/).filter(Boolean).some(s => list.includes(s));
  }

  function clearAdmin() {
    session = null;
  }

  async function adminGet(path, { query } = {}) {
    const p = normalizeAdminPath(path) + buildQuery(query);
    return request({ method: 'GET', path: p, headers: adminHeaders() });
  }

  async function adminPost(path, body = {}, { opId, timeoutMs: tmo, retryDelayMs: rd, idempotentRetry } = {}) {
    const op = opId || (body && body.opId) || makeId('op');
    const payload = { ...((body && typeof body === 'object') ? body : {}), opId: op };
    return request({
      method: 'POST',
      path: normalizeAdminPath(path),
      body: payload,
      headers: { ...adminHeaders(), 'Idempotency-Key': String(op) },
      // 管理写操作有 opId 去重；默认仍只发 1 次，显式要求才允许重试
      idempotentRetry: idempotentRetry === true,
      reqId: String(op),
      timeoutMs: tmo,
      retryDelayMs: rd,
    });
  }

  async function adminListFeedback({ offset = 0, limit = 40 } = {}) {
    const off = Math.max(0, Number(offset) || 0);
    const lim = Math.max(1, Number(limit) || 40);
    const res = await request({
      method: 'GET',
      path: `/v1/admin/feedback${buildQuery({ offset: off, limit: lim })}`,
      headers: adminHeaders(),
    });
    if (!res || res.ok !== true) return res;
    const rows = Array.isArray(res.rows) ? res.rows : (Array.isArray(res.items) ? res.items : []);
    const total = toNum(res.total, rows.length);
    const respOffset = toNum(res.offset, off);
    const hasMore = res.hasMore !== undefined ? !!res.hasMore
      : (res.truncated !== undefined ? !!res.truncated : (respOffset + rows.length < total));
    return { ...res, rows, total, offset: respOffset, limit: lim, hasMore };
  }

  async function adminListAllFeedback({ maxPages = 50, limit = 40, offset = 0 } = {}) {
    const maxP = Math.max(1, Number(maxPages) || 50);
    const pageSize = Math.max(1, Number(limit) || 40);
    let off = Math.max(0, Number(offset) || 0);
    const items = [];
    const seen = new Set();
    let total = null;
    let pagesFetched = 0;
    let complete = false;

    const keyOf = (row, idx) => {
      if (row && row.k != null && row.k !== '') return 'k:' + row.k;
      if (row && row.id != null && row.id !== '') return 'id:' + row.id;
      return `anon:${row && row.at}:${row && row.text}:${idx}`;
    };

    while (pagesFetched < maxP) {
      const page = await adminListFeedback({ offset: off, limit: pageSize });
      if (!page || page.ok !== true) {
        return {
          ok: false,
          kind: (page && page.kind) || ERR.NETWORK,
          error: (page && (page.error || page.msg)) || '分页拉取失败',
          msg: (page && (page.msg || page.error)) || '分页拉取失败',
          items,
          total: total !== null ? total : items.length,
          pagesFetched,
          complete: false,
        };
      }
      pagesFetched += 1;
      const rows = Array.isArray(page.rows) ? page.rows : [];
      if (typeof page.total === 'number' && Number.isFinite(page.total)) total = page.total;

      for (let i = 0; i < rows.length; i++) {
        const k = keyOf(rows[i], items.length + i);
        if (seen.has(k)) continue;
        seen.add(k);
        items.push(rows[i]);
      }

      // 实际返回行数推进 offset（兼容服务端忽略 limit、固定每页 40 的情况）
      off += rows.length;
      const reachedTotal = total !== null && items.length >= total;
      const noMoreFlag = page.hasMore === false || (page.hasMore === undefined && rows.length < pageSize);

      if (rows.length === 0 || noMoreFlag || reachedTotal) {
        complete = true;
        break;
      }
    }

    return {
      ok: true,
      items,
      total: total !== null ? total : items.length,
      pagesFetched,
      complete,
    };
  }

  async function previewVersionCheck(params = {}, opts = {}) {
    const body = { ...params };
    if (body.minCode === undefined && body.min && body.min.code !== undefined) body.minCode = body.min.code;
    if (body.minVersion === undefined && body.min && body.min.version !== undefined) body.minVersion = body.min.version;
    if (body.minCode === undefined) body.minCode = 0;
    if (body.minVersion === undefined) body.minVersion = '';
    const res = await adminPost('/v1/admin/versioncheck', body, opts);
    if (!res || res.ok !== true) {
      const model = previewUpdateSafety(res, params);
      return { ...model, raw: res };
    }
    const model = previewUpdateSafety(res, params);
    return { ...model, raw: res };
  }

  return {
    getConfig,
    getPhotos:({base}={})=>request({method:'GET',path:'/v1/photos',base}),
    getFeedbackList,
    submitFeedback,
    activate,
    check,
    adminLogin,
    getAdminToken,
    getAdminSession,
    hasAdminScope,
    clearAdmin,
    adminGet,
    adminPost,
    adminAction: adminPost,
    adminListFeedback,
    adminListAllFeedback,
    previewVersionCheck,
  };
}

export const previewVersionCheckModel = previewUpdateSafety;

export default createApiClient;
