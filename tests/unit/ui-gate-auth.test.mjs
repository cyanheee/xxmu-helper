import test from 'node:test';
import assert from 'node:assert/strict';

test('退出和换号检查原生业务失败',()=>{
  const {flow,rawHost}=makeHarness();
  for(const value of [{ok:false},'{"ok":false}']) {
    rawHost.signOutSession=()=>value;
    for(const r of [flow.signOut(),flow.reRegister({newId:'20990000002'})]) {
      assert.deepEqual([r.ok,r.partial,r.clearedSession,r.detail.ok],[false,true,false,false]);
    }
  }
});
test('清空按请求号等待、并发复用、双通道去重、失败与超时',async()=>{
  const {flow,rawHost,bus}=makeHarness({wipeTimeoutMs:30});
  let calls=0;
  rawHost.wipeAllLocalData=()=>JSON.stringify({pending:true,requestId:++calls});
  const run=()=>flow.wipeAllData({confirm:true});
  const started=[];
  bus.on('native:wipe-start',e=>started.push(e.requestId));
  const first=run();
  assert.ok(first instanceof Promise);
  assert.equal(first,run());
  assert.deepEqual(started,[1]);
  assert.equal(calls,1);
  assert.equal(flow.handleWipeResult({requestId:0,ok:true}),false);
  bus.emit('native:wipe-result',{requestId:1,ok:false});
  assert.equal(flow.handleWipeResult({requestId:1,ok:true}),false);
  const failure=await first;
  assert.equal(failure.ok,false);
  assert.equal(failure.result.ok,false);
  const second=run();
  assert.ok(flow.handleWipeResult('{"requestId":2,"ok":true}'));
  assert.ok((await second).ok);
  assert.deepEqual(await run(),{ok:false,timeout:true,requestId:3});
});
test('登录四态仅核对本人后同步，升级重建会话并复核',async()=>{
  const id='20990000001',h=makeHarness(),f=h.flow;
  await f.registerLocal(id);
  let count=0;
  h.bus.on('sync:request',()=>count++);
  assert.ok(f.loginWithSchoolResult(false,id).cancelled);
  assert.ok(f.loginWithSchoolResult('unverified').retry);
  assert.equal(f.loginWithSchoolResult({status:'SESSION_OK',account:id}).status,'session_ok_pending_owner');
  assert.equal(f.getState().id,id);
  assert.ok(f.getState().ticket);
  assert.equal(count,0);
  for(const input of [true,'ACCOUNT_CONFIRMED',{ok:true,account:id}]) assert.ok(f.loginWithSchoolResult(input,id).verified);
  assert.equal(count,3);
  const upgraded=createAuthFlow({...h,ver:'3.1',httpJson:async()=>({ok:false,too_old:'false',reason:'device_limit'})});
  assert.equal(h.storage.read(AUTH_STORAGE_KEY).value.schoolOwner,id);
  assert.equal((await upgraded.recheck()).reason,'device_limit');
});
test('知到空课表会话有效，业务失败和超时可重试',async()=>{
  const {flow}=makeHarness({verifyTimeoutMs:10});
  const check=value=>flow.loginWithSchoolResult('unverified',{platform:'zhs',verifyPlatformSession:()=>value});
  assert.ok((await check({code:200,result:{courseOpenDtos:[]}})).verified);
  for (const r of [{code:401,courseOpenDtos:[]},{code:200}]) assert.equal((await check(r)).reason,'business');
  assert.equal((await check(new Promise(()=>{}))).reason,'timeout');
});
test('短信原生待授权后可重试，同步失败不缓存',async()=>{
  let calls=0;
  const g=createGateFlow({storage:new Map(),bridge:{readPickupSms:()=>++calls===1?'{"needPerm":true}':'{"pending":true}'}});
  const confirm=()=>g.requestOptionalPermission('sms',{confirmed:true});
  g.requestOptionalPermission('sms');
  assert.ok((await confirm()).requested);
  assert.ok((await confirm()).granted);
  assert.equal(calls,2);
  let retries=0;
  const gate=createGateFlow({storage:new Map()});
  gate.setPermissionRequester(()=>++retries===2);
  gate.requestOptionalPermission('sms');
  for(const expected of [false,true]) assert.equal((await gate.requestOptionalPermission('sms',{confirmed:true})).granted,expected);
  assert.equal(retries,2);
});
test('政策写失败和回读丢失均拒绝通过',()=>{
  for(const ok of [false,true]) {
    const gate=createGateFlow({storage:{write:()=>({ok}),read:(_,d)=>d}});
    assert.equal(gate.acceptPolicy().ok,false);
  }
});

import { createEventBus, TOPICS } from '../../web/src/core/bus.js';
import { createHostBridge } from '../../web/src/platform/host.js';
import { createStorage } from '../../web/src/platform/storage.js';
import { createAccountModel } from '../../web/src/state/account.js';
import { createManualClock } from '../../web/src/core/clock.js';

import {
  createAuthFlow, AUTH_STORAGE_KEY, AUTH_STATUS,
} from '../../web/src/ui/auth-flow.js';
import {
  PRIVACY_POLICY_VERSION, getPrivacyPolicySections,
  renderPrivacyPolicyHtml, renderPrivacyPolicyText,
  validatePrivacyPolicy, checkPrivacyPolicy,
} from '../../web/src/ui/privacy-policy.js';
import {
  createGateFlow, GATE_STEPS, buildPermissionRationale,
} from '../../web/src/ui/gate-flow.js';

