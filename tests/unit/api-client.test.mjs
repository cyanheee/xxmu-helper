import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createApiClient,
  decideClientUpdate,
  previewUpdateSafety,
  compareVersion,
  DEFAULT_BASE_URLS,
} from '../../web/src/api/client.js';
import { ERR } from '../../web/src/core/result.js';
import { createManualClock } from '../../web/src/core/clock.js';

const PRIMARY = DEFAULT_BASE_URLS[0];
const BACKUP = DEFAULT_BASE_URLS[1];

function jsonResp(status, obj, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get(name) {
        const k = Object.keys(headers).find(h => h.toLowerCase() === String(name).toLowerCase());
        return k ? headers[k] : null;
      },
    },
    async text() { return obj === undefined ? '' : JSON.stringify(obj); },
  };
}

function makeMock(handler) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    const call = {
      url,
      origin: new URL(url).origin,
      pathname: new URL(url).pathname,
      search: new URL(url).searchParams,
      method: opts.method || 'GET',
      headers: { ...(opts.headers || {}) },
      body: opts.body ? JSON.parse(opts.body) : undefined,
      signal: opts.signal,
    };
    const idx = calls.length;
    calls.push(call);
    return handler(call, idx);
  };
  fn.calls = calls;
  return fn;
}

function clientWith(handler, extra = {}) {
  const mock = makeMock(handler);
  const client = createApiClient({
    fetchImpl: mock,
    retryDelayMs: 2,
    ...extra,
  });
  return { client, mock };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------------- compareVersion 与 decideClientUpdate ----------------

test('compareVersion 点分元组比较：补丁位、位数不齐、前导 v', () => {
  assert.equal(compareVersion('1.2.10', '1.2.2'), 1);
  assert.equal(compareVersion('1.2', '1.2.0'), 0);
  assert.equal(compareVersion('v1.0.9', '1.1.0'), -1);
  assert.equal(compareVersion('2.0.0', '2.0.1'), -1);
});

test('安装包必须同时达到两项最低版本',()=>{
  for(const latest of [{code:2,version:'6'},{code:6,version:'2'}]){
    const d=decideClientUpdate({enforceVer:true,min:{code:5,version:'5'},latest:{...latest,url:'/apk',sha256:'a'.repeat(64)}},{code:1});
    assert.equal(d.level,'soft');assert.equal(d.configInvalid,true);
  }
});
test('响应头后正文挂起仍受超时限制',async()=>{
  let release;const text=new Promise(r=>release=r);
  const {client}=clientWith(()=>({ok:true,status:200,text:()=>text}),{timeoutMs:20});
  const result=await Promise.race([client.getConfig(),new Promise(r=>setTimeout(()=>r({}),300))]);
  release('{"ok":true}');assert.equal(result.ok,false);
});
test('原生异步传输保留自定义头、正文及取消代次',async()=>{
  const {createNativeFetch}=await import('../../web/src/api/client.js');const calls=[];
  const f=createNativeFetch({call(...args){calls.push(args);return {ok:true};}},{defaultHeaders:{Authorization:'Bearer test'}});
  const p=f('https://example.test',{method:'POST',body:'{}',headers:{'Idempotency-Key':'abc'}});
  const [name,key,,,body,ct,h]=calls[0];assert.equal(name,'httpFetchAsync');assert.equal(body,'{}');assert.match(ct,/json/);assert.match(h,/Authorization: Bearer test/);assert.match(h,/Idempotency-Key: abc/);
  assert.ok(f.handleHttpDone(key,'201|{"x":1}'));assert.deepEqual(await (await p).json(),{x:1});
  const ac=new AbortController(),q=f('https://example.test',{signal:ac.signal});ac.abort();await assert.rejects(q,{name:'AbortError'});
  assert.deepEqual(calls[2],['cancelHttp',calls[1][1]]);assert.equal(f.handleHttpDone(calls[1][1],'200|'),false);
});
test('decideClientUpdate: enforceVer 严格布尔 true 且低于 min 才强更', () => {
  const cfg = {
    enforceVer: true,
    min: { code: 10, version: '1.0.0' },
    latest: { code: 20, version: '2.0.0', url: 'https://game.xxmuhelper.top/a.apk', sha256: 'a'.repeat(64) },
  };
  const d = decideClientUpdate(cfg, { code: 5, version: '0.5.0' });
  assert.equal(d.level, 'force');
  assert.equal(d.force, true);
  assert.equal(d.configInvalid, false);
});

test('decideClientUpdate: enforceVer=false / "true" / 1 时低于 min 只软提示（B9）', () => {
  const base = {
    min: { code: 10, version: '1.0.0' },
    latest: { code: 20, version: '2.0.0', url: 'https://x.test/a.apk', sha256: 'b'.repeat(64) },
  };
  for (const badFlag of [false, 'true', 1, undefined, null]) {
    const d = decideClientUpdate({ ...base, enforceVer: badFlag }, { code: 5, version: '0.5.0' });
    assert.equal(d.level, 'soft', `enforceVer=${String(badFlag)} 不应强弹`);
    assert.equal(d.force, false);
  }
});

test('decideClientUpdate: 比较优先 code（双方正整数），否则 version 元组', () => {
  const cfg = {
    enforceVer: true,
    min: { code: 200, version: '1.0.0' },
    latest: { code: 300, version: '3.0.0', url: 'https://x.test/a.apk', sha256: 'c'.repeat(64) },
  };
  // 字符串 2.0.0 高于 1.0.0，但 code 100 < 200，必须判低于 min
  const byCode = decideClientUpdate(cfg, { code: 100, version: '2.0.0' });
  assert.equal(byCode.belowMin, true);
  assert.equal(byCode.force, true);

  // 客户端无有效 code（0），退到 version 比较
  const byVer = decideClientUpdate(cfg, { code: 0, version: '2.0.0' });
  assert.equal(byVer.belowMin, false);
  assert.equal(byVer.belowLatest, true);
  assert.equal(byVer.level, 'soft');
});

test('decideClientUpdate: 强更缺 url 降级软提示且 configInvalid=true', () => {
  const d = decideClientUpdate({
    enforceVer: true,
    min: { code: 10 },
    latest: { code: 20, version: '2.0.0', url: '', sha256: 'a'.repeat(64) },
  }, { code: 5 });
  assert.equal(d.level, 'soft');
  assert.equal(d.force, false);
  assert.equal(d.configInvalid, true);
});

test('decideClientUpdate: 强更 sha256 非 64 位 hex 降级软提示且 configInvalid=true', () => {
  for (const badSha of ['abc', 'g'.repeat(64), 'a'.repeat(63), 'a'.repeat(65)]) {
    const d = decideClientUpdate({
      enforceVer: true,
      min: { code: 10 },
      latest: { code: 20, url: 'https://x.test/a.apk', sha256: badSha },
    }, { code: 5 });
    assert.equal(d.level, 'soft');
    assert.equal(d.configInvalid, true);
  }
  // 大写 64 位 hex 合法
  const okUpper = decideClientUpdate({
    enforceVer: true,
    min: { code: 10 },
    latest: { code: 20, url: 'https://x.test/a.apk', sha256: 'AB'.repeat(32) },
  }, { code: 5 });
  assert.equal(okUpper.force, true);
  assert.equal(okUpper.configInvalid, false);
});

test('decideClientUpdate: 无更新或仅 latest 更新时软提示', () => {
  const none = decideClientUpdate({ min: { code: 10 }, latest: { code: 20 } }, { code: 25 });
  assert.equal(none.level, 'none');
  assert.equal(none.needUpdate, false);
});

// ---------------- previewUpdateSafety 预演判据 ----------------

test('previewUpdateSafety: 截断时 verdictTone 只能 warn/partial 且绝不输出「安全/没有人会被挡住」', () => {
  const m = previewUpdateSafety({
    ok: true, checked: 40, total: 120, truncated: true, coverageComplete: false,
    blocked: [], unknown: [{ id: '1' }],
  });
  assert.ok(['warn', 'partial'].includes(m.verdictTone));
  assert.ok(m.message.includes('仅检查 40/120 台，仍有未知'));
  assert.equal(m.complete, false);
  const s = JSON.stringify(m);
  assert.ok(!s.includes('安全'));
  assert.ok(!s.includes('没有人会被挡住'));
});

test('previewUpdateSafety: coverageComplete=false 或 estimatedTotal 超出 checked 均视为不完整', () => {
  const a = previewUpdateSafety({ ok: true, checked: 30, estimatedTotal: 90, coverageComplete: false, truncated: false });
  assert.ok(['warn', 'partial'].includes(a.verdictTone));
  assert.ok(a.message.includes('仅检查 30/90 台，仍有未知'));

  const b = previewUpdateSafety({ ok: true, checked: 10, total: 100, truncated: false, coverageComplete: true });
  assert.ok(['warn', 'partial'].includes(b.verdictTone));
});

test('previewUpdateSafety: 未知样本 unknown 非空即使 checked==total 也判 partial/warn', () => {
  const m = previewUpdateSafety({
    ok: true, checked: 40, total: 40, truncated: false, coverageComplete: true,
    blocked: [], unknown: [{ id: 'u1' }, { id: 'u2' }],
  });
  assert.ok(['warn', 'partial'].includes(m.verdictTone));
  assert.ok(m.message.includes('仅检查 40/40 台，仍有未知'));
});

test('previewUpdateSafety: 全量覆盖且无未知样本时才给出 ok / 拦截人数结论', () => {
  const okM = previewUpdateSafety({ ok: true, checked: 40, total: 40, truncated: false, coverageComplete: true, blocked: [], unknown: [] });
  assert.equal(okM.verdictTone, 'ok');
  assert.equal(okM.complete, true);
  assert.ok(!JSON.stringify(okM).includes('没有人会被挡住'));

  const blockedM = previewUpdateSafety({ ok: true, checked: 40, total: 40, truncated: false, coverageComplete: true, blocked: [{ id: 'a' }] });
  assert.equal(blockedM.verdictTone, 'warn');
  assert.equal(blockedM.blockedCount, 1);
});

test('previewUpdateSafety: 服务端失败时不输出安全结论', () => {
  const m = previewUpdateSafety({ ok: false, msg: '名单索引读不出来' });
  assert.equal(m.ok, false);
  assert.ok(['warn', 'partial'].includes(m.verdictTone));
  assert.ok(!JSON.stringify(m).includes('安全'));
});

// ---------------- GET 重试、POST 不重发与超时 ----------------

test('GET 网络失败自动切备用入口重试 1 次成功，URL 为备用 origin', async () => {
  const { client, mock } = clientWith(async call => {
    if (call.origin === PRIMARY) throw new TypeError('dns fail');
    return jsonResp(200, { ok: true, latest: { code: 20 } });
  });
  const r = await client.getConfig();
  assert.equal(r.ok, true);
  assert.equal(mock.calls.length, 2);
  assert.equal(mock.calls[0].url, PRIMARY + '/v1/config');
  assert.equal(mock.calls[1].url, BACKUP + '/v1/config');
});

test('GET 两个入口都网络失败只各试 1 次，返回 ERR.NETWORK，不悬挂', async () => {
  const { client, mock } = clientWith(async () => { throw new TypeError('all down'); });
  const r = await client.getConfig();
  assert.equal(r.ok, false);
  assert.equal(r.kind, ERR.NETWORK);
  assert.equal(mock.calls.length, 2);
});

test('GET 收到 HTTP 500/403 属于服务端响应，不换备用入口重发', async () => {
  const { client, mock } = clientWith(async () => jsonResp(500, { ok: false, msg: 'boom' }));
  const r = await client.getConfig();
  assert.equal(r.ok, false);
  assert.equal(r.http, 500);
  assert.equal(mock.calls.length, 1);
});

test('POST 网络超时绝不自动换备用入口重发，返回 timeout + indeterminate + 待确认提示', async () => {
  const { client, mock } = clientWith((call) => new Promise((resolve, reject) => {
    call.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  }), { timeoutMs: 40 });
  const r = await client.submitFeedback({ content: '测试超时留言', contact: 'q' });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'timeout');
  assert.equal(r.kind, ERR.TIMEOUT);
  assert.equal(r.indeterminate, true);
  assert.ok(r.message.includes('结果待确认，请刷新查看'));
  assert.ok(r.message.includes('请刷新查看'));
  assert.equal(mock.calls.length, 1, 'POST 超时只发 1 次，未切换入口');
  assert.equal(mock.calls[0].origin, PRIMARY);
});

