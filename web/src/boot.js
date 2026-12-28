/**
 * 河医大助手 · 生产总装入口（boot）
 * 负责：基础设施 / 数据域 / 网络与多源 / 授权与门控 / 16 个页面 / 主题 / 原生事件分发。
 * 所有全局原生回调只在这里注册一次，再经显式分发表分发（见 boot/native.js）。
 */
import { systemClock } from './core/clock.js';
import { createEventBus, TOPICS } from './core/bus.js';
import { createHostBridge } from './platform/host.js';
import { createStorage } from './platform/storage.js';
import { createSnapshotStore } from './state/snapshot.js';
import { createAccountModel } from './state/account.js';
import { createScheduleStore } from './domain/schedule-store.js';
import { createHomeworkStore } from './domain/homework.js';
import { createGradesStore } from './domain/grades.js';
import { createTodoStore } from './domain/todo.js';
import { createFocusController } from './domain/focus.js';
import { createLessonStore } from './domain/lesson-cmd.js';
import { createNet } from './services/net.js';
import { createReminderService } from './services/reminders.js';
import { createNativeFetch, DEFAULT_BASE_URLS } from './api/client.js';
import { createCampusApi } from './ui/campus/admin-view.js';
import { createAuthFlow } from './ui/auth-flow.js';
import { createGateFlow } from './ui/gate-flow.js';
import { PRIVACY_POLICY_VERSION } from './ui/privacy-policy.js';
import { createPopManager } from './ui/pop-manager.js';
import { createSheetManager } from './ui/sheet-manager.js';
import { createBackupManager } from './backup/manager.js';
import { createLegacyMigration } from './migration/legacy.js';
import { createWaterController } from './adapters/water.js';
import { createElec } from './adapters/elec.js';
import { createKd } from './adapters/kd.js';
import { createWiki } from './adapters/wiki.js';
import { createFree } from './adapters/free.js';
import { APP_VERSION, APP_CODE } from './version.js';
import { homeworkSummary } from './ui/theme/skin-controller.js';
import { TUTORIAL_PAGES } from './boot/tutorial.js';
import { createSources, importLegacySnapshots, syncHubToHwStore } from './boot/sources.js';
import { createCalendarAdapter, reminderSettings } from './boot/reminders.js';
import { createSchoolSync } from './boot/school.js';
import { createWeekController, readWeekCalendar } from './boot/week.js';
import { createNativeDispatcher, buildDirectCallbacks } from './boot/native.js';
import { createGateUI } from './boot/gate-ui.js';
import { createPages } from './boot/pages.js';