function makeHarness({ httpHandler, timeoutMs = 200, ...extra } = {}) {
  const hostMap = new Map();
  const setPrefCalls = [];
  const removedPrefCalls = [];
  const bridgeCalls = {
    signOutSession: 0,
    clearCookieForDomain: [],
    clearCookies: 0,
    wipeAllLocalData: [],
  };

  const rawHost = {
    getPref(k) { return hostMap.get(k) ?? ''; },
    setPref(k, v) { setPrefCalls.push([k, String(v)]); hostMap.set(k, String(v)); return true; },
    removePref(k) { removedPrefCalls.push(k); hostMap.delete(k); return true; },
    signOutSession() {
      bridgeCalls.signOutSession++;
      for (const k of ['xxmu_ticket', 'xxmu_ticket_exp', 'xxmu_last_check']) hostMap.delete(k);
      return JSON.stringify({ ok: true });
    },
    clearCookieForDomain(d) { bridgeCalls.clearCookieForDomain.push(d); return true; },
    clearCookies() { bridgeCalls.clearCookies++; return true; },
    wipeAllLocalData(optsJson) {
      const o = JSON.parse(optsJson);
      bridgeCalls.wipeAllLocalData.push(o);
      return JSON.stringify({ ok: true });
    },
  };

  const bridge = createHostBridge(rawHost);
  const storage = createStorage({ bridge });
  const bus = createEventBus();
  const account = createAccountModel({ storage, bus });
  const clock = createManualClock(1700000000000);

  const httpCalls = [];
  const httpJson = async (req) => {
    httpCalls.push({ ...req, headers: { ...req.headers }, body: req.body });
    if (typeof httpHandler === 'function') return httpHandler(req, httpCalls.length);
    return { ok: true, ticket: 'ticket-' + httpCalls.length, exp: Math.floor(clock.nowMs() / 1000) + 86400 };
  };

  const flow = createAuthFlow({
    bridge, storage, bus, account, httpJson, clock, timeoutMs,
    baseUrl: 'https://api.example.test',
    ver: '3.0.0',
    ...extra,
  });

  return {
    flow, bridge, rawHost, storage, bus, account, clock,
    hostMap, setPrefCalls, removedPrefCalls, bridgeCalls, httpCalls,
    makeFlow: (opts = {}) => {
      const { httpHandler: customHandler, ...restOpts } = opts;
      const reqFn = customHandler
        ? (async (req) => { httpCalls.push({ ...req, headers: { ...req.headers } }); return customHandler(req, httpCalls.length); })
        : httpJson;
      return createAuthFlow({
        bridge, storage, bus, account, httpJson: reqFn, clock, timeoutMs,
        baseUrl: 'https://api.example.test', ver: '3.0.0', ...restOpts,
      });
    },
  };
}

// ---------------- auth-flow 状态机与 B8 / A5 ----------------

test('1. 学号格式校验：非 6~20 位数字拒绝且不发起请求', async () => {
  const h = makeHarness();
  for (const bad of ['', '12345', 'abc123456', '123456789012345678901', '2026 001']) {
    const r = await h.flow.registerLocal(bad);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'bad_id');
  }
  assert.equal(h.httpCalls.length, 0);
  assert.equal(h.flow.getStatus(), AUTH_STATUS.ANONYMOUS);
});

test('2. registerLocal 先 pending 再联网激活，票据与状态一次性原子写入', async () => {
  const h = makeHarness();
  let seenStatusDuringHttp = '';
  const flow = h.makeFlow({
    httpHandler: () => {
      seenStatusDuringHttp = flow.getStatus();
      return { ok: true, ticket: 'TK_123', exp: 1700086400 };
    },
  });
  const r = await flow.registerLocal('20990009011', { fp: 'fp-fixed-1' });
  assert.equal(seenStatusDuringHttp, AUTH_STATUS.PENDING);
  assert.equal(r.ok, true);
  assert.equal(flow.getStatus(), AUTH_STATUS.VERIFIED);
  assert.equal(h.httpCalls.length, 1);
  assert.equal(h.httpCalls[0].method, 'POST');
  assert.equal(h.httpCalls[0].url, 'https://api.example.test/v1/activate');
  const body = JSON.parse(h.httpCalls[0].body);
  assert.equal(body.id, '20990009011');
  assert.equal(body.fp, 'fp-fixed-1');
  assert.equal(body.ver, '3.0.0');
  // 原子状态键一次包含 ticket/exp/status/id
  const persisted = h.storage.read(AUTH_STORAGE_KEY).value;
  assert.equal(persisted.ticket, 'TK_123');
  assert.equal(persisted.status, 'verified');
  assert.equal(persisted.id, '20990009011');
  assert.equal(persisted.exp, 1700086400);
});

test('3. B8 离线首次登记进入 offline_local，提示未联网核验并保留重试计划', async () => {
  const h = makeHarness({ httpHandler: () => { throw new Error('ERR:Timeout:connect'); } });
  const r = await h.flow.registerLocal('20990009011');
  assert.equal(r.ok, false);
  assert.equal(r.offline, true);
  assert.equal(h.flow.getStatus(), AUTH_STATUS.OFFLINE_LOCAL);
  assert.match(r.msg, /未联网核验/);
  assert.match(r.msg, /联网后会自动补登记/);
  assert.equal(h.flow.getState().denyReason, '');
  const plan = h.flow.getRetryPlan();
  assert.ok(plan && plan.active === true && plan.attempts >= 1 && plan.nextAt > h.clock.nowMs());
  assert.equal(h.flow.capabilities().onlineVerified, false);
  assert.equal(h.flow.capabilities().localReadOnly, true);
});

test('4. B8 核心回归：离线首次登记后 recheck({force:true}) 确实发起 HTTP 并成功补票', async () => {
  let offline = true;
  const h = makeHarness({
    httpHandler: (req) => {
      if (offline) throw new Error('ERR:NoHost:offline');
      return { ok: true, ticket: 'TK_AFTER_NET', exp: Math.floor(h.clock.nowMs() / 1000) + 3600 };
    },
  });
  await h.flow.registerLocal('20990009014');
  assert.equal(h.flow.getStatus(), AUTH_STATUS.OFFLINE_LOCAL);
  assert.ok(h.flow.getState().ticket === '', '离线首次登记尚无票据');
  const before = h.httpCalls.length;
  offline = false;
  const r = await h.flow.recheck({ force: true });
  assert.equal(h.httpCalls.length, before + 1, '强制复核必须真实调用一次 httpJson（治 0 次请求 bug）');
  assert.equal(r.ok, true);
  assert.equal(h.flow.getStatus(), AUTH_STATUS.VERIFIED);
  assert.equal(h.flow.getState().ticket, 'TK_AFTER_NET');
  assert.equal(h.flow.getRetryPlan(), null);
});

