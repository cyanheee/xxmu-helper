/**
 * 页签与二级路由（显式注册表 + 事件驱动，不写 window.__onBack）
 *
 * 约定：
 * - tabs 由启动器从真实 DOM 生成：[{ id, label, elId?, aliases?, onEnter?, onLeave? }]。
 *   例如底栏「me」已被 kd.js 换成「kd」时，给 kd 配置 `aliases: ['me']` 即可兼容所有旧调用，
 *   本模块不写死 'me' 或 'kd'。
 * - go(tabId, opts) 严格顺序：
 *     1) leave 旧页：bus.emit('page:leave', payload) + onTabLeave + 旧 tab.onLeave
 *     2) 切 DOM：.tab.active、底栏 [data-tab].active（高亮一级父页）、#top 的 page/level、
 *        标题/面包屑、main 滚动归 0
 *     3) enter 新页：bus.emit(TOPICS.PAGE_CHANGED, { from, to, reason }) + 新 tab.onEnter + onTabEnter
 *   数据刷新由各页面订阅 TOPICS.PAGE_CHANGED 或在自己的 onEnter 中完成，路由器不做 if-else 业务。
 * - 目标页不存在时：先查 aliases（以及可选 router 级 aliases 映射），再回退 defaultTab，
 *   记录 warning（router.warnings / bus 'router:warning'，默认同时 console.warn，可用 silentWarnings 关闭），绝不抛错。
 * - 历史栈 routeStack 保存 `{ tabId, subView }`：
 *   pushSub(subId) 压入二级视图；back() 优先级严格为：
 *     弹窗 popManager.handleBack() -> 半框 sheetManager.handleBack()
 *     -> 弹 routeStack 栈顶回上一路由 -> parentMap 父页 -> defaultTab -> false（交还系统）。
 *   回退到父页/默认页时用 replace 替换栈底，避免反复按返回在两层之间死循环。
 */

import { TOPICS } from '../core/bus.js';

