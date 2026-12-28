/**
 * 真实契约级 window.Host 模拟器（注入浏览器 window 前使用）
 * - getPref 只收 1 参数，setPref 无返回值；模拟 SharedPreferences map
 * - 模拟按域 Cookie 池、异步 HTTP 回调 window.__onHttpDone、闹钟排期表、短信收件箱、提醒计划
 */
(function initMockHost(global) {
  const prefs = Object.create(null);
  const cookies = Object.create(null); // domain -> cookie string
  const alarms = Object.create(null); // eventId -> item
  const httpCalls = [];
  const smsRows = [];
  let cookieClearLog = [];
  let cancelAllCount = 0;
  let netRoutes = []; // [{match:RegExp|function, handler:(req)=>{status, body, headers?}}]
  const nativeQueue = []; // 原生事件队列（{seq,name,args}），模拟 NativeEventQueue
  let nativeSeq = 0;
  let readPickupSmsCalls = 0;

  function enqueueNative(name, args) {
    const seq = ++nativeSeq;
    nativeQueue.push({ seq, name, args: Array.isArray(args) ? args : (args === undefined ? [] : [args]) });
    if (nativeQueue.length > 200) nativeQueue.splice(0, nativeQueue.length - 200);
    return seq;
  }

  function getDomain(u) {
    try { return new URL(u).hostname.toLowerCase(); } catch { return ''; }
  }

  function applyCookie(url, extraCookie) {
    const dom = getDomain(url);
    let base = '';
    for (const k of Object.keys(cookies)) {
      if (dom === k || dom.endsWith('.' + k)) base += (base ? '; ' : '') + cookies[k];
    }
    if (extraCookie) base += (base ? '; ' : '') + extraCookie;
    return base;
  }

  const Host = {
    // 基础信息
    bridgeVersion() { return 3; },
    capabilities() {
      return JSON.stringify(Object.keys(Host).filter(k => typeof Host[k] === 'function'));
    },
    appVer() { return '2.24.0-beta.1'; },
    appCode() { return 22400; },
    deviceInfo() { return 'MockAndroid 14 · Chrome/120'; },
    isSystemDark() { return false; },
    setAppTheme(dark) { prefs.__appThemeDark = String(!!dark); },
    b64(s) { return btoa(unescape(encodeURIComponent(String(s)))); },

    // 偏好（严格单参数 getPref，setPref 返回 undefined）
    getPref(key) {
      if (arguments.length !== 1) throw new Error('Java getPref(String) expects exactly 1 arg');
      return Object.prototype.hasOwnProperty.call(prefs, key) ? prefs[key] : '';
    },
    setPref(key, value) {
      prefs[String(key)] = value == null ? '' : String(value);
    },
    removePref(key) { delete prefs[String(key)]; return true; },

    // 文件/缓存桥
    cachedSchedule() { return prefs.__file_schedule_cache || ''; },
    saveCachedSchedule(json) {
      if (!json || String(json).length < 2) return false;
      prefs.__file_schedule_cache = String(json);
      return true;
    },
    cachedHomework() { return prefs.__file_hw_cache || ''; },
    saveCachedHomework(json) { prefs.__file_hw_cache = String(json); return true; },
    externalSchedule() { return prefs.__ext_schedule || ''; },
    externalHomework() { return prefs.__ext_hw || ''; },
    saveScheduleAtomic(json) {
      if (typeof json !== 'string' || json.length < 2) return false;
      const tmp = String(json);
      prefs.__file_schedule_cache = tmp; // 原子替换语义
      return true;
    },
    readAsset(name) {
      const map = global.__mockAssets || {};
      return map[name] || '';
    },

    // Cookie / 会话
    cookies() { return cookies['qgjw.xxmu.edu.cn'] || cookies['qgjw.hamu.edu.cn'] || ''; },
    setCookieForDomain(domain, cookieStr) { cookies[domain.toLowerCase()] = cookieStr; },
    clearCookies() { for (const k of Object.keys(cookies)) delete cookies[k]; cookieClearLog.push('*'); },
    clearCookieForDomain(domain) {
      domain = String(domain || '').toLowerCase().replace(/^\./, '');
      let removed = 0;
      for (const k of Object.keys(cookies)) {
        if (k === domain || k.endsWith('.' + domain) || domain.endsWith('.' + k)) { delete cookies[k]; removed++; }
      }
      cookieClearLog.push(domain);
      return removed >= 0;
    },
    clearCookieFor(url) { return Host.clearCookieForDomain(getDomain(url)); },
    hasCookieFor(url) { return applyCookie(url, '') ? '1' : ''; },

    // 网络（同步与异步）
    httpGet(url) { return Host.httpFetch(url, 'GET', '', '', '', '0'); },
    httpGetPlain(url) { return Host.httpFetch(url, 'GET', '', '', '', '0'); },
    httpPost(url, body) { return Host.httpFetch(url, 'POST', body, 'application/x-www-form-urlencoded', '', '0'); },
    httpFetch(url, method, body, contentType, headers) {
      const ck = applyCookie(url, '');
      return Host.__dispatchSync(url, method, body, contentType, headers, ck);
    },
    __dispatchSync(url, method, body, contentType, headers, ck) {
      for (const r of netRoutes) {
        const m = typeof r.match === 'function' ? r.match(url, method) : r.match.test(url);
        if (m) {
          const res = r.handler({ url, method, body, headers, cookie: ck });
          return (res.status ?? 200) + '|' + String(res.body ?? '');
        }
      }
      return '200|<html><body>mock-empty</body></html>';
    },
    httpFetchAsync(key, url, method, body, contentType, headers, multipart) {
      httpCalls.push({ key, url, method, body, headers, hasPhone: /phone=|phone=1\d{10}/.test(String(url) + String(body)) });
      setTimeout(() => {
        if (cancelledKeys.has(key)) return;
        const r = Host.__dispatchSync(url, method, body, contentType, headers, applyCookie(url, ''));
        if (typeof global.__onHttpDone === 'function') global.__onHttpDone(key, r);
      }, global.__mockNetDelayMs || 5);
    },
    httpFetchCkAsync(key, url, cookieUrl, method, body, contentType, headers, multipart) {
      httpCalls.push({ key, url, method, body, headers, cookieUrl, cookie: applyCookie(url, '') });
      setTimeout(() => {
        if (cancelledKeys.has(key)) return;
        // 严格模拟修正后的 Java：目标 URL 自己域没有 Cookie 就发空 Cookie，不拿 cookieUrl 顶包
        const ck = applyCookie(url, '');
        const r = Host.__dispatchSync(url, method, body, contentType, headers, ck);
        if (typeof global.__onHttpDone === 'function') global.__onHttpDone(key, r);
      }, global.__mockNetDelayMs || 5);
    },
    fetchScheduleHtmlAsync(key, b64Params) {
      Host.httpFetchAsync(key, 'https://qgjw.hamu.edu.cn/student/kb?params=' + encodeURIComponent(b64Params), 'GET', '', '', '');
    },
    cancelHttp(key) { cancelledKeys.add(String(key)); return true; },
    clip(text) { global.__mockClipboard = String(text); },
    getClip() { return global.__mockClipboard || ''; },
    toast(msg) { (global.__mockToasts = global.__mockToasts || []).push(String(msg)); },
    openInApp(url) { (global.__mockOpenedUrls = global.__mockOpenedUrls || []).push(url); },
    openUrl(url) { (global.__mockOpenedUrls = global.__mockOpenedUrls || []).push(url); },
    openApp(pkg) { (global.__mockOpenedPkgs = global.__mockOpenedPkgs || []).push(pkg); return true; },

    // 登录/采集 WebActivity 模拟（测试通过脚本手动触发回调模拟真返回）
    openLogin() {
      setTimeout(() => {
        if (global.__mockNextLoginResult) {
          const r = global.__mockNextLoginResult;
          global.__mockNextLoginResult = null;
          if (typeof global.__onLoginDone === 'function') global.__onLoginDone(r.ok, r);
        } else if (typeof global.__onLoginDone === 'function') {
          global.__onLoginDone(false);
        }
      }, 10);
    },
    openWebFor(url) { (global.__mockOpenedUrls = global.__mockOpenedUrls || []).push(url); },
    openInAppTitled(url, title) { (global.__mockOpenedUrls = global.__mockOpenedUrls || []).push(url); },

    // 提醒桥
    applyReminderPlan(planJson) {
      const plan = JSON.parse(planJson);
      const items = Array.isArray(plan.items) ? plan.items : [];
      const seen = new Set(items.map(x => x.id));
      for (const k of Object.keys(alarms)) if (!seen.has(k)) delete alarms[k];
      for (const it of items) alarms[it.id] = it;
      return JSON.stringify({ ok: true, scheduled: items.length, skipped: 0, failed: 0, errors: [] });
    },
    scheduleReminders(json) {
      const arr = JSON.parse(json || '[]');
      cancelAllCount++;
      for (const k of Object.keys(alarms)) delete alarms[k];
      arr.forEach((it, i) => { alarms[it.id || ('idx' + i)] = it; });
      return arr.length;
    },
    cancelReminders() {
      cancelAllCount++;
      for (const k of Object.keys(alarms)) delete alarms[k];
    },
    canNotify() { return true; },
    requestNotifyPermission() { return true; },
    exactAlarmOk() { return true; },

    // 账号清理
    signOutSession() {
      for (const k of Object.keys(prefs)) {
        if (/^xxmu_(ticket|license|kb_ok)/.test(k)) delete prefs[k];
      }
      Host.clearCookieForDomain('xxmu.edu.cn');
      Host.clearCookieForDomain('hamu.edu.cn');
      return JSON.stringify({ ok: true });
    },
    clearAccount() { return Host.signOutSession(); },
    wipeAllLocalData(optsJson) {
      const opts = JSON.parse(optsJson || '{}');
      if (!opts.confirm) return JSON.stringify({ ok: false, error: 'need-confirm' });
      Host.cancelReminders();
      Host.clearCookies();
      try { localStorage.clear(); } catch {}
      for (const k of Object.keys(prefs)) { if (k !== 'xxmu_fp') delete prefs[k]; }
      return JSON.stringify({ ok: true });
    },
    queryExpressJson(optsJson) {
      const o = JSON.parse(optsJson || '{}');
      httpCalls.push({ express: true, waybill: o.waybill, phone: o.allowPhone ? o.phone : '' });
      return '200|{"trace":[]}';
    },
    queryExpress(waybill) { return Host.queryExpressJson(JSON.stringify({ waybill })); },
    readPickupSms() {
      readPickupSmsCalls++;
      return JSON.stringify({ ok: true, items: smsRows.slice() });
    },
    // 原生事件队列（Java NativeEventQueue 语义：poll 取全部并清空，take 按 seq 取一条）
    pollNativeEvents() { return JSON.stringify(nativeQueue.splice(0)); },
    takeNativeEvent(seq) {
      const i = nativeQueue.findIndex((e) => e.seq === Number(seq));
      if (i < 0) return '';
      return JSON.stringify(nativeQueue.splice(i, 1)[0]);
    },
    getLastWipeResult(id) { return prefs.__wipeLastResult || '{}'; },
    readCachedScheduleStatus() {
      const raw = prefs.__file_schedule_cache || '';
      if (!raw) return JSON.stringify({ status: prefs.__file_schedule_exists ? 'corrupt' : 'missing', data: null });
      try { return JSON.stringify({ status: 'ok', data: JSON.parse(raw) }); } catch { return JSON.stringify({ status: 'corrupt', data: null }); }
    },
  };
  const cancelledKeys = new Set();

  // 测试入队辅助：塞一条原生事件并像 Java 一样 kick 页面（__onNativeKick）
  global.__mockPushNativeEvent = function pushNativeEvent(name, args) {
    const seq = enqueueNative(name, args);
    try { if (typeof global.__onNativeKick === 'function') global.__onNativeKick(); } catch {}
    return seq;
  };
  global.__mockEmitNative = global.__mockPushNativeEvent;

  global.__mockHostEnv = {
    Host, prefs, cookies, alarms, httpCalls, smsRows, cookieClearLog,
    addRoute(match, handler) { netRoutes.push({ match, handler }); },
    clearRoutes() { netRoutes = []; },
    cancelAllCount: () => cancelAllCount,
    readPickupSmsCount: () => readPickupSmsCalls,
    pendingNativeEvents: () => nativeQueue.slice(),
    pushNativeEvent: global.__mockPushNativeEvent,
    flushNativeQueue: () => nativeQueue.splice(0),
  };
  global.Host = Host;
})(window);