test('5. 无 ticket 处于 pending/offline_local 时普通 recheck 也发请求（未被从未核验短路）', async () => {
  const h = makeHarness({ httpHandler: () => ({ ok: true, ticket: 'TK_P', exp: 1999999999 }) });
  await h.flow.registerLocal('20990009010'); // verified 并清了节流之外的 lastCheck
  // 手动抹掉本地 ticket 模拟 pending/离线态
  const st = h.flow.getState();
  h.storage.write(AUTH_STORAGE_KEY, { ...st, status: 'offline_local', ticket: '', exp: 0, lastCheck: 0 }, { force: true });
  const flow2 = h.makeFlow();
  assert.equal(flow2.getState().ticket, '');
  const before = h.httpCalls.length;
  await flow2.recheck({ force: false });
  assert.ok(h.httpCalls.length > before);
});

test('6. device_limit 拒绝后 status=denied、持久化 denyReason，不谎报 verified', async () => {
  const h = makeHarness({
    httpHandler: (req) => {
      if (req.url.endsWith('/v1/activate')) {
        return { ok: false, reason: 'device_limit', msg: '设备已满', devices: [{ tag: 'Pixel 7', last: 1700000000 }] };
      }
      return { ok: true, ticket: 'SHOULD_NOT', exp: 1999999999 };
    },
  });
  const r = await h.flow.registerLocal('20990009011');
  assert.equal(r.ok, false);
  assert.equal(h.flow.getStatus(), AUTH_STATUS.DENIED);
  assert.equal(h.flow.getState().denyReason, 'device_limit');
  assert.equal(h.flow.getState().denyKind, 'device');
  assert.equal(h.flow.getState().tooOld, false);
  assert.equal(h.flow.getState().ticket, '');
  assert.equal(h.flow.capabilities().onlineVerified, false);
  assert.equal(r.localReadOnly, true);
  // 持久化：重建实例仍读到 denied 与拒绝原因
  const flow2 = h.makeFlow();
  assert.equal(flow2.getStatus(), AUTH_STATUS.DENIED);
  assert.equal(flow2.getState().denyReason, 'device_limit');
});

test('7. 版本过低 too_old 与 bad_ticket+too_old(enforceVer) 与 device_limit 区分记录', async () => {
  const h1 = makeHarness({ httpHandler: () => ({ ok: false, reason: 'too_old', msg: '请升级 v3' }) });
  const r1 = await h1.flow.registerLocal('20990009011');
  assert.equal(r1.status, 'denied');
  assert.equal(r1.denyReason, 'too_old');
  assert.equal(r1.tooOld, true);
  assert.equal(r1.denyKind, 'version');
  assert.match(r1.msg, /更新|升级/);

  const h2 = makeHarness({
    httpHandler: (req) => req.url.endsWith('/v1/check')
      ? { ok: false, reason: 'bad_ticket', too_old: true, msg: '强制淘汰旧版' }
      : { ok: false, reason: 'bad_ticket', too_old: true, msg: '强制淘汰旧版' },
  });
  h2.storage.write(AUTH_STORAGE_KEY, {
    status: 'verified', id: '20990009011', fp: 'fp', ticket: 'old-tk', exp: 1999999999, lastCheck: 0,
  }, { force: true });
  const flow2 = h2.makeFlow();
  const r2 = await flow2.recheck({ force: true });
  assert.equal(r2.status, 'denied');
  assert.equal(r2.denyReason, 'too_old');
  assert.equal(r2.denyKind, 'version');
  assert.notEqual(flow2.getState().denyKind, 'device');
});

test('8. revoked 停用拒绝切到 denied 并记录原因，提示联系管理员', async () => {
  const h = makeHarness({
    httpHandler: (req) => req.url.endsWith('/v1/check')
      ? { ok: false, reason: 'revoked', msg: '该学号已被管理员停用' }
      : { ok: true, ticket: 't', exp: 1999999999 },
  });
  await h.flow.registerLocal('20990009011');
  assert.equal(h.flow.getStatus(), AUTH_STATUS.VERIFIED);
  const r = await h.flow.recheck({ force: true });
  assert.equal(r.ok, false);
  assert.equal(h.flow.getStatus(), AUTH_STATUS.DENIED);
  assert.equal(h.flow.getState().denyReason, 'revoked');
  assert.match(r.msg, /联系管理员/);
});

test('9. recheck 6 小时节流：非 force 节流不发请求，force:true 绕过节流发请求', async () => {
  const h = makeHarness();
  await h.flow.registerLocal('20990009011'); // 成功激活，lastCheck = now
  const afterReg = h.httpCalls.length;
  const r1 = await h.flow.recheck({ force: false });
  assert.equal(r1.throttled, true);
  assert.equal(h.httpCalls.length, afterReg);
  const r2 = await h.flow.recheck({ force: true });
  assert.equal(r2.ok, true);
  assert.equal(h.httpCalls.length, afterReg + 1);
  h.clock.advance(6 * 3600 * 1000 + 1000);
  await h.flow.recheck({ force: false });
  assert.equal(h.httpCalls.length, afterReg + 2, '超过 6 小时后非强制复核也会发请求');
});