test('POST 普通网络抛错默认也只发 1 次，返回 network 且不误称简单失败请重试', async () => {
  const { client, mock } = clientWith(async () => { throw new TypeError('socket hang up'); });
  const r = await client.submitFeedback({ content: '断网留言' });
  assert.equal(r.ok, false);
  assert.equal(r.kind, ERR.NETWORK);
  assert.equal(r.indeterminate, true);
  assert.equal(mock.calls.length, 1);
  assert.equal(mock.calls[0].url, PRIMARY + '/v1/feedback');
});

test('POST 显式 idempotentRetry:true + reqId 才允许换备用入口重试，并带同一 reqId', async () => {
  const { client, mock } = clientWith(async call => {
    if (call.origin === PRIMARY) throw new TypeError('first net fail');
    return jsonResp(200, { ok: true, k: 'f123456' });
  });
  const r = await client.submitFeedback({ content: '幂等重试' }, { idempotentRetry: true, reqId: 'req-fixed-1' });
  assert.equal(r.ok, true);
  assert.equal(mock.calls.length, 2);
  assert.equal(mock.calls[1].origin, BACKUP);
  assert.equal(mock.calls[0].body.reqId, 'req-fixed-1');
  assert.equal(mock.calls[1].body.reqId, 'req-fixed-1');
  assert.equal(mock.calls[1].headers['Idempotency-Key'], 'req-fixed-1');
});

