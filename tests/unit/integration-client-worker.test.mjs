import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../server/worker.js';
import { createApiClient, decideClientUpdate } from '../../web/src/api/client.js';
import { createAuthFlow } from '../../web/src/ui/auth-flow.js';
import { needUpgrade } from '../../web/src/services/update.js';
import { createEventBus } from '../../web/src/core/bus.js';

class KV {
  constructor() { this.data = new Map(); this.meta = new Map(); }
  async get(k) { return this.data.get(k) ?? null; }
  async put(k, v, o = {}) { this.data.set(k, typeof v === 'string' ? v : v); this.meta.set(k, o.metadata); }
  async delete(k) { this.data.delete(k); }
  async list({ prefix = '', cursor = 0, limit = 1000 } = {}) {
    const names = [...this.data.keys()].filter(n => n.startsWith(prefix)).sort();
    const c = Number(cursor) || 0, end = c + limit;
    return { keys: names.slice(c, end).map(name => ({ name, metadata: this.meta.get(name) })), cursor: String(end), list_complete: end >= names.length };
  }
}

function makeEnv() {
  const kv = new KV();
  const cache = new Map();
  globalThis.caches = { default: { match: k => cache.get(k.url)?.clone(), put: (k, r) => cache.set(k.url, r.clone()) } };
  const env = { AUTH: kv, ADMIN_KEY: 'unit-admin-' + '9f3a7c2e5b1d8046', SIGN_KEY: 'unit-sign-' + '7d2b9f4e1c6a8305', SECRET: 'unit-secret-' + '4c8e1a6f9b2d7035' };
  let ipSeq = 0;
  const fetchImpl = async (url, init = {}) => {
    const headers = { 'cf-connecting-ip': `192.0.2.${++ipSeq % 200}`, ...(init.headers || {}) };
    return worker.fetch(new Request(url, { ...init, headers }), env, { waitUntil() {}, passThroughOnException() {} });
  };
  const httpJson = async ({ url, method = 'GET', headers = {}, body }) => {
    const res = await fetchImpl(url, { method, headers, body });
    return { status: res.status, code: res.status, body: await res.text() };
  };
  return { kv, env, fetchImpl, httpJson, base: 'https://www.xxmuhelper.top' };
}

function memoryBridge() {
  const m = new Map();
  return {
    map: m,
    getPref(k) { return m.get(k) ?? ''; },
    setPref(k, v) { m.set(k, String(v)); },
    removePref(k) { m.delete(k); },
    call(name, ...args) { if (name === 'signOutSession') return JSON.stringify({ ok: true }); return ''; },
  };
}

test('集成：apiClient adminLogin -> Bearer 请求管理分页路由可用', async () => {
  const { fetchImpl, base } = makeEnv();
  const api = createApiClient({ baseUrls: [base], fetchImpl });
  const login = await api.adminLogin('unit-admin-9f3a7c2e5b1d8046');
  assert.equal(login.ok, true, JSON.stringify(login));
  assert.ok(api.getAdminToken(), '应拿到内存 token');
  const res = await api.adminListFeedback({ offset: 0, limit: 10 });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(typeof res.total, 'number');
});

test('集成：authFlow adminLogin(password) 能登录管理会话并拿到 Bearer 头', async () => {
  const { httpJson } = makeEnv();
  const bus = createEventBus();
  const bridge = memoryBridge();
  const flow = createAuthFlow({
    bridge, bus, httpJson,
    storage: { readRaw: k => bridge.getPref('xxmu_' + k) || null, write: (k, v) => { bridge.setPref('xxmu_' + k, JSON.stringify(v)); return { ok: true }; } },
    account: { setUser() {}, markStatus() {} },
    baseUrl: 'https://www.xxmuhelper.top',
  });
  const r = await flow.adminLogin({ password: 'unit-admin-9f3a7c2e5b1d8046' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(flow.isAdmin(), true);
  const hdr = flow.getAdminAuthHeader();
  const key = Object.keys(hdr)[0];
  assert.match(hdr[key], /^Bearer /);
});

test('集成：authFlow 本地登记 + 强制复核走真实 Worker 票据流程', async () => {
  const { httpJson } = makeEnv();
  const bus = createEventBus();
  const bridge = memoryBridge();
  const storage = {
    readRaw: k => bridge.getPref('xxmu_' + k) || null,
    write: (k, v) => { bridge.setPref('xxmu_' + k, JSON.stringify(v)); return { ok: true }; },
    remove: k => bridge.removePref('xxmu_' + k),
  };
  let marked = '';
  const flow = createAuthFlow({
    bridge, bus, httpJson, storage,
    account: { setUser() {}, markStatus(s) { marked = s; } },
    baseUrl: 'https://www.xxmuhelper.top',
  });
  const reg = await flow.registerLocal('20990000001', { fp: 'integration-fp-001' });
  assert.equal(reg.ok, true, JSON.stringify(reg));
  const recheck = await flow.recheck({ force: true });
  assert.equal(recheck.ok, true, JSON.stringify(recheck));
  assert.notEqual(marked, 'rejected');
});

test('集成：留言带 reqId 重复提交在服务端只落一条', async () => {
  const { fetchImpl, base } = makeEnv();
  const api = createApiClient({ baseUrls: [base], fetchImpl });
  const r1 = await api.submitFeedback({ content: '第一条测试留言', contact: '' }, { reqId: 'dedup-1' });
  const r2 = await api.submitFeedback({ content: '第一条测试留言', contact: '' }, { reqId: 'dedup-1' });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(r2.ok, true, JSON.stringify(r2));
  const login = await api.adminLogin('unit-admin-9f3a7c2e5b1d8046');
  assert.equal(login.ok, true);
  const all = await api.adminListAllFeedback({ limit: 10 });
  const count = (all.items || []).filter(x => String(x.content || x.text || '').includes('第一条测试留言')).length;
  assert.equal(count, 1, `期望同 reqId 只存 1 条，实际 ${count}`);
});

test('集成：三处强更判据在 enforceVer=false 时都不强制', () => {
  const cfg = { enforceVer: false, min: { code: 99999, version: '99.0.0' }, latest: { version: '2.24.0', code: 22400, sha256: 'a'.repeat(64), url: 'https://www.xxmuhelper.top/v1/apk' } };
  const d = decideClientUpdate(cfg, { code: 22310, version: '2.23.1' });
  assert.equal(d.force, false);
  const nu = needUpgrade(cfg, 22310, '2.23.1');
  const isForce = typeof nu === 'boolean' ? nu : !!(nu && (nu.force || nu.type === 'force'));
  assert.equal(isForce, false);
});