test('10. recheck 网络超时进入 offline_local 并保留重试；已 verified 票据遇网络抖动不误封', async () => {
  let mode = 'ok';
  const h = makeHarness({
    timeoutMs: 40,
    httpHandler: () => {
      if (mode === 'timeout') return new Promise(() => {}); // 永不 resolve → 触发超时
      return { ok: true, ticket: 'TK_OK', exp: Math.floor(h.clock.nowMs() / 1000) + 86400 };
    },
  });
  await h.flow.registerLocal('20990009011');
  assert.equal(h.flow.getStatus(), AUTH_STATUS.VERIFIED);
  mode = 'timeout';
  const r1 = await h.flow.recheck({ force: true });
  assert.equal(r1.offline, true);
  assert.equal(h.flow.getStatus(), AUTH_STATUS.VERIFIED, '已有有效票据不因单次超时误封');
  assert.ok(h.flow.getRetryPlan().active);

  // pending 状态超时 → offline_local
  const h2 = makeHarness({ timeoutMs: 40, httpHandler: () => new Promise(() => {}) });
  const p = h2.flow.registerLocal('20990009012');
  const r2 = await h2.flow.recheck({ force: true });
  assert.equal(r2.status, 'offline_local');
  assert.ok(h2.flow.getRetryPlan().active);
  await p;
});

test('11. HTTP 429 限流与 500 服务端错误不被误判为账号封禁 denied', async () => {
  for (const badRes of [{ ok: false, reason: 'rate_limit', http: 429 }, { ok: false, http: 500, msg: 'server busy' }]) {
    const h = makeHarness({ httpHandler: () => badRes });
    const r = await h.flow.registerLocal('20990009011');
    assert.equal(h.flow.getStatus(), AUTH_STATUS.OFFLINE_LOCAL);
    assert.notEqual(h.flow.getState().denyReason, 'device_limit');
    assert.equal(r.offline, true);
  }
});

test('12. 已有 ticket 的 recheck 请求 /v1/check 并携带票据字段', async () => {
  const h = makeHarness();
  await h.flow.registerLocal('20990009011');
  await h.flow.recheck({ force: true });
  const last = h.httpCalls[h.httpCalls.length - 1];
  assert.ok(last.url.endsWith('/v1/check'));
  const body = JSON.parse(last.body);
  assert.equal(body.id, '20990009011');
  assert.ok(body.ticket);
  assert.ok(body.fp && body.ver);
});

test('13. 代次核对：reRegister 后旧 recheck 迟到回包不覆盖新账号状态', async () => {
  let releaseOld;
  let callIdx = 0;
  const h = makeHarness({
    httpHandler: (req) => {
      callIdx++;
      if (callIdx === 1) return { ok: true, ticket: 'TK_OLD', exp: 1999999999 };
      if (callIdx === 2) return new Promise((res) => { releaseOld = res; }); // 旧账号慢复核
      return { ok: true, ticket: 'TK_NEW', exp: 1999999999 };
    },
  });
  await h.flow.registerLocal('20990009007');
  const oldRecheck = h.flow.recheck({ force: true }); // 在途慢请求
  await new Promise(r => setTimeout(r, 10));
  const rr = h.flow.reRegister({ newId: '20990009008' });
  assert.equal(rr.ok, true);
  releaseOld({ ok: true, ticket: 'TK_LATE_OLD', exp: 1999999999 });
  const late = await oldRecheck;
  assert.equal(late.stale, true, '迟到旧响应被标记 stale 并丢弃');
  assert.equal(h.flow.getState().id, '20990009008');
  assert.equal(h.flow.getStatus(), AUTH_STATUS.PENDING);
  assert.equal(h.flow.getState().ticket, '', '旧票据绝不能写到新账号上');
});

test('14. 代次核对：连续两次 registerLocal，第一次迟到响应不覆盖第二次', async () => {
  let release1;
  let n = 0;
  const h = makeHarness({
    httpHandler: () => {
      n++;
      if (n === 1) return new Promise(r => { release1 = r; });
      return { ok: true, ticket: 'TK_SECOND', exp: 1999999999 };
    },
  });
  const p1 = h.flow.registerLocal('20990009007');
  await new Promise(r => setTimeout(r, 5));
  const p2 = h.flow.registerLocal('20990009008');
  const r2 = await p2;
  assert.equal(r2.ok, true);
  release1({ ok: true, ticket: 'TK_FIRST_LATE', exp: 1999999999 });
  const r1 = await p1;
  assert.equal(r1.stale, true);
  assert.equal(h.flow.getState().id, '20990009008');
  assert.equal(h.flow.getState().ticket, 'TK_SECOND');
});

test('15. A5 核心：reRegister 清票据/管理 token/教务域 Cookie 与核对键，但保留个人创作并标待确认', async () => {
  const h = makeHarness({
    httpHandler: (req) => req.url.endsWith('/v1/admin/login')
      ? { ok: true, token: 'ADM_TOK_1', scope: 'admin', exp: 1999999999 }
      : { ok: true, ticket: 'TK_1', exp: 1999999999 },
  });
  h.storage.write('todo', [{ id: 't1', text: '我的个人待办' }]);
  h.storage.write('grades', { gpa: 3.8 });
  h.storage.write('focus', { mins: 120 });
  h.storage.write('acct_kb', '20990009007'); // 旧核对记录
  await h.flow.registerLocal('20990009007');
  await h.flow.adminLogin({ password: 'SuperSecretAdmin!' });
  assert.equal(h.flow.isAdmin(), true);

  const acctEvents = [];
  h.bus.on(TOPICS.ACCOUNT_CHANGED, p => acctEvents.push(p));
  const r = h.flow.reRegister({ newId: '20990009008' });

  assert.equal(r.ok, true);
  assert.equal(h.bridgeCalls.signOutSession, 1, '调用原生 signOutSession');
  assert.equal(h.bridgeCalls.clearCookies, 0, '绝不调用全局 clearCookies');
  assert.ok(h.bridgeCalls.clearCookieForDomain.length > 0, '按域清除教务 Cookie');
  assert.ok(h.bridgeCalls.clearCookieForDomain.every(d => d.includes('xxmu')));
  assert.equal(h.flow.isAdmin(), false, '内存管理 token 已清空');
  assert.deepEqual(h.flow.getAdminAuthHeader(), {});
  assert.equal(h.flow.getState().ticket, '');
  assert.equal(h.storage.read('acct_kb').status, 'missing', '旧核对键已清');

  // 个人创作原样保留，并生成归属待确认标记
  assert.deepEqual(h.storage.read('todo').value, [{ id: 't1', text: '我的个人待办' }]);
  assert.deepEqual(h.storage.read('grades').value, { gpa: 3.8 });
  assert.deepEqual(h.storage.read('focus').value, { mins: 120 });
  const review = h.flow.getPersonalDataReview();
  assert.equal(review.pendingConfirm, true);
  assert.equal(review.previousId, '20990009007');
  assert.equal(review.nextId, '20990009008');

  assert.equal(h.account.get().user, '20990009008');
  assert.equal(h.account.get().status, 'pending');
  assert.ok(acctEvents.some(e => e.reason === 'reRegister' || e.user === '20990009008'));
});