test('POST 只有 idempotentRetry:true 但没有 reqId 时不跨入口重试', async () => {
  const { client, mock } = clientWith(async () => { throw new TypeError('net err'); });
  const r = await client.check({ id: '1' }, { idempotentRetry: true });
  assert.equal(r.ok, false);
  assert.equal(mock.calls.length, 1);
});

test('activate 默认只发 1 次；显式 idempotentRetry:true 时自动补 reqId 并可安全换入口重试', async () => {
  const noRetry = clientWith(async () => { throw new TypeError('down'); });
  await noRetry.client.activate({ id: '20240001', fp: 'fp1' });
  assert.equal(noRetry.mock.calls.length, 1);

  const yesRetry = clientWith(async call => {
    if (call.origin === PRIMARY) throw new TypeError('down');
    return jsonResp(200, { ok: true, ticket: 't1' });
  });
  const r = await yesRetry.client.activate({ id: '20240001', fp: 'fp1' }, { idempotentRetry: true });
  assert.equal(r.ok, true);
  assert.equal(yesRetry.mock.calls.length, 2);
  assert.ok(yesRetry.mock.calls[1].body.reqId);
  assert.equal(yesRetry.mock.calls[1].headers['Idempotency-Key'], yesRetry.mock.calls[1].body.reqId);
});

