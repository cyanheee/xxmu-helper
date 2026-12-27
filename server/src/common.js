const enc = new TextEncoder();
const DAY = 86400;
const MAX_DEV = 3;              // 每个学号默认最多绑定几台设备

const IDX_CAP = 5000;

function oddShape(id) {
  const s = String(id || '');
  return s.length !== 11 || !/^20\d{2}/.test(s);
}

function isKbId(id) {
  return /^20\d{2}\d{7}$/.test(String(id || '').trim());
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'content-type,x-admin-key,authorization,idempotency-key,x-photo-id,x-photo-fp,range',
  'Access-Control-Max-Age': '86400',
};

function json(o, status) {

  const body = JSON.stringify(o).replace(/[\u007f-\uffff]/g,
    ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
  return new Response(body, {
    status: status || 200,
    headers: Object.assign({ 'content-type': 'application/json; charset=utf-8' }, CORS),
  });
}

function bad(msg, status) {
  const r = json({ ok: false, msg: msg }, status || 200);

  const h = new Headers(r.headers);
  h.set('cache-control', 'no-store');
  return new Response(r.body, { status: r.status, headers: h });
}

function withCache(r, cc) {
  const h = new Headers(r.headers);
  h.set('cache-control', cc);
  return new Response(r.body, { status: r.status, headers: h });
}

async function edgeCache(req, ttlSec, producer, opts) {
  const o = opts || {};
  let cache = null;
  try { cache = caches.default; } catch (e) { cache = null; }
  if (!cache) return await producer();          // 环境没有 Cache API，直接回源

  const u = new URL(req.url);

  const keyUrl = o.ignoreQuery
    ? (u.origin + u.pathname)
    : (u.origin + u.pathname + (o.queryKey != null ? o.queryKey : u.search));
  const key = new Request(keyUrl, { method: 'GET' });

  try {
    const hit = await cache.match(key);
    if (hit && (!o.sha256 || hit.headers.get('x-apk-sha256')===o.sha256)) {
      const h = new Headers(hit.headers);
      h.set('x-edge', 'hit');
      return new Response(hit.body, { status: hit.status, headers: h });
    }
  } catch (e) {  }

  if (o.costLimit && !rlHit('edge:ip:' + clientIp(req), o.costLimit, 60 * 1000)) {
    return bad('请求太频繁，等一会儿再试。', 429);
  }

  const r = await producer();

  let cacheTtl = 0;
  if (r.status === 200) cacheTtl = ttlSec;
  else if (r.status === 404 && o.negTtl) cacheTtl = o.negTtl;

  if (cacheTtl > 0) {
    const h = new Headers(r.headers);
    h.set('cache-control', 'public, max-age=' + cacheTtl + ', s-maxage=' + cacheTtl);
    h.set('x-edge', 'miss');
    const out = new Response(r.body, { status: r.status, headers: h });
    try {

      await cache.put(key, out.clone());
    } catch (e) {  }
    return out;
  }
  return r;
}

async function hmacHex(secret, msg) {
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(msg));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

async function codeFor(secret, id) {
  const raw = await crypto.subtle.sign(
    'HMAC',
    await crypto.subtle.importKey('raw', enc.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
    enc.encode(id));
  const bytes = new Uint8Array(raw);
  let bits = 0, value = 0, out = '';
  for (let i = 0; i < bytes.length && out.length < 16; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5 && out.length < 16) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out.match(/.{1,4}/g).join('-');
}

function now() { return Math.floor(Date.now() / 1000); }

// 服务端密钥强度：存在、足够长、彼此不同、不是一眼能猜到的占位值。
function weakKeyValue(v) {
  const s = typeof v === 'string' ? v : '';
  if (s.length < 16) return true;
  if (new Set(s).size < 6) return true;           // 单字符重复 / 低熵串
  const low = s.toLowerCase();
  for (const w of ['changeme', 'change-me', 'placeholder', 'your-', 'example', 'password', 'default']) {
    if (low.includes(w)) return true;
  }
  return false;
}

function serverKeyProblem(env, needSecret) {
  if (weakKeyValue(env.ADMIN_KEY)) return 'ADMIN_KEY';
  if (weakKeyValue(env.SIGN_KEY)) return 'SIGN_KEY';
  if (constEq(String(env.ADMIN_KEY), String(env.SIGN_KEY))) return 'same';
  if (needSecret && weakKeyValue(env.SECRET)) return 'SECRET';
  return '';
}

function requireServerKeys(env, needSecret) {
  if (serverKeyProblem(env, needSecret)) {
    throw new Failure(500, '服务端配置错误，请联系管理员');
  }
}

function signKey(env) {
  const k = env.SIGN_KEY;
  if (!k || String(k).length < 16) {
    throw new Error('SIGN_KEY 未配置或过短：拒绝用可预测的密钥签票据');
  }
  return k;
}

// 票据 v2：exp.<role>.<dg>.<hmac>。带设备代次 dg，设备解绑/重新登记后旧票失效。
// 旧格式（exp.hmac，无 dg）在升级后一律失效，旧客户端重新激活即可换新票。
async function makeTicket(env, id, fp, exp, role, dg) {
  const r = role || 'u';
  const g = dg || '-';
  const sig = await hmacHex(signKey(env), 'v2|' + id + '|' + fp + '|' + exp + '|' + r + '|' + g);
  return exp + '.' + r + '.' + g + '.' + sig;
}

async function checkTicket(env, id, fp, ticket) {
  const t = String(ticket || '');
  const parts = t.split('.');
  if (parts.length !== 4) return null;
  const exp = parseInt(parts[0], 10);
  if (!exp || exp < now()) return null;
  const role = parts[1] === 'admin' ? 'admin' : parts[1] === 'u' ? '' : null;
  if (role === null) return null;
  const dg = parts[2] === '-' ? '' : parts[2];
  if (dg && !/^[A-Za-z0-9_-]{1,64}$/.test(dg)) return null;
  if (!/^[a-f0-9]{64}$/.test(parts[3])) return null;
  const want = await makeTicket(env, id, fp, exp, role, dg);
  if (want.length !== t.length) return null;
  let d = 0;
  for (let i = 0; i < t.length; i++) d |= t.charCodeAt(i) ^ want.charCodeAt(i);
  if (d !== 0) return null;
  return { exp: exp, role: role, dg: dg };
}

function maxDev(cfg) {
  const n = parseInt((cfg && cfg.maxDev) || MAX_DEV, 10);
  return (!n || n < 1) ? MAX_DEV : Math.min(n, 10);
}

async function revokedSet(env) {
  const s = new Set();
  let cursor;
  do {
    const r = await env.AUTH.list({ prefix: 'rev:', cursor: cursor });
    for (const k of r.keys) s.add(k.name.slice(4));
    cursor = r.list_complete ? null : r.cursor;
  } while (cursor);
  return s;
}

const DEFAULT_CFG = {
  latest: { version: '0.9.0', code: 21, url: '', notes: '', size: 0, sha256: '' },
  min: { version: '0.0.0', code: 0 },
  maxDev: MAX_DEV,

  enforceVer: false,
  qq: '1097668324',

  notice: '',
  noticeAt: 0,
  noticeTitle: '',

  updPolicy: 'nag',

  requireGrant: false,
};

function cmpVer(a, b) {
  const x = String(a || '0').split('.').map(n => parseInt(n, 10) || 0);
  const y = String(b || '0').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i] || 0, q = y[i] || 0;
    if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

async function purgeEdge(req, pathAndQuery) {
  try {
    const cache = caches.default;
    if (!cache) return;
    const u = new URL(req.url);
    await cache.delete(new Request(u.origin + pathAndQuery, { method: 'GET' }));
  } catch (e) {  }
}

function apkResponse(req, buf, meta, versioned) {
  const fn = (meta.name || 'app.apk').replace(/[^\w.\-]/g, '_');
  const total = buf.byteLength || 0;
  const head = {
    'content-type': 'application/vnd.android.package-archive',
    'content-disposition': 'attachment; filename="' + fn + '"',

    'cache-control': versioned
      ? 'public, max-age=31536000, immutable'
      : 'no-cache',
    'accept-ranges': 'bytes',
    'x-apk-sha256': meta.sha256 || '',
    'x-apk-ver': meta.ver || '',
    'x-apk-cache': versioned ? 'versioned' : 'legacy',
  };

  const rv = String((req && req.headers.get('range')) || '').trim();
  const m = /^bytes=(\d*)-(\d*)$/i.exec(rv);
  if (m && total > 0) {
    let start;
    let end;
    if (m[1] === '') {
      if (m[2] === '') return apk416(total, head);
      const n = parseInt(m[2], 10);
      start = Math.max(0, total - n);
      end = total - 1;
    } else {
      start = parseInt(m[1], 10);
      end = (m[2] === '') ? total - 1 : Math.min(parseInt(m[2], 10), total - 1);
    }
    if (!isFinite(start) || !isFinite(end) || start > end || start >= total) {
      return apk416(total, head);
    }
    const part = buf.slice(start, end + 1);
    return new Response(part, {
      status: 206,
      headers: Object.assign({}, head, CORS, {
        'content-length': String(end - start + 1),
        'content-range': 'bytes ' + start + '-' + end + '/' + total,
      }),
    });
  }

  return new Response(buf, {
    headers: Object.assign({}, head, CORS, { 'content-length': String(total) }),
  });
}

function apk416(total, head) {
  return new Response(null, {
    status: 416,
    headers: Object.assign({}, head, CORS, {
      'content-range': 'bytes */' + total,
      'content-length': '0',
    }),
  });
}

async function adminSet(env) {
  const s = new Set();
  let cursor;
  do {
    const r = await env.AUTH.list({ prefix: 'adm:', cursor: cursor });
    for (const k of r.keys) s.add(k.name.slice(4));
    cursor = r.list_complete ? null : r.cursor;
  } while (cursor);
  return s;
}

async function isAdminId(env, id) {
  return !!(await env.AUTH.get('adm:' + String(id || '').trim()));
}

function rebindKicks(rebindAt, exp) {
  const t = parseInt(rebindAt, 10) || 0;
  return !!t && (exp - 30 * DAY) < t;
}

function constEq(a, b) {
  const x = String(a || ''), y = String(b || '');
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0;
}

function isAdmin(req, env) {
  const k = req.headers.get('x-admin-key') || '';
  return !!env.ADMIN_KEY && constEq(k, env.ADMIN_KEY);
}

async function handleCode(url, env) {
  const id = String(url.searchParams.get('id') || '').trim();
  if (!/^\d{6,20}$/.test(id)) return bad('学号格式不对');
  return json({ ok: true, id: id, code: await codeFor(env.SECRET, id) });
}

const RL = new Map();          // key -> {n, resetAt}
const RL_MAX = 4000;           // 上限，防止 key 无限增长（内存也是资源）

const PROXY_TAG = 'xxmu-pages-proxy-v1';

function rlKey(req, prefix, fp) {
  const f = String(fp || '').trim();
  if (/^[0-9a-f]{16,64}$/i.test(f)) return prefix + ':fp:' + f;
  return prefix + ':ip:' + clientIp(req);
}

function rlHit(key, limit, winMs) {
  const t = Date.now();
  if (RL.size > RL_MAX) {

    for (const [k, v] of RL) if (v.resetAt <= t) RL.delete(k);
    while (RL.size > RL_MAX) {
      const first = RL.keys().next();
      if (first.done) break;
      RL.delete(first.value);
    }
  }
  let v = RL.get(key);
  if (!v || v.resetAt <= t) { v = { n: 0, resetAt: t + winMs }; RL.set(key, v); }
  v.n++;
  return v.n <= limit;
}

function tooBig(req, maxBytes) {
  const cl = req.headers.get('content-length');
  if (cl) {
    const n = parseInt(cl, 10) || 0;
    if (n > maxBytes) return n;
  }
  return 0;
}

async function readJson(req, maxBytes) {
  const big = tooBig(req, maxBytes);
  if (big) return null;
  const buf = await req.arrayBuffer().catch(() => null);
  if (!buf || buf.byteLength > maxBytes) return null;
  try { return JSON.parse(new TextDecoder().decode(buf)); } catch (e) { return null; }
}

function clientIp(req) {
  try {
    if (req.headers.get('x-xxmu-via') === PROXY_TAG) {
      const real = String(req.headers.get('x-xxmu-ip') || '').trim();
      if (real) return real;
    }
  } catch (e) {}
  return (req.headers.get('cf-connecting-ip') || '').trim() || '0.0.0.0';
}