test('16. reRegister 非法 newId 拒绝且不清理原会话', async () => {
  const h = makeHarness();
  await h.flow.registerLocal('20990009007');
  const r = h.flow.reRegister({ newId: 'abc' });
  assert.equal(r.ok, false);
  assert.equal(h.bridgeCalls.signOutSession, 0);
  assert.equal(h.flow.getState().id, '20990009007');
});

test('17. A3/C3 退出语义：signOut 只清票据保个人创作；wipeAllData 必须 confirm:true', async () => {
  const h = makeHarness();
  h.storage.write('todo', [1, 2, 3]);
  await h.flow.registerLocal('20990009007');
  const s = h.flow.signOut();
  assert.equal(s.personalDataKept, true);
  assert.equal(h.flow.getStatus(), AUTH_STATUS.ANONYMOUS);
  assert.deepEqual(h.storage.read('todo').value, [1, 2, 3]);
  assert.equal(h.bridgeCalls.clearCookies, 0);

  const noConfirm = h.flow.wipeAllData({ confirm: false });
  assert.equal(noConfirm.ok, false);
  assert.equal(h.bridgeCalls.wipeAllLocalData.length, 0);
  const yes = h.flow.wipeAllData({ confirm: true, includeExternal: true });
  assert.equal(yes.ok, true);
  assert.deepEqual(h.bridgeCalls.wipeAllLocalData[0], { confirm: true, includeExternal: true });
});

test('18. 教务登录 cancelled：不改号、不改状态、不发 HTTP 补报', async () => {
  const h = makeHarness();
  await h.flow.registerLocal('20990009007');
  const before = h.httpCalls.length;
  const stBefore = h.flow.getState();
  const r = h.flow.loginWithSchoolResult({ status: 'cancelled' });
  assert.equal(r.cancelled, true);
  assert.equal(h.flow.getState().id, '20990009007');
  assert.equal(h.flow.getState().status, stBefore.status);
  assert.equal(h.flow.getState().updatedAt, stBefore.updatedAt);
  assert.equal(h.httpCalls.length, before);
});

test('19. 教务登录 unverified：标 pending 但不改绑定学号、不发 HTTP 补报并提示手动确认', async () => {
  const h = makeHarness();
  await h.flow.registerLocal('20990009007');
  const before = h.httpCalls.length;
  const r = h.flow.loginWithSchoolResult({ status: 'unverified' });
  assert.equal(r.unverified, true);
  assert.equal(r.status, AUTH_STATUS.PENDING);
  assert.equal(h.flow.getState().id, '20990009007', '不改绑定学号');
  assert.equal(h.httpCalls.length, before, '不发补报 HTTP');
  assert.equal(r.reported, false);
  assert.equal(r.needManualSync, true);
  assert.match(r.msg, /手动/);
});

test('20. 教务登录 confirmed：account.markStatus(verified) 并触发同步事件', async () => {
  const h = makeHarness();
  await h.flow.registerLocal('20990009007');
  let syncEvents = 0;
  h.bus.on('sync:request', () => { syncEvents++; });
  const r = h.flow.loginWithSchoolResult({ status: 'confirmed', verifiedAccount: '20990009007' });
  assert.equal(r.ok, true);
  assert.equal(r.triggerSync, true);
  assert.equal(h.flow.getStatus(), AUTH_STATUS.VERIFIED);
  assert.equal(h.account.get().status, 'verified');
  assert.equal(syncEvents, 1);
});

test('21. 教务登录 confirmed 但 verifiedAccount 与绑定学号不符：阻止 verified 防串号', async () => {
  const h = makeHarness();
  await h.flow.registerLocal('20990009007');
  const r = h.flow.loginWithSchoolResult({ status: 'confirmed', verifiedAccount: '20990009029' });
  assert.equal(r.ok, false);
  assert.equal(r.mismatch, true);
  assert.equal(h.account.get().status, 'pending');
});

test('22. 旧布尔 true 仅在带 verifiedAccount 且匹配时兼容通过', async () => {
  const h = makeHarness();
  await h.flow.registerLocal('20990009007');
  const bare = h.flow.loginWithSchoolResult(true);
  assert.equal(bare.ok, false, '裸布尔 true 无 verifiedAccount 不盲信');
  const ok = h.flow.loginWithSchoolResult(true, { verifiedAccount: '20990009007' });
  assert.equal(ok.ok, true);
  assert.equal(h.flow.getStatus(), AUTH_STATUS.VERIFIED);
});

// ---------------- B13 管理员口令/token 安全 ----------------