test('超时后底层 fetch 忽略 signal 且永不 settle 也不悬挂，timer 全部清理', async () => {
  const origSet = globalThis.setTimeout;
  const origClear = globalThis.clearTimeout;
  const pending = new Set();
  globalThis.setTimeout = function (fn, ms, ...args) {
    const id = origSet(fn, ms, ...args);
    pending.add(id);
    return id;
  };
  globalThis.clearTimeout = function (id) {
    pending.delete(id);
    return origClear(id);
  };
  try {
    const { client } = clientWith(() => new Promise(() => {}), { timeoutMs: 30 });
    const start = Date.now();
    const r = await client.submitFeedback({ content: '永不返回的请求' });
    assert.equal(r.kind, ERR.TIMEOUT);
    assert.equal(r.indeterminate, true);
    assert.ok(Date.now() - start < 1000);
    assert.equal(pending.size, 0, '超时结束后不应残留未清理 timer');
  } finally {
    globalThis.setTimeout = origSet;
    globalThis.clearTimeout = origClear;
  }
});

test('abort 触发时底层 signal.aborted 变为 true', async () => {
  let capturedSignal = null;
  const { client } = clientWith((call) => {
    capturedSignal = call.signal;
    return new Promise((resolve, reject) => {
      call.signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
  }, { timeoutMs: 25 });
  const r = await client.getConfig();
  assert.equal(r.kind, ERR.TIMEOUT);
  assert.equal(capturedSignal.aborted, true);
});

// ---------------- 429 与业务状态码 ----------------

test('429 返回 ERR.RATE_LIMIT，解析 Retry-After 秒数并带 retryAfterMs', async () => {
  const { client } = clientWith(async () => jsonResp(429, { ok: false, msg: '限流' }, { 'Retry-After': '3' }));
  const r = await client.getConfig();
  assert.equal(r.ok, false);
  assert.equal(r.kind, ERR.RATE_LIMIT);
  assert.equal(r.retryAfterMs, 3000);
  assert.equal(r.http, 429);
});

test('429 无 Retry-After 头时给出指数退避 retryAfterMs 建议', async () => {
  const { client } = clientWith(async () => jsonResp(429, { ok: false }));
  const r1 = await client.getConfig();
  const r2 = await client.getConfig();
  assert.equal(r1.kind, ERR.RATE_LIMIT);
  assert.equal(r1.retryAfterMs, 1000);
  assert.equal(r2.retryAfterMs, 2000);
});

test('403 管理权限不足返回 ERR.AUTH，不换 origin 重发', async () => {
  const { client, mock } = clientWith(async () => jsonResp(403, { ok: false, msg: 'need release scope' }));
  await client.adminLogin('k');
  // 重新覆盖 mock 返回 403
  mock.calls.length = 0;
  const r = await client.adminPost('/v1/admin/config', { latest: { version: '2.0.0' } });
  // 上面 mock handler 固定返回 403，login 也是 403
  assert.equal(r.ok, false);
  assert.equal(r.kind, ERR.AUTH);
  assert.equal(r.http, 403);
});

// ---------------- submitFeedback 防重与字段 ----------------

test('submitFeedback: 自动 reqId 放入 body.reqId 和 Idempotency-Key 头，兼容 content/text', async () => {
  const { client, mock } = clientWith(async () => jsonResp(200, { ok: true, k: 'fabcdef1' }));
  const r = await client.submitFeedback({ content: '你好呀', contact: '10086', kind: 'bug' });
  assert.equal(r.ok, true);
  const c = mock.calls[0];
  assert.equal(c.method, 'POST');
  assert.equal(c.pathname, '/v1/feedback');
  assert.ok(c.body.reqId && typeof c.body.reqId === 'string');
  assert.equal(c.headers['Idempotency-Key'], c.body.reqId);
  assert.equal(c.body.content, '你好呀');
  assert.equal(c.body.text, '你好呀');
  assert.equal(c.body.kind, 'bug');
  assert.equal(c.headers['Authorization'], undefined, '公开接口绝不携带 admin token');
  assert.equal(c.headers['x-admin-key'], undefined);

  // 连续两次生成不同 reqId；显式传入则复用
  await client.submitFeedback({ content: '第二条' });
  assert.notEqual(mock.calls[1].body.reqId, mock.calls[0].body.reqId);
  await client.submitFeedback({ content: '指定' }, { reqId: 'custom-req-9' });
  assert.equal(mock.calls[2].body.reqId, 'custom-req-9');
  assert.equal(mock.calls[2].headers['Idempotency-Key'], 'custom-req-9');
});

// ---------------- 公开留言与配置入口 ----------------

test('getFeedbackList 传 limit/offset 并解析分页字段', async () => {
  const { client, mock } = clientWith(async () => jsonResp(200, {
    ok: true, rows: [{ k: 'f1', reply: '已回复' }], total: 12, offset: 10, hasMore: false,
  }));
  const r = await client.getFeedbackList({ limit: 5, offset: 10 });
  assert.equal(r.ok, true);
  assert.equal(mock.calls[0].pathname, '/v1/feedback');
  assert.equal(mock.calls[0].search.get('limit'), '5');
  assert.equal(mock.calls[0].search.get('offset'), '10');
  assert.equal(r.total, 12);
  assert.equal(r.hasMore, false);
});

test('getConfig 支持指定 base 参数并去掉尾部斜杠', async () => {
  const { client, mock } = clientWith(async () => jsonResp(200, { ok: true, min: { code: 1 } }));
  await client.getConfig({ base: 'https://custom.example.com/' });
  assert.equal(mock.calls[0].url, 'https://custom.example.com/v1/config');
});

// ---------------- 管理登录、token 内存隔离与权限 ----------------

test('adminLogin 只把 adminKey 发给 /v1/admin/login，token 存闭包且后续 adminGet 带 Bearer', async () => {
  const localStoreDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() { throw new Error('禁止访问 localStorage'); },
  });
  try {
    const { client, mock } = clientWith(async call => {
      if (call.pathname === '/v1/admin/login') {
        return jsonResp(200, { ok: true, token: 'tok-secret-123', scope: 'release,feedback', exp: 1900000000 });
      }
      return jsonResp(200, { ok: true, rows: [] });
    });
    assert.equal(client.getAdminToken(), '');
    const lr = await client.adminLogin('MASTER_ADMIN_KEY');
    assert.equal(lr.ok, true);
    assert.equal(lr.token, 'tok-secret-123');
    assert.equal(client.getAdminToken(), 'tok-secret-123');
    assert.equal(client.hasAdminScope('release'), true);

    // adminKey 绝不出现于非登录请求的 headers/body/url
    const loginCall = mock.calls[0];
    assert.equal(loginCall.pathname, '/v1/admin/login');
    assert.ok(loginCall.body.adminKey === 'MASTER_ADMIN_KEY' || loginCall.headers['x-admin-key'] === 'MASTER_ADMIN_KEY');

    await client.adminGet('/v1/admin/audit', { query: { page: 2, size: 10 } });
    const g = mock.calls[1];
    assert.equal(g.method, 'GET');
    assert.equal(g.search.get('page'), '2');
    assert.equal(g.headers['Authorization'], 'Bearer tok-secret-123');
    assert.equal(g.headers['x-admin-key'], undefined);
    assert.ok(!JSON.stringify(g).includes('MASTER_ADMIN_KEY'));

    // 非管理接口绝不带 token 或 adminKey
    await client.getConfig();
    await client.submitFeedback({ content: '公开留言' });
    assert.equal(mock.calls[2].headers['Authorization'], undefined);
    assert.equal(mock.calls[3].headers['Authorization'], undefined);
    assert.ok(!JSON.stringify(mock.calls[3]).includes('tok-secret-123'));

    client.clearAdmin();
    assert.equal(client.getAdminToken(), '');
    assert.equal(client.getAdminSession(), null);
  } finally {
    if (localStoreDescriptor) Object.defineProperty(globalThis, 'localStorage', localStoreDescriptor);
    else delete globalThis.localStorage;
  }
});

