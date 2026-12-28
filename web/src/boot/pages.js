/**
 * 页面总装（boot）：创建 16 个页面实例并按顺序 mount，构建路由与页签钩子，
 * 绑定 shell 里没有页面模块接管的静态入口（设置/我的/帮助/声明/教程等）。
 */
import { createRouter } from '../ui/router.js';
import { initThemePage } from '../ui/theme/index.js';
import * as ACADEMIC from '../ui/academic/index.js';
import * as CAMPUS from '../ui/campus/index.js';
import { renderGuide } from './tutorial.js';

const EXTRA_TABS = [
  { id: 'me', label: '我的' },
  { id: 'settings', label: '设置' },
  { id: 'guide', label: '使用帮助' },
  { id: 'about', label: '关于本软件' },
  { id: 'admin', label: '管理控制台' },
];

const PARENT_MAP = { about: 'me', admin: 'me', guide: 'me', settings: 'me' };

export function createPages({ ctx, bus, doc, win, errors, hooks = {} }) {
  const $ = (id) => doc.getElementById(id);
  const record = (where, e) => {
    errors.push({ where, message: String((e && e.stack) || e) });
    try { console.error('[boot]', where, e); } catch { /* 忽略 */ }
  };
  const pages = {};
  const tabHooks = {};

  function init(key, fn) {
    try {
      const p = fn(ctx);
      if (p) pages[key] = p;
      return p || null;
    } catch (e) { record('init:' + key, e); return null; }
  }
  function mount(key) {
    const p = pages[key];
    if (!p) return null;
    try { if (typeof p.mount === 'function') p.mount(); } catch (e) { record('mount:' + key, e); }
    return p;
  }
  function registerHook(tabId, key) {
    if (!tabHooks[tabId]) tabHooks[tabId] = [];
    const p = pages[key];
    if (p) tabHooks[tabId].push(p);
  }
  function runHooks(tabId, kind, payload) {
    for (const p of tabHooks[tabId] || []) {
      try {
        const fn = kind === 'enter' ? p.onTabEnter : p.onTabLeave;
        if (typeof fn === 'function') fn(payload);
      } catch (e) { record('hook:' + tabId + ':' + kind, e); }
    }
  }

  // 1) 从底栏真实 DOM 构造一级页签
  const navButtons = Array.from(doc.querySelectorAll('#tabs button[data-tab]'));
  const primaryTabs = [];
  const tabs = [];
  for (const btn of navButtons) {
    const id = btn.getAttribute('data-tab');
    if (!id) continue;
    const span = btn.querySelector('span');
    const label = String((span && span.textContent) || btn.textContent || id).trim();
    primaryTabs.push(id);
    tabs.push({
      id, label, elId: 'tab-' + id,
      onEnter: (p) => runHooks(id, 'enter', p),
      onLeave: (p) => runHooks(id, 'leave', p),
    });
  }
  for (const extra of EXTRA_TABS) {
    if (tabs.some((t) => t.id === extra.id)) continue;
    tabs.push({
      id: extra.id, label: extra.label, elId: 'tab-' + extra.id,
      onEnter: (p) => runHooks(extra.id, 'enter', p),
      onLeave: (p) => runHooks(extra.id, 'leave', p),
    });
  }

  const router = createRouter({
    doc, bus, tabs, defaultTab: 'kb', parentMap: PARENT_MAP, aliases: {},
    sheetManager: ctx.sheet, popManager: ctx.pop,
  });
  ctx.router = router;
  ctx.getTabs = () => primaryTabs.slice();
  ctx.tabs = primaryTabs.slice();

  for (const btn of navButtons) {
    const id = btn.getAttribute('data-tab');
    if (!id) continue;
    btn.addEventListener('click', () => { try { router.go(id); } catch (e) { record('nav:' + id, e); } });
  }

  // 2) 学术页（课表/学习/成绩/待办/专注/提醒/日历导出/备份）
  init('schedule', ACADEMIC.initSchedulePage); mount('schedule');
  init('homework', ACADEMIC.initHomeworkPage); mount('homework');
  init('todo', ACADEMIC.initTodoPanel); mount('todo');
  init('focus', ACADEMIC.initFocusPanel); mount('focus');
  init('grades', ACADEMIC.initGradesPage); mount('grades');
  init('reminder', ACADEMIC.initReminderPanel); mount('reminder');
  init('ics', ACADEMIC.initIcsPanel); mount('ics');
  init('backup', ACADEMIC.initBackupPanel); mount('backup');

  // 3) 校园页（水卡/电费/快递/空教室/百科/更新/关于/管理）
  init('water', CAMPUS.initWaterView); mount('water');
  init('elec', CAMPUS.initElecView); mount('elec');
  init('kd', CAMPUS.initKdView); mount('kd');
  init('free', CAMPUS.initFreeView); mount('free');
  init('wiki', CAMPUS.initWikiView); mount('wiki');
  init('update', CAMPUS.initUpdateView); mount('update');
  init('about', CAMPUS.initAboutView); mount('about');
  init('admin', CAMPUS.initAdminView); mount('admin');

  // 4) 主题与皮肤（NOVA 器官视图需要 #wkno 等首屏内容已渲染，故最后挂载）
  const themePage = init('theme', initThemePage);
  if (themePage) {
    try {
      ctx.theme = themePage.theme;
      ctx.skin = themePage.skin;
      if (typeof themePage.mount === 'function') themePage.mount();
    } catch (e) { record('mount:theme', e); }
  }

  // 5) 页签 tab enter/leave 钩子映射
  registerHook('kb', 'schedule');
  registerHook('learn', 'homework'); registerHook('learn', 'todo'); registerHook('learn', 'focus'); registerHook('learn', 'reminder');
  registerHook('wiki', 'wiki');
  registerHook('campus', 'water'); registerHook('campus', 'elec'); registerHook('campus', 'free');
  registerHook('kd', 'kd');
  registerHook('about', 'about');
  registerHook('admin', 'admin');

  // 6) shell 静态入口绑定
  function on(id, fn) {
    const el = $(id);
    if (!el) return;
    el.addEventListener('click', (e) => { try { fn(e); } catch (err) { record('click:' + id, err); } });
  }
  // 「我的」入口（底栏最后一项是快递，旧版由顶栏圆钮进我的）
  let meBtn = $('meBtn');
  if (!meBtn) {
    const acts = doc.querySelector('.top-acts');
    if (acts) {
      meBtn = doc.createElement('button');
      meBtn.id = 'meBtn';
      meBtn.type = 'button';
      meBtn.className = 'pill top-set';
      meBtn.setAttribute('aria-label', '我的');
      meBtn.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8.2" r="3.4"/><path d="M4.8 20c.7-3.6 3.7-5.6 7.2-5.6s6.5 2 7.2 5.6"/></svg>';
      const topSet = $('topSet');
      if (topSet && topSet.parentNode === acts) acts.insertBefore(meBtn, topSet);
      else acts.appendChild(meBtn);
    }
  }
  if (meBtn) meBtn.addEventListener('click', () => router.go('me'));
  on('topSet', () => router.go('settings'));
  on('settingsBack', () => router.back());
  on('guideBack', () => router.back());
  on('rowGuide', () => router.go('guide'));
  on('rowSettings', () => router.go('settings'));
  on('rowSkin', () => router.go('settings'));
  on('rowChaoxing', () => ctx.bridge.call('openInApp', 'https://mooc1.chaoxing.com/'));
  on('rowEams', () => ctx.bridge.call('openInApp', 'https://qgjw.hamu.edu.cn/'));
  on('rowDisc', () => hooks.openPolicyPreview && hooks.openPolicyPreview());
  on('rowTut', () => hooks.openTutorialPreview && hooks.openTutorialPreview());
  on('rowCalendar', () => { try { pages.ics && pages.ics.open && pages.ics.open(); } catch (e) { record('ics', e); } });
  on('btnLogin', () => { try { ctx.bridge.call('openLogin'); } catch { /* 忽略 */ } });
  on('btnExitMe', () => { if (hooks.onExitMe) hooks.onExitMe(); });
  on('rowFree', () => { try { pages.free && pages.free.open && pages.free.open(); } catch (e) { record('free', e); } });

  // 使用帮助静态内容
  try { if ($('guideBody')) renderGuide(doc, $('guideBody')); } catch { /* 忽略 */ }

  // 「我的」页账号/登录状态文案
  function refreshMe() {
    try {
      const acc = ctx.account.get();
      const auth = ctx.authFlow.getState();
      const mask = (id) => (/^\d{6,20}$/.test(String(id || '')) ? String(id).slice(0, 2) + '****' + String(id).slice(-3) : '未登记');
      const set = (id, text) => { const n = $(id); if (n) n.textContent = text; };
      set('acctId', mask(acc.user || auth.id));
      set('acctRole', ({ verified: '已验证', pending: '待验证', anonymous: '未登录', rejected: '已停用', offline_local: '离线可用', denied: '已停用', expired: '已过期' })[auth.status] || '未登录');
      set('loginState', auth.status === 'verified' ? '已登录' : auth.status === 'offline_local' ? '离线可用（未联网核验）' : auth.status === 'denied' ? '已停用' : '未登录');
      set('whoami', mask(auth.id || acc.user));
    } catch { /* 忽略 */ }
  }
  try { bus.on('account:changed', refreshMe); bus.on('auth:changed', refreshMe); } catch { /* 忽略 */ }
  refreshMe();

  return { pages, router, refreshMe, tabHooks };
}