test('23. B13 核心：adminLogin 口令与 token 绝不写入 storage / setPref，成功返回内存 Bearer', async () => {
  const password = 'MyTopSecretAdminPwd_9988';
  const token = 'scoped.jwt.token.abcdef123456';
  const h = makeHarness({
    httpHandler: (req) => {
      if (req.url.endsWith('/v1/admin/login')) return { ok: true, token, scope: 'admin:scoped', exp: Math.floor(h.clock.nowMs() / 1000) + 1800 };
      return { ok: true };
    },
  });
  await h.flow.registerLocal('20990009007');
  h.setPrefCalls.length = 0;
  const r = await h.flow.adminLogin({ password });
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'bearer');
  assert.equal(h.flow.isAdmin(), true);
  assert.deepEqual(h.flow.getAdminAuthHeader(), { Authorization: 'Bearer ' + token });

  // 断言所有落盘键值、setPref 历史、__bak 备份都不含口令或 token 子串
  for (const [k, v] of h.hostMap) {
    assert.ok(!k.includes('admin_key'), '不得写入 xxmu_admin_key 键');
    assert.ok(!String(v).includes(password), '落盘值不得含口令: ' + k);
    assert.ok(!String(v).includes(token), '落盘值不得含 token: ' + k);
  }
  for (const [k, v] of h.setPrefCalls) {
    assert.ok(!String(v).includes(password), 'setPref 不得写入过口令');
    assert.ok(!String(v).includes(token), 'setPref 不得写入过 token');
    assert.ok(!k.includes('admin_key'));
  }
});

test('24. adminLogin 请求约定：POST /v1/admin/login 带口令 body 与兼容头；口令错误不进管理态', async () => {
  let fail = false;
  const h = makeHarness({
    httpHandler: (req) => {
      if (req.url.endsWith('/v1/admin/login')) {
        if (fail) return { ok: false, reason: 'bad_key', msg: '管理口令不正确' };
        return { ok: true, token: 'TOK_2', scope: 'admin', exp: 1999999999 };
      }
      return { ok: true };
    },
  });
  const r = await h.flow.adminLogin({ password: 'good-pwd' });
  assert.equal(r.ok, true);
  assert.ok(h.httpCalls[0].url.endsWith('/v1/admin/login'));
  assert.equal(h.httpCalls[0].method, 'POST');
  assert.equal(JSON.parse(h.httpCalls[0].body).password, 'good-pwd');
  assert.equal(h.httpCalls[0].headers['X-Admin-Key'], 'good-pwd');

  fail = true;
  const r2 = await h.flow.adminLogin({ password: 'wrong-pwd' });
  assert.equal(r2.ok, false);
  assert.equal(h.flow.isAdmin(), false);
});

test('25. 管理 token 重启后需重新验证（新实例不继承内存 token）', async () => {
  const h = makeHarness({ httpHandler: () => ({ ok: true, token: 'MEM_ONLY_TOKEN', scope: 'admin', exp: 1999999999 }) });
  await h.flow.adminLogin({ password: 'pw' });
  assert.equal(h.flow.isAdmin(), true);
  const flowAfterRestart = h.makeFlow();
  assert.equal(flowAfterRestart.isAdmin(), false);
  assert.deepEqual(flowAfterRestart.getAdminAuthHeader(), {});
});

test('26. 角色变化回调：账号切换/降权/清会话时通知 UI 刷新管理入口，防降权残留', async () => {
  const h = makeHarness({ httpHandler: () => ({ ok: true, token: 'TOK_3', scope: 'admin', exp: 1999999999 }) });
  await h.flow.adminLogin({ password: 'pw' });
  const snapshots = [];
  h.flow.onRoleChange(s => snapshots.push(s));
  h.flow.reRegister({ newId: '20990009009' });
  assert.ok(snapshots.length > 0);
  assert.equal(snapshots[snapshots.length - 1].isAdmin, false);
  assert.equal(snapshots[snapshots.length - 1].role, 'user');
});

test('27. 管理 token 到期后 isAdmin 自动失效并清理', async () => {
  const startSec = Math.floor(1700000000000 / 1000);
  const h = makeHarness({ httpHandler: () => ({ ok: true, token: 'SHORT_TOK', scope: 'admin', exp: startSec + 60 }) });
  await h.flow.adminLogin({ password: 'pw' });
  assert.equal(h.flow.isAdmin(), true);
  h.clock.advance(61 * 1000);
  assert.equal(h.flow.isAdmin(), false);
});

// ---------------- 隐私政策文案、HTML 转义与自检 ----------------

test('28. 隐私政策结构化章节完整，HTML 与纯文本自检均通过', () => {
  const sections = getPrivacyPolicySections();
  assert.ok(Array.isArray(sections) && sections.length >= 8);
  for (const sec of sections) {
    assert.ok(sec.id && typeof sec.id === 'string');
    assert.ok(sec.title && typeof sec.title === 'string');
    assert.ok(Array.isArray(sec.items) && sec.items.length > 0);
  }
  const html = renderPrivacyPolicyHtml(sections);
  const text = renderPrivacyPolicyText(sections);
  assert.equal(validatePrivacyPolicy(html), true);
  assert.equal(validatePrivacyPolicy(text), true);
  assert.deepEqual(checkPrivacyPolicy(html).missing, []);
  assert.ok(text.includes(PRIVACY_POLICY_VERSION));
});

test('29. 隐私政策包含 READ_SMS、保存期限、删除方式、快递100/Cloudflare 服务方说明，且无虚假承诺原句', () => {
  const text = renderPrivacyPolicyText();
  for (const kw of [
    'READ_SMS', '收件箱', '不存短信原文', '保存期限', '删除方式',
    '快递100', 'Cloudflare', '境外', 'IP', 'Cookie', '相机', '相册',
    '通知', '精确闹钟', '安装', '非官方', '免责声明', 'policyVersion',
    '查阅', '更正', '手动粘贴', '手机号默认不外发', '完整学号默认不进入诊断',
  ]) {
    assert.ok(text.includes(kw), '政策应包含关键字：' + kw);
  }
  assert.ok(!text.includes('从不上传学号'), '不得声称从不上传学号');
  assert.ok(!text.includes('手填号码不会被记录'), '不得保留旧虚假承诺原句');
  assert.ok(!text.includes('手填或乱填的号码不会被记录'), '不得保留旧虚假承诺原句 2');
});