test('adminLogin 失败不保存 token，也不残留旧 token', async () => {
  let first = true;
  const { client } = clientWith(async () => {
    if (first) { first = false; return jsonResp(200, { ok: true, token: 't1', scope: 'all' }); }
    return jsonResp(401, { ok: false, msg: '口令错误' });
  });
  await client.adminLogin('good');
  assert.equal(client.getAdminToken(), 't1');
  const r2 = await client.adminLogin('bad');
  assert.equal(r2.ok, false);
  assert.equal(r2.http, 401);
  assert.equal(client.getAdminToken(), '');
});

test('adminPost / adminAction 自动带 opId 到 body 与 Idempotency-Key，并默认只发 1 次', async () => {
  const { client, mock } = clientWith(async call => {
    if (call.pathname === '/v1/admin/login') return jsonResp(200, { ok: true, token: 'tokA', scope: 'all', exp: 9999999999 });
    throw new TypeError('write net fail');
  });
  await client.adminLogin('key');
  mock.calls.length = 0;

  const r = await client.adminPost('/v1/admin/apkdel', { confirm: true }, { opId: 'op-del-1' });
  assert.equal(r.ok, false);
  assert.equal(r.indeterminate, true);
  assert.equal(mock.calls.length, 1);
  assert.equal(mock.calls[0].body.opId, 'op-del-1');
  assert.equal(mock.calls[0].headers['Idempotency-Key'], 'op-del-1');
  assert.equal(mock.calls[0].headers['Authorization'], 'Bearer tokA');

  mock.calls.length = 0;
  await client.adminAction('/v1/admin/grant', { ids: ['1'] });
  assert.ok(mock.calls[0].body.opId.startsWith('op_'));
  assert.equal(mock.calls[0].headers['Idempotency-Key'], mock.calls[0].body.opId);
});