export function createRouter(deps = {}) {
  const d = deps.doc || (typeof document !== 'undefined' ? document : null);
  const bus = deps.bus || null;
  const tabs = Array.isArray(deps.tabs) ? deps.tabs.filter((t) => t && t.id != null) : [];
  const parentMap = deps.parentMap || {};
  let sheetManager = deps.sheetManager || null;
  let popManager = deps.popManager || null;
  const extraAliases = deps.aliases || {};

  const byId = new Map();
  for (const t of tabs) if (!byId.has(String(t.id))) byId.set(String(t.id), t);

  const warnings = [];

  function warn(msg, detail) {
    const text = String(msg);
    warnings.push(text);
    if (bus && typeof bus.emit === 'function') {
      try { bus.emit('router:warning', { message: text, detail }); } catch { /* 忽略 */ }
    }
    if (!deps.silentWarnings && typeof console !== 'undefined' && console.warn) {
      try { console.warn('[router]', text, detail !== undefined ? detail : ''); } catch { /* 忽略 */ }
    }
    if (typeof deps.onWarning === 'function') {
      try { deps.onWarning(text, detail); } catch { /* 忽略 */ }
    }
  }

  function findTab(id) {
    if (id == null) return null;
    const seen=new Set();
    let key=String(id);
    while (!seen.has(key)) {
      seen.add(key);
      if (byId.has(key)) return byId.get(key);
      for (const t of tabs) {
        if (Array.isArray(t.aliases) && t.aliases.map(String).includes(key)) return t;
      }
      if (!Object.prototype.hasOwnProperty.call(extraAliases,key)) return null;
      key=String(extraAliases[key]);
    }
    warn('页签别名循环，已回退默认页',{id});
    return byId.get(String(deps.defaultTab)) || tabs[0] || null;
  }

  function elIdOf(tab) {
    return tab.elId || ('tab-' + tab.id);
  }

  function resolveRootTabId(tabId) {
    let cur = String(tabId);
    const seen = new Set();
    for (let i = 0; i < 32 && !seen.has(cur); i++) {
      seen.add(cur);
      const t = findTab(cur);
      if (t) cur = String(t.id);
      const parent = parentMap[cur];
      if (parent == null || parent === '') break;
      cur = String(parent);
    }
    const resolved = findTab(cur);
    return resolved ? String(resolved.id) : cur;
  }

  function defaultIdResolved() {
    const dt = findTab(deps.defaultTab);
    if (dt) return String(dt.id);
    if (tabs.length) {
      if (deps.defaultTab != null) warn(`defaultTab "${deps.defaultTab}" 不存在，改用第一个已注册页签 "${tabs[0].id}"`);
      return String(tabs[0].id);
    }
    if (deps.defaultTab != null) warn(`defaultTab "${deps.defaultTab}" 不存在且 tabs 为空`);
    return deps.defaultTab != null ? String(deps.defaultTab) : null;
  }

  const defId = defaultIdResolved();
  const initialTab = findTab(defId);
  let state = { tabId: initialTab ? String(initialTab.id) : defId, subView: null };
  let routeStack = state.tabId != null ? [{ tabId: state.tabId, subView: null }] : [];

  function queryAll(sel) {
    if (!d || typeof d.querySelectorAll !== 'function') return [];
    try { return Array.from(d.querySelectorAll(sel) || []); } catch { return []; }
  }

  function byElId(id) {
    if (!d || !id) return null;
    try { return typeof d.getElementById === 'function' ? d.getElementById(id) : null; } catch { return null; }
  }

  function applyDom(tab, subView, opts = {}) {
    if (!d) return;
    const curId = tab ? String(tab.id) : state.tabId;
    const rootId = resolveRootTabId(curId);
    const baseLevel = (parentMap[state.tabId] != null || rootId !== String(curId)) ? 2 : 1;
    const depth = subView ? baseLevel + 1 : baseLevel;
    const cssLevel = depth > 1 ? '2' : '1';

    // 1) 内容区 section：全部去 active，再点亮当前 tab 对应 section
    const sections = new Set(queryAll('.tab'));
    for (const t of tabs) {
      const el = byElId(elIdOf(t));
      if (el) sections.add(el);
    }
    for (const sec of sections) sec.classList && sec.classList.remove('active');
    const targetSec = byElId(elIdOf(tab || { id: curId }));
    if (targetSec && targetSec.classList) targetSec.classList.add('active');

    // 2) 底栏按钮：高亮一级祖先 rootId（二级页不丢底栏高亮，也不假设有 me 按钮）
    const navBtns = new Set(queryAll('#tabs button'));
    for (const b of queryAll('[data-tab]')) navBtns.add(b);
    for (const btn of navBtns) {
      const raw = (typeof btn.getAttribute === 'function' && btn.getAttribute('data-tab')) ||
        (btn.dataset && btn.dataset.tab) || '';
      const bt = findTab(raw);
      const btnRoot = bt ? resolveRootTabId(bt.id) : resolveRootTabId(raw);
      const on = btnRoot === rootId;
      if (btn.classList) btn.classList.toggle('active', on);
      if (typeof btn.setAttribute === 'function') btn.setAttribute('aria-selected', on ? 'true' : 'false');
    }

    // 3) 顶栏 / 标题 / 层级 / 滚动
    const top = byElId('top');
    if (top) {
      if (!top.dataset) top.dataset = {};
      top.dataset.page = String(curId);
      top.dataset.tab = rootId;
      top.dataset.level = cssLevel;
      top.dataset.depth = String(depth);
    }
    const label = (tab && (tab.label || tab.title)) || String(curId);
    const hdTitle = byElId('hdTitle');
    if (hdTitle) hdTitle.textContent = String(label);
    const crumb = byElId('crumbName');
    if (crumb) crumb.textContent = String(label);
    if (opts.subtitle != null || (tab && tab.subtitle != null)) {
      const sub = byElId('hdSub');
      if (sub) sub.textContent = String(opts.subtitle != null ? opts.subtitle : tab.subtitle);
    }
    const hdBack = byElId('hdBack');
    if (hdBack) {
      const canBackUi = depth > 1;
      hdBack.hidden = !canBackUi;
      if (hdBack.classList) hdBack.classList.toggle('show', canBackUi);
    }
    const mains = queryAll('main');
    if (!mains.length) {
      const m = d.querySelector && (() => { try { return d.querySelector('main'); } catch { return null; } })();
      if (m) mains.push(m);
    }
    for (const m of mains) {
      try { m.scrollTop = 0; } catch { /* 忽略 */ }
    }
  }

  function emitBus(topic, payload) {
    if (bus && typeof bus.emit === 'function') {
      try { bus.emit(topic, payload); } catch { /* 总线订阅者异常由总线自己隔离 */ }
    }
  }

  function callHook(fn, payload) {
    if (typeof fn !== 'function') return;
    try { fn(payload); } catch (err) { warn('路由钩子执行异常：' + ((err && err.message) || err), err); }
  }

  function transitionTo(requestedId, opts = {}) {
    const reason = opts.reason || 'go';
    const requestedTab = findTab(requestedId);
    let targetTab = requestedTab;
    let fallback = false;
    if (!targetTab) {
      const fallbackId = defaultIdResolved();
      targetTab = findTab(fallbackId);
      fallback = true;
      warn(`目标页签 "${requestedId}" 不存在且无可用 alias，回退默认页 "${fallbackId}"`, { requested: requestedId, reason });
    }

    const nextTabId = targetTab ? String(targetTab.id) : (defId || String(requestedId || ''));
    const nextSub = opts.subView !== undefined ? (opts.subView == null ? null : String(opts.subView)) : null;
    const prev = { tabId: state.tabId, subView: state.subView };
    const leavePayload = { from: prev.tabId, to: nextTabId, reason, subView: prev.subView, fallbackFrom: fallback ? String(requestedId) : undefined };

    // 1) leave 旧页：emit 钩子 -> 全局 onTabLeave -> 旧 tab.onLeave
    const oldTab = findTab(prev.tabId);
    emitBus('page:leave', leavePayload);
    callHook(deps.onTabLeave, { ...leavePayload, tab: oldTab });
    if (oldTab) callHook(oldTab.onLeave, { ...leavePayload, tab: oldTab });

    // 2) 更新状态与栈 + 切 DOM
    state = { tabId: nextTabId, subView: nextSub };
    const stackOp = opts.stackOp || 'push';
    const entry = { tabId: nextTabId, subView: nextSub };
    if (stackOp === 'none') {
      // 不动栈
    } else if (stackOp === 'replace' || !routeStack.length) {
      if (routeStack.length) routeStack[routeStack.length - 1] = entry;
      else routeStack.push(entry);
    } else {
      const topEntry = routeStack[routeStack.length - 1];
      if (!topEntry || topEntry.tabId !== nextTabId || (topEntry.subView || null) !== nextSub) {
        routeStack.push(entry);
        if (routeStack.length > 50) routeStack.shift();
      }
    }
    applyDom(targetTab, nextSub, opts);

    // 3) enter 新页：emit PAGE_CHANGED { from, to, reason } -> onTabEnter -> tab.onEnter
    const pagePayload = {
      from: prev.tabId,
      to: nextTabId,
      reason: fallback && reason === 'go' ? 'fallback' : reason,
    };
    if (nextSub != null) pagePayload.subView = nextSub;
    emitBus(TOPICS.PAGE_CHANGED, pagePayload);
    const enterPayload = { from: prev.tabId, to: nextTabId, reason, subView: nextSub, tab: targetTab, fallbackFrom: fallback ? String(requestedId) : undefined };
    callHook(deps.onTabEnter, enterPayload);
    if (targetTab) callHook(targetTab.onEnter, enterPayload);
    return true;
  }

  // 初始化默认页 DOM 高亮（不发事件、不调钩子）
  if (initialTab) applyDom(initialTab, null);

  function back() {
    // 1. 弹窗优先
    if (popManager && typeof popManager.handleBack === 'function' && popManager.handleBack()) return true;
    // 2. 半框次之
    if (sheetManager && typeof sheetManager.handleBack === 'function' && sheetManager.handleBack()) return true;
    // 3. 二级路由栈 / 子视图栈
    if (routeStack.length > 1) {
      routeStack.pop();
      const prevEntry = routeStack[routeStack.length - 1];
      transitionTo(prevEntry.tabId, {
        subView: prevEntry.subView,
        reason: 'back',
        stackOp: 'none',
      });
      return true;
    }
    // 4. parentMap 父页（父页本身若是 alias 也会解析到真实 tab）
    const parentRaw = parentMap[state.tabId];
    if (parentRaw != null) {
      const parentTab = findTab(parentRaw);
      const targetParent = parentTab ? String(parentTab.id) : String(parentRaw);
      if (targetParent !== state.tabId && findTab(targetParent)) {
        transitionTo(targetParent, { reason: 'back-parent', stackOp: 'replace' });
        return true;
      }
    }
    // 5. 回默认页
    const def = defaultIdResolved();
    if (def != null && state.tabId !== def) {
      transitionTo(def, { reason: 'back-default', stackOp: 'replace' });
      return true;
    }
    return false;
  }

  return {
    go(tabId, opts = {}) {
      return transitionTo(tabId, { ...opts, reason: opts.reason || 'go', stackOp: opts.replace ? 'replace' : 'push' });
    },

    pushSub(subId, opts = {}) {
      const sub = subId == null ? '' : String(subId);
      routeStack.push({ tabId: state.tabId, subView: sub });
      state = { tabId: state.tabId, subView: sub };
      const tab = findTab(state.tabId);
      applyDom(tab, sub, opts);
      emitBus(TOPICS.PAGE_CHANGED, {
        from: state.tabId,
        to: state.tabId,
        reason: opts.reason || 'pushSub',
        subView: sub,
      });
      return this.current();
    },

    back,
    handleBack: back,

    current() {
      return { tabId: state.tabId, subView: state.subView };
    },

    canGoBack() {
      if (popManager && typeof popManager.activeCount === 'function' && popManager.activeCount() > 0) return true;
      if (sheetManager && typeof sheetManager.isOpen === 'function' && sheetManager.isOpen()) return true;
      return !!(routeStack.length > 1 || state.subView || parentMap[state.tabId] != null || (state.tabId !== defaultIdResolved()));
    },

    /** 外部延迟注入 popManager / sheetManager（启动顺序有依赖时也能保持 弹窗>半框>二级页 优先级） */
    setPopManager(pm) { popManager = pm || null; },
    setSheetManager(sm) { sheetManager = sm || null; },
    resolveTab(id) {
      const t = findTab(id);
      return t ? t.id : null;
    },
    get warnings() { return warnings; },
    history() { return routeStack.map((x) => ({ ...x })); },
  };
}