test('30. renderPrivacyPolicyHtml 对注入的 <script> 测试字符串正确转义，正文不含危险 HTML', () => {
  const injected = '<script>alert("xss")</script><img src=x onerror=alert(1)>';
  const sections = [
    { id: 'bad"onload="1', title: injected, items: [injected, '正常条目'] },
  ];
  const html = renderPrivacyPolicyHtml(sections);
  assert.ok(!/<script/i.test(html), 'HTML 中不得出现未转义的 <script');
  assert.ok(!/<img/i.test(html), 'HTML 中不得出现未转义的 <img');
  assert.ok(html.includes('id="privacy-bad&quot;onload=&quot;1"'), 'id 属性中的引号被转义为实体，无法闭合属性注入');
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), '注入标签作为纯文本实体呈现而非 DOM 元素');

  const cleanHtml = renderPrivacyPolicyHtml();
  assert.ok(!/<script|<iframe|<img\b/i.test(cleanHtml), '默认政策 HTML 不含脚本/iframe/图片标签');
  assert.equal(validatePrivacyPolicy(injected), false, '缺失必要章节的文本自检不通过');
});

// ---------------- gate-flow 队列与 READ_SMS 两步授权 ----------------

function makeGateHarness({ flowOpts = {}, gateOpts = {} } = {}) {
  const hostMap = new Map();
  const bridge = createHostBridge({
    getPref: k => hostMap.get(k) ?? '',
    setPref: (k, v) => { hostMap.set(k, String(v)); return true; },
    removePref: k => { hostMap.delete(k); },
  });
  const storage = createStorage({ bridge });
  const bus = createEventBus();
  const clock = createManualClock(1700000000000);
  const account = createAccountModel({ storage, bus });
  const authFlow = createAuthFlow({
    bridge, storage, bus, account, clock,
    httpJson: async (req) => ({ ok: true, ticket: 'G_TK', exp: 1999999999 }),
    baseUrl: 'https://api.example.test',
  });
  const nativeCalls = [];
  const requestNativePermission = gateOpts.requestNativePermission || (async (kind) => { nativeCalls.push(kind); return true; });
  const gate = createGateFlow({ storage, bus, authFlow, clock, requestNativePermission, bridge, ...gateOpts });
  return { gate, authFlow, storage, bus, clock, nativeCalls };
}

test('31. 首用流程队列严格串行：policy → tutorial → auth → main', async () => {
  const g = makeGateHarness();
  assert.equal(g.gate.currentStep(), GATE_STEPS.POLICY);
  assert.equal(g.gate.hasSeenPolicy(), false);

  // 在 policy 未完成时调用教程完成，不应跳过 policy 步骤
  g.gate.completeCurrentStep(); // policy 默认接受
  assert.equal(g.gate.hasSeenPolicy(), true);
  assert.equal(g.gate.currentStep(), GATE_STEPS.TUTORIAL);

  // 未完成教程前 currentStep 始终是 tutorial
  assert.equal(g.gate.currentStep(), GATE_STEPS.TUTORIAL);
  const tut = g.gate.completeCurrentStep();
  assert.equal(tut.step, GATE_STEPS.AUTH);
  assert.equal(g.gate.currentStep(), GATE_STEPS.AUTH);

  // auth 未完成时 completeCurrentStep 不强行放入主界面
  const blocked = g.gate.completeCurrentStep();
  assert.equal(blocked.ok, false);
  assert.equal(g.gate.currentStep(), GATE_STEPS.AUTH);

  await g.authFlow.registerLocal('20990009007');
  const main = g.gate.completeCurrentStep();
  assert.equal(main.step, GATE_STEPS.MAIN);
  assert.equal(g.gate.currentStep(), GATE_STEPS.MAIN);
});

test('32. acceptPolicy 记录 {policyVersion, acceptedAt}；resetForPolicyUpdate 后需重新确认且保留教程进度', () => {
  const g = makeGateHarness();
  const acc = g.gate.acceptPolicy();
  assert.equal(acc.ok, true);
  assert.equal(acc.policyVersion, PRIVACY_POLICY_VERSION);
  assert.ok(acc.acceptedAt > 0);
  const rec = g.gate.getPolicyRecord();
  assert.equal(rec.policyVersion, PRIVACY_POLICY_VERSION);
  assert.equal(rec.acceptedAt, acc.acceptedAt);

  g.gate.markTutorialDone();
  g.gate.resetForPolicyUpdate('2027-01-v4');
  assert.equal(g.gate.hasSeenPolicy(), false);
  assert.equal(g.gate.currentStep(), GATE_STEPS.POLICY);
  assert.equal(g.gate.getState().tutorialDone, true, '政策更新不强迫重看新手教程');
  g.gate.acceptPolicy();
  assert.equal(g.gate.getPolicyRecord().policyVersion, '2027-01-v4');
  assert.equal(g.gate.currentStep(), GATE_STEPS.AUTH);
});

test('33. 核心约束：关闭首用声明与进入主界面全过程绝不触发 READ_SMS 原生权限请求', async () => {
  const g = makeGateHarness();
  g.gate.acceptPolicy();
  g.gate.completeCurrentStep(); // tutorial
  await g.authFlow.registerLocal('20990009007');
  g.gate.completeCurrentStep(); // auth -> main
  assert.equal(g.gate.currentStep(), GATE_STEPS.MAIN);
  assert.equal(g.nativeCalls.length, 0, '进入主界面绝不自动弹系统短信权限');
});

test('34. declinePolicy 拒绝非必要联网条款：进入纯本地模式并列出不可用功能，不触发权限申请', () => {
  const g = makeGateHarness();
  const r = g.gate.declinePolicy();
  assert.equal(r.ok, true);
  assert.equal(r.pureLocalMode, true);
  assert.equal(r.hasSeenPolicy, true);
  assert.ok(r.unavailableOnlineFeatures.length >= 3);
  assert.ok(r.availableLocalFeatures.length >= 1);
  assert.equal(g.gate.currentStep(), GATE_STEPS.TUTORIAL);
  g.gate.completeCurrentStep(); // tutorial
  assert.equal(g.gate.currentStep(), GATE_STEPS.AUTH);
  const enter = g.gate.completeCurrentStep(); // 纯本地模式显式进入
  assert.equal(enter.ok, true);
  assert.equal(g.gate.currentStep(), GATE_STEPS.MAIN);
  assert.equal(g.nativeCalls.length, 0);
});