test('adminGet 传入绝对 URL 也只保留路径，防 token 外泄到第三方 origin', async () => {
  const { client, mock } = clientWith(async call => {
    if (call.pathname === '/v1/admin/login') return jsonResp(200, { ok: true, token: 'tokX', scope: 'all' });
    return jsonResp(200, { ok: true });
  });
  await client.adminLogin('k');
  await client.adminGet('https://evil.example.com/v1/admin/list?a=1');
  const g = mock.calls[1];
  assert.equal(g.origin, PRIMARY);
  assert.equal(g.pathname, '/v1/admin/list');
  assert.equal(g.search.get('a'), '1');
});

// ---------------- 管理留言分页与合并去重 ----------------

test('adminListFeedback 传 offset/limit 与 Bearer，并规范化 total/hasMore', async () => {
  const { client, mock } = clientWith(async call => {
    if (call.pathname === '/v1/admin/login') return jsonResp(200, { ok: true, token: 'tPage', scope: 'all' });
    return jsonResp(200, { ok: true, rows: [{ k: 'f41' }], total: 100, offset: 40, truncated: true });
  });
  await client.adminLogin('k');
  const r = await client.adminListFeedback({ offset: 40, limit: 40 });
  assert.equal(r.rows.length, 1);
  assert.equal(r.total, 100);
  assert.equal(r.hasMore, true);
  assert.equal(mock.calls[1].search.get('offset'), '40');
  assert.equal(mock.calls[1].search.get('limit'), '40');
  assert.equal(mock.calls[1].headers['Authorization'], 'Bearer tPage');
});