function boot() {
  const win = window;
  const doc = document;
  const errors = [];
  function record(where, e) {
    errors.push({ where, message: String((e && e.stack) || e) });
    try { console.error('[boot]', where, e); } catch { /* 忽略 */ }
  }

  const realClock = systemClock;
  const bus = createEventBus();
  bus.onError((e, topic) => record('bus:' + topic, e));
  const bridge = createHostBridge(win.Host);
  const storage = createStorage({ bridge });
  const account = createAccountModel({ storage, bus });
  const epoch = account.epoch;
  const snaps = createSnapshotStore({ storage, clock: realClock });

  // ---- 学期 / 周次共享状态 ----
  const calState = () => readWeekCalendar(storage);
  let pages = null;
  const week = createWeekController({
    storage, realClock, bus,
    getSchedulePage: () => (pages && pages.pages && pages.pages.schedule) || null,
  });
  const uiClock = week.clock;

  // ---- 网络：原生 Request 桥（net 走轮询/直调 __onHttpDone；nativeFetch 给 Worker API 用）----
  const nativeFetch = createNativeFetch(bridge);
  const net = createNet({ bridge, clock: realClock });
  async function httpJson({ url, method = 'GET', headers = {}, body }) {
    const res = await nativeFetch(url, { method, body: body == null ? '' : body, headers });
    const text = await res.text();
    return { status: res.status, body: text };
  }

  // ---- 数据域 ----
  const scheduleStore = createScheduleStore({ storage, bridge, snaps, account, epoch, bus, clock: realClock });
  const hwStore = createHomeworkStore({ storage, snaps, bus, scope: '' });
  const gradesStore = createGradesStore({ storage, bus, account });
  const todoStore = createTodoStore({ storage, bus, clock: realClock, account });
  const focus = createFocusController({ storage, bus, clock: realClock, account });
  const lesson = createLessonStore({ storage, bus });

  // ---- 多源作业 hub + 校园适配器 ----
  const sources = createSources({ bridge, storage, snaps, net, account, bus, clock: realClock, calState });
  const hub = sources.hub;
  const api = createCampusApi({
    baseUrls: DEFAULT_BASE_URLS,
    fetchImpl: (url, opts = {}) => nativeFetch(url, {
      method: opts.method || 'GET',
      body: opts.body,
      headers: opts.headers || {},
      signal: opts.signal,
    }),
  });
  const water = createWaterController({ net, storage, bus, clock: realClock });
  const elec = createElec({ net, storage, account, clock: realClock });
  const kd = createKd({ storage, bridge, clock: realClock });
  const wiki = createWiki({ storage, api, bus, clock: realClock });
  const freeTerm = {
    get xn() { const m = /^(\d{4})-/.exec(calState().termId || ''); return m ? m[1] : '2026'; },
    get xq() { const m = /^(\d{4})-(\d{4})-([12])$/.exec(calState().termId || ''); return m ? (m[3] === '1' ? '0' : '1') : '0'; },
  };
  const free = createFree({ net, clock: realClock, term: freeTerm });

  // ---- 提醒 / 备份 / UI 壳服务 ----
  const reminderAdapter = createCalendarAdapter({ storage, scheduleStore, hwStore, hub, todoStore, calState });
  const reminderSvc = createReminderService({ bridge, bus, clock: realClock, storage, calendarAdapter: reminderAdapter });
  const backup = createBackupManager({ bus, clock: realClock });
  const pop = createPopManager({ doc, bus });
  const sheet = createSheetManager({ doc, bus });

  // ---- 教务同步 + 授权/门控 ----
  const schoolSync = createSchoolSync({ net, account, epoch, scheduleStore, calState });
  const authFlow = createAuthFlow({
    bridge, storage, bus, account, net, httpJson, clock: realClock,
    baseUrl: DEFAULT_BASE_URLS[0],
    ver: APP_VERSION,
    vcode: APP_CODE,
    verifyPlatformSession: sources.verifyPlatformSession,
    onRequestSync: () => {
      try { hub.bind('xiqueer'); } catch { /* 忽略 */ }
      schoolSync.sync().then((r) => { if (r && r.ok === false) record('school-sync', r.error || r.kind || 'failed'); }, (e) => record('school-sync', e));
    },
  });
  const gateFlow = createGateFlow({ storage, bus, authFlow, privacyVersion: PRIVACY_POLICY_VERSION, clock: realClock, bridge });

  // ---- jsQR 懒加载（单飞 + 超时）----
  let jsQrPromise = null;
  function loadJsQr() {
    try {
      const existing = win.jsQR || (win.jsQR === undefined ? null : win.jsQR);
      if (typeof existing === 'function') return Promise.resolve(existing);
    } catch { /* 忽略 */ }
    if (jsQrPromise) return jsQrPromise;
    jsQrPromise = new Promise((resolve, reject) => {
      let timer = null;
      const tag = doc.createElement('script');
      const cleanup = () => { clearTimeout(timer); tag.onload = null; tag.onerror = null; };
      timer = setTimeout(() => {
        cleanup();
        jsQrPromise = null;
        try { tag.remove(); } catch { /* 忽略 */ }
        reject(new Error('扫码组件加载超时，请改填机器码'));
      }, 12000);
      tag.src = 'jsQR.js';
      tag.async = true;
      tag.onload = () => {
        cleanup();
        if (typeof win.jsQR === 'function') resolve(win.jsQR);
        else { jsQrPromise = null; reject(new Error('扫码组件不可用，请改填机器码')); }
      };
      tag.onerror = () => {
        cleanup();
        jsQrPromise = null;
        try { tag.remove(); } catch { /* 忽略 */ }
        reject(new Error('扫码组件加载失败，请改填机器码'));
      };
      (doc.head || doc.documentElement).appendChild(tag);
    });
    return jsQrPromise;
  }
  function readDiagnosticRaw(key) {
    try {
      if (key === 'schedule') {
        const r = bridge.call('cachedSchedule');
        return (r && r.ok && typeof r.value === 'string') ? r.value : storage.readRaw('schedule');
      }
      if (key === 'homework') {
        if (bridge.has('cachedHomework')) {
          const r = bridge.call('cachedHomework');
          if (r && r.ok && typeof r.value === 'string' && r.value) return r.value;
        }
        return storage.readRaw('homework');
      }
    } catch { /* 忽略 */ }
    return storage.readRaw(key);
  }

  // ---- AppContext ----
  const ctx = {
    doc, win, bridge, storage, bus,
    clock: uiClock, realClock,
    account, epoch, snaps,
    net, nativeFetch, hub, api,
    authFlow, gateFlow,
    scheduleStore, hwStore, gradesStore, todoStore, focus, lesson,
    water, elec, kd, wiki, free,
    reminderSvc, backup,
    pop, sheet,
    appVersion: APP_VERSION,
    versionCode: APP_CODE,
    calState,
    getWeek: () => week.current(),
    setWeek: (w) => week.setWeek(w),
    getTabs: () => [],
    getSummary: () => { try { return homeworkSummary(ctx); } catch { return {}; } },
    tutorial: { pages: TUTORIAL_PAGES },
    loadJsQr,
    readDiagnosticRaw,
  };
  win.__XXMU_CTX = ctx;
  win.__XXMU_BUS = bus;

  // ---- 旧数据迁移（先备份、幂等；失败不阻断冷启动）----
  let migrationResult = null;
  try {
    const cal = calState();
    const owner = String(authFlow.getState().id || account.get().user || '').trim();
    const migrator = createLegacyMigration({ bridge, storage, snaps, bus, clock: realClock });
    migrationResult = migrator.run({
      owner,
      termId: cal.termId || '',
      startDate: cal.startDate || '',
      totalWeeks: cal.totalWeeks || 0,
    });
    if (migrationResult && migrationResult.ok === false) record('migration', migrationResult.error || 'failed');
  } catch (e) { record('migration', e); }
  win.__XXMU_MIGRATION__ = migrationResult;

  // hub 快照 ↔ hwStore 同步；迁移出来的旧来源快照导回 hub（旧用户首屏可见旧作业）
  let offHubBridge = () => {};
  try { offHubBridge = syncHubToHwStore({ hub, hwStore, bus }); } catch (e) { record('hw-bridge', e); }
  try { importLegacySnapshots({ hub, snaps, account, calState, bus }); } catch (e) { record('legacy-import', e); }

  // ---- 页面总装（16 个页面 + 主题 + 路由）----
  let gateUI = null;
  const hooks = {
    openPolicyPreview: () => gateUI && gateUI.openPolicyPreview(),
    openTutorialPreview: () => gateUI && gateUI.openTutorialPreview(),
    onExitMe: () => {
      try {
        const r = authFlow.signOut();
        pop.toast(r && r.ok ? '已退出本软件账号，本机个人数据已保留' : (r && r.msg) || '退出未完成');
        if (pages) pages.refreshMe();
      } catch (e) { record('exit-me', e); }
    },
  };
  try {
    pages = createPages({ ctx, bus, doc, win, errors, hooks });
  } catch (e) { record('pages', e); }

  // ---- 原生事件分发 ----
  function toast(text) { try { pop.toast(String(text)); } catch { /* 忽略 */ } }

  function handleSchoolStatus(status, acct) {
    let payload;
    if (status === 'ACCOUNT_CONFIRMED') payload = { ok: true, status: 'ACCOUNT_CONFIRMED', verifiedAccount: acct };
    else if (status === 'SESSION_OK') payload = { ok: true, status: 'SESSION_OK' };
    else if (status === 'unverified') payload = { ok: false, status: 'unverified', unverified: true };
    else payload = 'cancelled';
    let r;
    try { r = authFlow.loginWithSchoolResult(payload); } catch (e) { record('school-login', e); return { ok: false }; }
    if (r.ok) {
      toast('教务登录成功，正在同步课表');
      try { hub.bind('xiqueer'); } catch { /* 忽略 */ }
    } else if (r.cancelled) {
      /* 取消：保持原有账号与状态 */
    } else if (r.msg && (r.unverified || r.mismatch)) {
      toast(r.msg);
    }
    return r;
  }

  function handleSchoolLegacy(ok, acct) {
    let payload;
    if (!ok) payload = false;
    else if (acct) payload = { ok: true, verifiedAccount: acct };
    else payload = true;
    let r;
    try { r = authFlow.loginWithSchoolResult(payload); } catch (e) { record('school-login-legacy', e); return { ok: false }; }
    if (r.ok) {
      toast('教务登录成功，正在同步课表');
      try { hub.bind('xiqueer'); } catch { /* 忽略 */ }
    } else if (r.msg && (r.unverified || r.mismatch)) toast(r.msg);
    return r;
  }

  async function handleCx(ok, acct) {
    if (!ok) { toast('已取消学习通登录'); return { ok: false, cancelled: true }; }
    try { return await sources.handleSourceLogin('chaoxing', true, acct, toast); }
    catch (e) { record('cx-login', e); return { ok: false }; }
  }

  async function handleSourceStatus(id, status, acct) {
    if (id === 'xiqueer') return { ok: false, ignored: true };
    if (status === 'cancelled') { toast('已取消登录'); return { ok: false, cancelled: true }; }
    if (status === 'unverified') {
      if (id === 'zhihuishu') {
        try {
          // 知到会话自动核验：走 B 通道课程查询（允许空数组）
          const v = await authFlow.loginWithSchoolResult({ status: 'unverified', platform: 'zhihuishu' });
          if (v && v.ok) {
            const r = await sources.markSourceLoggedIn('zhihuishu');
            if (r.ok) toast('知到已登录，正在刷新作业');
            else if (r.reason === 'no-cookie') toast('没检测到登录态，请在页面里登录后再点右上角「完成」');
            else toast('登录成功，刷新稍后重试');
            return r;
          }
        } catch (e) { record('zhs-verify', e); }
      }
      toast('未通过自动核验，请在页面里登录后再点右上角「完成」');
      return { ok: false, unverified: true };
    }
    const ok = status === 'SESSION_OK' || status === 'ACCOUNT_CONFIRMED';
    try { return await sources.handleSourceLogin(id, ok, acct, toast); }
    catch (e) { record('src-login:' + id, e); return { ok: false }; }
  }

  const native = createNativeDispatcher({
    bridge, bus, clock: realClock,
    handlers: {
      onError: (e) => record('native-handler', e),
      httpDone: (key, raw) => {
        try { net.handleHttpDone(key, raw); } catch (e) { record('httpDone', e); }
        try { nativeFetch.handleHttpDone(key, raw); } catch (e) { record('httpDone-api', e); }
      },
      kdTrace: (key, payload) => { try { kd.handleTrace(key, payload); } catch (e) { record('kdTrace', e); } },
      pickupSms: (raw) => {
        try {
          const r = kd.handleSms(raw);
          bus.emit('native:sms-result', r);
        } catch (e) { record('pickupSms', e); }
      },
      wipeDone: (payload) => { try { bus.emit('native:wipe-result', payload); } catch (e) { record('wipeResult', e); } },
      apkDownload: (ok, message) => { try { bus.emit('update:apk-result', { ok, message }); } catch (e) { record('apkDownload', e); } },
      loginStatus: (info) => {
        const platform = String(info.platform || '');
        const status = String(info.status || 'cancelled');
        const acct = String(info.account || '');
        if (platform === 'kb') return handleSchoolStatus(status, acct);
        if (platform === 'cx' || platform === 'chaoxing') return handleCx(status === 'SESSION_OK' || status === 'ACCOUNT_CONFIRMED', acct);
        if (platform === 'yuketang' || platform === 'zhihuishu' || platform === 'xiqueer') return handleSourceStatus(platform, status, acct);
        return null;
      },
      schoolLogin: (ok, acct) => handleSchoolLegacy(ok, acct),
      cxLogin: (ok, acct) => handleCx(ok, acct),
      sourceLogin: (id, ok, acct) => sources.handleSourceLogin(id, ok, acct, toast),
    },
  });

  win.__onNativeKick = () => native.kick();
  win.__onHttpDone = (key, raw) => native.dispatch('__onHttpDone', [key, raw]);
  win.__onHttpRejected = (key, raw) => native.dispatch('__onHttpRejected', [key, raw]);
  win.__onKdTrace = (key, payload) => native.dispatch('__onKdTrace', [key, payload]);
  win.__onPickupSms = (raw) => native.dispatch('__onPickupSms', [raw]);
  win.__onWipeDone = (raw) => native.dispatch('__onWipeDone', [raw]);
  win.__onLoginStatus = (info) => native.dispatch('__onLoginStatus', [info]);
  win.__onLoginDone = (ok, acct) => native.dispatch('__onLoginDone', [ok, acct]);
  win.__onCxDone = (ok, acct) => native.dispatch('__onCxDone', [ok, acct]);
  win.__onApkDownload = (ok, msg) => native.dispatch('__onApkDownload', [ok, msg]);
  win.__onSrcDone_yuketang = (ok, acct) => native.dispatch('__onSrcDone_yuketang', [ok, acct]);
  win.__onSrcDone_zhihuishu = (ok, acct) => native.dispatch('__onSrcDone_zhihuishu', [ok, acct]);
  win.__onSrcDone_xiqueer = (ok, acct) => native.dispatch('__onSrcDone_xiqueer', [ok, acct]);
  win.addEventListener('load', () => { try { native.kick(); } catch { /* 忽略 */ } });

  // 原生直调回调（evaluateJavascript 调 window.__xxx）
  const direct = buildDirectCallbacks({ bus, win, router: pages && pages.router, skin: ctx.skin });
  for (const [name, fn] of Object.entries(direct)) {
    try { win[name] = fn; } catch { /* 忽略 */ }
  }

  // ---- 周次导航接管 + 定时/生命周期 ----
  try { week.bindNavigation(doc); } catch (e) { record('week-nav', e); }
  bus.on(TOPICS.PAGE_CHANGED, (p) => { if (!p || p.to !== 'kb') week.clear({ refresh: false }); });
  bus.on(TOPICS.ACCOUNT_CHANGED, () => { week.clear(); });
  bus.on(TOPICS.SCHEDULE_CHANGED, (p) => { if (p && p.calendar) week.clear(); });
  win.addEventListener('online', () => bus.emit(TOPICS.NETWORK_ONLINE));
  win.addEventListener('offline', () => bus.emit(TOPICS.NETWORK_OFFLINE));

  // 提醒设置初始同步（UI 面板改动会通过 REMINDERS_CHANGED 同步）
  try {
    reminderSvc.updateSettings(reminderSettings(storage));
    bus.on(TOPICS.REMINDERS_CHANGED, (event) => {
      if (event && Array.isArray(event.keys) && event.keys.some((k) => String(k).startsWith('remind_'))) {
        reminderSvc.updateSettings(reminderSettings(storage));
      }
    });
  } catch (e) { record('reminder-settings', e); }

  // ---- 冷启动后台刷新 / 前台恢复 ----
  let lastBg = 0;
  async function backgroundRefresh() {
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const now = realClock.nowMs();
      if (now - lastBg < 30000) return;
      lastBg = now;
      const st = authFlow.getStatus();
      const hasKbCookie = !!(bridge.call('hasCookieFor', 'https://qgjw.hamu.edu.cn/').value);
      if ((st === 'verified' || st === 'offline_local') && hasKbCookie && account.get().user) {
        schoolSync.sync().catch(() => {});
      }
      try { hub.auto().catch(() => {}); } catch { /* 忽略 */ }
      try { authFlow.runDueRetry().catch(() => {}); } catch { /* 忽略 */ }
    } catch { /* 静默 */ }
  }

  let entered = false;
  function enterApp() {
    if (entered) return;
    entered = true;
    try {
      const router = pages && pages.router;
      const launch = storage.readRaw('launch_tab');
      if (launch) {
        storage.remove('launch_tab');
        const id = String(launch).trim();
        if (router && id && router.resolveTab(id)) router.go(id);
        else if (router) router.go(router.current().tabId, { replace: true });
      } else if (router) {
        // 触发当前一级页的 tab enter 钩子（首屏刷新）
        router.go(router.current().tabId, { replace: true });
      }
    } catch (e) { record('enter-app', e); }
    try { doc.documentElement.setAttribute('data-xxmu-ready', '1'); win.__XXMU_APP_READY__ = true; } catch { /* 忽略 */ }
    try { reminderSvc.apply(); } catch (e) { record('reminder-apply', e); }
    try { (pages && pages.router && pages.pages && pages.pages.update && pages.pages.update.refresh) && pages.pages.update.refresh(); } catch { /* 忽略 */ }
    setTimeout(() => { backgroundRefresh(); }, 0);
  }

  gateUI = createGateUI({ doc, gateFlow, authFlow, account, toast, onEntered: enterApp });
  try { gateUI.bind(); } catch (e) { record('gate-bind', e); }
  try { gateUI.sync(); } catch (e) { record('gate-sync', e); }

  // 原生事件：handler 全部就绪后再首次拉取
  try { native.start(); } catch (e) { record('native-start', e); }
  try {
    bus.on(TOPICS.APP_RESUME, () => {
      try { native.kick(); } catch { /* 忽略 */ }
      try { authFlow.runDueRetry().catch(() => {}); } catch { /* 忽略 */ }
      if (entered) backgroundRefresh();
    });
  } catch { /* 忽略 */ }

  win.__XXMU_BOOT_ERRORS = errors;
  win.__XXMU_BOOT_READY = true;
  try { doc.documentElement.setAttribute('data-xxmu-booted', '1'); } catch { /* 忽略 */ }
  if (errors.length) {
    try { bus.emit('boot:warning', errors.slice()); } catch { /* 忽略 */ }
  }
}