test('35. SMS 权限第一步：requestOptionalPermission("sms") 只返回说明文案并单独记录 rationaleSeen', () => {
  const g = makeGateHarness();
  const r = g.gate.requestOptionalPermission('sms');
  assert.equal(r.stage, 'rationale');
  assert.equal(r.needConfirm, true);
  assert.match(r.rationale, /READ_SMS/);
  assert.match(r.rationale, /手动粘贴/);
  const ps = g.gate.getPermissionState('sms');
  assert.equal(ps.rationaleSeen, true);
  assert.equal(ps.consent, null, '「已看过说明」与「同意授权」分开记录');
  assert.equal(g.nativeCalls.length, 0);
  assert.equal(buildPermissionRationale('sms'), r.rationale);
});

test('36. 两步强约束：未看过说明即便误传 confirmed:true 也不弹原生授权；完整两步才请求一次', async () => {
  const g = makeGateHarness();
  const premature = await g.gate.requestOptionalPermission('sms', { confirmed: true });
  assert.equal(premature.stage, 'rationale');
  assert.equal(g.nativeCalls.length, 0, '第一步误传 confirmed 也不得直接调原生权限');

  const r1 = g.gate.requestOptionalPermission('sms');
  assert.equal(r1.stage, 'rationale');
  const r2 = await g.gate.requestOptionalPermission('sms', { confirmed: true });
  assert.equal(r2.ok, true);
  assert.equal(r2.granted, true);
  assert.equal(g.nativeCalls.length, 1, '主动两步确认后恰好请求一次短信权限');
  const ps = g.gate.getPermissionState('sms');
  assert.equal(ps.consent, true);
  assert.equal(ps.granted, true);
  assert.equal(ps.nativeRequestCount, 1);

  // 已授权再次点击不重复弹原生权限
  const r3 = await g.gate.requestOptionalPermission('sms', { confirmed: true });
  assert.equal(r3.alreadyGranted, true);
  assert.equal(g.nativeCalls.length, 1);
});

test('37. 用户在说明弹窗点「暂不开启」：0 次原生请求，记录拒绝并给手动粘贴入口，门控步骤正常推进', async () => {
  const g = makeGateHarness();
  g.gate.acceptPolicy();
  assert.equal(g.gate.currentStep(), GATE_STEPS.TUTORIAL);
  const stepBefore = g.gate.currentStep();
  g.gate.requestOptionalPermission('sms');
  const deny = await g.gate.confirmOptionalPermission('sms', { agreed: false });
  assert.equal(deny.granted, false);
  assert.equal(deny.declined, true);
  assert.equal(deny.consent, false);
  assert.equal(g.nativeCalls.length, 0);
  assert.equal(g.gate.getPermissionState('sms').consent, false);
  assert.equal(g.gate.getPermissionState('sms').rationaleSeen, true);
  assert.equal(deny.canUseSchedule, true);
  assert.equal(g.gate.canUseSchedule(), true);
  assert.match(deny.manualEntryLabel, /手动粘贴/);
  assert.equal(g.gate.currentStep(), stepBefore, '拒绝权限后进入门控正常步骤不被卡住');
  // 后续教程步骤照常完成
  const next = g.gate.completeCurrentStep();
  assert.equal(next.ok, true);
  assert.equal(g.gate.currentStep(), GATE_STEPS.AUTH);
});

test('38. 原生系统弹窗被拒绝时：记录 granted=false、课表照常可用、不阻断门控', async () => {
  const g = makeGateHarness({ gateOpts: { requestNativePermission: async () => false } });
  g.gate.acceptPolicy();
  g.gate.requestOptionalPermission('sms');
  const r = await g.gate.requestOptionalPermission('sms', { confirmed: true });
  assert.equal(r.ok, false);
  assert.equal(r.granted, false);
  assert.equal(r.canUseSchedule, true);
  assert.equal(g.gate.getPermissionState('sms').granted, false);
  assert.equal(g.gate.getPermissionState('sms').nativeRequestCount, 1);
  assert.equal(g.gate.currentStep(), GATE_STEPS.TUTORIAL);
});

test('39. denied 授权状态下门控 auth 步不自动放行进入 main，保留只读提示', async () => {
  const hostMap = new Map();
  const bridge = createHostBridge({
    getPref: k => hostMap.get(k) ?? '',
    setPref: (k, v) => { hostMap.set(k, String(v)); return true; },
    removePref: k => { hostMap.delete(k); },
  });
  const storage = createStorage({ bridge });
  const bus = createEventBus();
  const authFlow = createAuthFlow({
    bridge, storage, bus, httpJson: async () => ({ ok: false, reason: 'device_limit' }), baseUrl: 'https://x.test',
  });
  const gate = createGateFlow({ storage, bus, authFlow });
  gate.acceptPolicy();
  gate.markTutorialDone();
  await authFlow.registerLocal('20990009011');
  assert.equal(authFlow.getStatus(), 'denied');
  assert.equal(gate.currentStep(), GATE_STEPS.AUTH);
  const res = gate.completeCurrentStep();
  assert.equal(res.ok, false);
});

test('40. 兼容纯内存 KV mock 存储（非 createStorage）时 authFlow 与 gateFlow 正常工作', async () => {
  const m = new Map();
  const kv = { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
  const bus = createEventBus();
  const flow = createAuthFlow({ storage: kv, bus, httpJson: async () => { throw new Error('offline'); } });
  await flow.registerLocal('20990009011');
  assert.equal(flow.getStatus(), 'offline_local');
  const gate = createGateFlow({ storage: kv, bus, authFlow: flow });
  assert.equal(gate.currentStep(), 'policy');
  gate.acceptPolicy();
  assert.equal(gate.hasSeenPolicy(), true);
});