test('adminListAllFeedback 3 页正确合并、按 k 去重并返回 complete/pagesFetched/total', async () => {
  // 共 95 条，第 1 页 40 条(0..39)，第 2 页 40 条(38..77 有重叠)，第 3 页 17 条(78..94)
  const all = Array.from({ length: 95 }, (_, i) => ({ k: `f${i}`, text: `msg-${i}` }));
  const { client, mock } = clientWith(async call => {
    if (call.pathname === '/v1/admin/login') return jsonResp(200, { ok: true, token: 'tAll', scope: 'all' });
    const off = Number(call.search.get('offset'));
    const lim = Number(call.search.get('limit'));
    const rows = all.slice(off, off + lim);
    return jsonResp(200, {
      ok: true, rows, total: 95, offset: off,
      truncated: off + rows.length < 95,
      hasMore: off + rows.length < 95,
    });
  });
  await client.adminLogin('k');
  const r = await client.adminListAllFeedback({ limit: 40 });
  assert.equal(r.ok, true);
  assert.equal(r.pagesFetched, 3);
  assert.equal(r.complete, true);
  assert.equal(r.total, 95);
  assert.equal(r.items.length, 95);
  assert.equal(new Set(r.items.map(x => x.k)).size, 95, '重叠条目必须去重');
  assert.equal(mock.calls.filter(c => c.pathname === '/v1/admin/feedback').length, 3);
});