function showFatal(doc, win, e) {
  try {
    doc.documentElement.setAttribute('data-xxmu-boot-error', '1');
    const box = doc.createElement('div');
    box.id = 'bootFail';
    box.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--bg,#fff);text-align:center';
    const inner = doc.createElement('div');
    inner.style.cssText = 'max-width:320px';
    const h = doc.createElement('div');
    h.textContent = '应用启动未完成';
    h.style.cssText = 'font-weight:700;font-size:17px;margin-bottom:10px';
    const p = doc.createElement('div');
    p.textContent = '可以点下面按钮重新加载；若仍失败，请在「我的 → 关于本软件」复制崩溃日志反馈。';
    p.style.cssText = 'font-size:13px;line-height:1.7;margin-bottom:14px';
    const code = doc.createElement('div');
    code.textContent = String((e && e.message) || e || '');
    code.style.cssText = 'font-size:11px;color:#999;margin-bottom:12px;word-break:break-all';
    const b = doc.createElement('button');
    b.className = 'btn';
    b.type = 'button';
    b.textContent = '重新加载';
    b.addEventListener('click', () => { try { win.location.reload(); } catch { /* 忽略 */ } });
    inner.append(h, p, code, b);
    box.append(inner);
    (doc.body || doc.documentElement).appendChild(box);
  } catch { /* 忽略 */ }
}

try {
  boot();
} catch (e) {
  try { console.error('[boot] fatal', e); } catch { /* 忽略 */ }
  showFatal(document, window, e);
}