test('adminListAllFeedback 中途一页失败返回 complete:false 并保留已拉条目', async () => {
  let fbCalls = 0;
  const { client } = clientWith(async call => {
    if (call.pathname === '/v1/admin/login') return jsonResp(200, { ok: true, token: 'tP', scope: 'all' });
    fbCalls++;
    if (fbCalls === 1) return jsonResp(200, { ok: true, rows: [{ k: 'a' }, { k: 'b' }], total: 10, offset: 0, hasMore: true });
    return jsonResp(500, { ok: false, msg: 'server err' });
  });
  await client.adminLogin('k');
  const r = await client.adminListAllFeedback({ limit: 2 });
  assert.equal(r.ok, false);
  assert.equal(r.complete, false);
  assert.equal(r.pagesFetched, 1);
  assert.equal(r.items.length, 2);
  assert.equal(fbCalls, 2, 'HTTP 500 不换 origin 重试');
});

test('adminListAllFeedback 支持 maxPages 上限，未拉完标 complete:false', async () => {
  const { client } = clientWith(async call => {
    if (call.pathname === '/v1/admin/login') return jsonResp(200, { ok: true, token: 'tM', scope: 'all' });
    const off = Number(call.search.get('offset'));
    return jsonResp(200, {
      ok: true, rows: [{ k: 'k' + off }, { k: 'k' + (off + 1) }], total: 100, offset: off, hasMore: true,
    });
  });
  await client.adminLogin('k');
  const r = await client.adminListAllFeedback({ limit: 2, maxPages: 3 });
  assert.equal(r.pagesFetched, 3);
  assert.equal(r.complete, false);
  assert.equal(r.items.length, 6);
});

// ---------------- 管理预演接口联动 ----------------

test('client.previewVersionCheck 调 /v1/admin/versioncheck 并返回安全预演模型', async () => {
  const { client, mock } = clientWith(async call => {
    if (call.pathname === '/v1/admin/login') return jsonResp(200, { ok: true, token: 'tV', scope: 'all' });
    return jsonResp(200, {
      ok: true, checked: 40, total: 200, truncated: true, blocked: [], unknown: [],
    });
  });
  await client.adminLogin('k');
  const m = await client.previewVersionCheck({ minCode: 50, minVersion: '' });
  assert.equal(mock.calls[1].pathname, '/v1/admin/versioncheck');
  assert.equal(mock.calls[1].body.minCode, 50);
  assert.equal(mock.calls[1].body.opId !== undefined, true);
  assert.ok(['warn', 'partial'].includes(m.verdictTone));
  assert.ok(m.message.includes('仅检查 40/200 台，仍有未知'));
  assert.ok(!JSON.stringify(m).includes('安全'));
});

// ---------------- 行为交叉补充：GET 超时切换、错误 JSON 结构 ----------------

test('GET 超时（AbortError）同样切备用入口成功，POST 业务 ok:false 保留 reason', async () => {
  const { client } = clientWith(async call => {
    if (call.pathname === '/v1/config') {
      if (call.origin === PRIMARY) {
        return new Promise((resolve, reject) => {
          call.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
      }
      return jsonResp(200, { ok: true, latest: { code: 9 } });
    }
    return jsonResp(200, { ok: false, reason: 'not_granted', msg: '未开通' });
  }, { timeoutMs: 40 });

  const cfg = await client.getConfig();
  assert.equal(cfg.ok, true);
  assert.equal(cfg.latest.code, 9);

  const act = await client.activate({ id: '20240001', fp: 'x' });
  assert.equal(act.ok, false);
  assert.equal(act.reason, 'not_granted');
  assert.equal(act.msg, '未开通');
});

test('响应非 JSON 返回 ERR.STRUCTURE，不抛未捕获异常', async () => {
  const { client } = clientWith(async () => ({
    status: 200, ok: true,
    async text() { return '<html>bad gateway</html>'; },
  }));
  const r = await client.getConfig();
  assert.equal(r.ok, false);
  assert.equal(r.kind, ERR.STRUCTURE);
});
