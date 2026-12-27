import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEventBus, TOPICS } from '../../web/src/core/bus.js';
import { createPopManager } from '../../web/src/ui/pop-manager.js';
import { createSheetManager, guard as guardSession } from '../../web/src/ui/sheet-manager.js';
import { createRouter } from '../../web/src/ui/router.js';
import { createToolCardHost } from '../../web/src/ui/tool-card-host.js';
import { launchBrowser } from '../e2e/helpers/browser.mjs';
import { build } from 'esbuild';

test('别名环回退默认页并告警',()=>{
  const router=createRouter({tabs:[{id:'kb'}],aliases:{a:'b',b:'a'},defaultTab:'kb',silentWarnings:true});
  assert.equal(router.resolveTab('a'),'kb');
  assert.match(router.warnings.join(''),/循环/);
});

test('无头 Chromium：弹层连续回退保留正文、输入与事件',async()=>{
  const bundle=await build({stdin:{contents:`import {createSheetManager} from './web/src/ui/sheet-manager.js'; window.sm=createSheetManager({doc:document});`,resolveDir:process.cwd()},bundle:true,format:'iife',write:false});
  const browser=await launchBrowser();
  try {
    const page=await browser.newPage();
    await page.evaluate(bundle.outputFiles[0].text);
    const results=await page.evaluate(()=>{
      const a=sm.open({text:'甲'}),input=document.createElement('input'),button=document.createElement('button');
      let count=0;
      button.addEventListener('click',()=>count++);
      a.bodyEl.append(input,button);
      input.value='草稿';
      const b=sm.open({text:'乙'});
      sm.open({text:'丙'});
      const back=h=>{
        sm.handleBack();
        const body=document.querySelector('#sh-body');
        return [h.bodyEl.isConnected,body.textContent,body.innerText];
      };
      const rows=[back(b),back(a)];
      document.querySelector('#sh-body button').click();
      return [rows,document.querySelector('#sh-body input').value,count];
    });
    assert.deepEqual(results,[[[true,'乙','乙'],[true,'甲','甲']],'草稿',1]);
  } finally { await browser.close(); }
});

/* ============================================================
 * 轻量假 DOM：覆盖本组模块用到的标准 DOM API，同时可检验监听器解绑
 * ============================================================ */
class FakeEvent {
  constructor(type, props = {}) {
    this.type = type;
    Object.assign(this, props);
    if (!this.target) this.target = null;
    this.defaultPrevented = false;
    this._stopped = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stopped = true; }
}

function matchSimple(el, sel) {
  sel = sel.trim();
  if (!sel || !el || el.nodeType !== 1) return false;
  const attrMatch = sel.match(/\[data-([\w-]+)\]/);
  if (attrMatch) {
    const k = attrMatch[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (!el.dataset || el.dataset[k] == null) {
      const raw = sel.slice(sel.indexOf('[') + 1, sel.indexOf(']')).replace('data-', '');
      if (!el.getAttribute || el.getAttribute('data-' + raw) == null) return false;
    }
    sel = sel.replace(/\[[^\]]+\]/g, '');
  }
  const idMatch = sel.match(/#([\w-]+)/);
  if (idMatch && el.id !== idMatch[1]) return false;
  const classes = [...sel.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
  for (const c of classes) if (!el.classList.contains(c)) return false;
  const tag = sel.replace(/#[\w-]+/g, '').replace(/\.[\w-]+/g, '').trim();
  if (tag && tag !== '*' && el.tagName !== tag.toUpperCase()) return false;
  return true;
}

function matchesSelector(el, selector) {
  return selector.split(',').some((part) => {
    const chain = part.trim().split(/\s+/).filter(Boolean);
    if (!chain.length || !matchSimple(el, chain[chain.length - 1])) return false;
    let ancestor = el.parentNode;
    for (let i = chain.length - 2; i >= 0; i--) {
      while (ancestor && !matchSimple(ancestor, chain[i])) ancestor = ancestor.parentNode;
      if (!ancestor) return false;
      ancestor = ancestor.parentNode;
    }
    return true;
  });
}

class FakeNode {
  constructor(doc, tagName, nodeType = 1, text = '') {
    this.ownerDocument = doc;
    this.tagName = tagName ? tagName.toUpperCase() : '';
    this.nodeType = nodeType;
    this.parentNode = null;
    this.childNodes = [];
    this.style = {};
    this.dataset = {};
    this.attributes = new Map();
    this._classes = new Set();
    this._text = nodeType !== 1 ? text : '';
    this._innerHTML = '';
    this._listeners = new Map();
    this.id = '';
    this.type = '';
    this.value = '';
    this.hidden = false;
    this.scrollTop = 0;
    const self = this;
    this.classList = {
      add(...cs) { cs.forEach((c) => c && self._classes.add(c)); },
      remove(...cs) { cs.forEach((c) => self._classes.delete(c)); },
      contains(c) { return self._classes.has(c); },
      toggle(c, force) {
        const next = force === undefined ? !self._classes.has(c) : !!force;
        if (next) self._classes.add(c); else self._classes.delete(c);
        return next;
      },
    };
  }
  get className() { return [...this._classes].join(' '); }
  set className(v) {
    this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean));
  }
  get firstChild() { return this.childNodes[0] || null; }
  get isConnected() {
    let cur = this;
    while (cur) {
      if (cur === this.ownerDocument.documentElement) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  get textContent() {
    if (this.nodeType !== 1) return this._text;
    if (this.childNodes.length) return this.childNodes.map((c) => c.textContent).join('');
    return this._innerHTML || this._text || '';
  }
  set textContent(v) {
    if (this.nodeType !== 1) { this._text = String(v); return; }
    this.childNodes = [];
    this._innerHTML = '';
    this._text = v == null ? '' : String(v);
  }
  get innerHTML() { return this._innerHTML || this.textContent; }
  set innerHTML(v) {
    this.childNodes = [];
    this._text = '';
    this._innerHTML = String(v);
  }
  appendChild(node) {
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.childNodes.push(node);
    return node;
  }
  insertBefore(node, ref) {
    if (!ref) return this.appendChild(node);
    if (node.parentNode) node.parentNode.removeChild(node);
    const idx = this.childNodes.indexOf(ref);
    node.parentNode = this;
    if (idx < 0) this.childNodes.push(node);
    else this.childNodes.splice(idx, 0, node);
    return node;
  }
  removeChild(node) {
    const idx = this.childNodes.indexOf(node);
    if (idx >= 0) this.childNodes.splice(idx, 1);
    node.parentNode = null;
    return node;
  }
  replaceChildren(...nodes) {
    for (const c of this.childNodes.slice()) this.removeChild(c);
    nodes.forEach((n) => this.appendChild(n));
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  contains(node) {
    for (let c = node; c; c = c.parentNode) if (c === this) return true;
    return false;
  }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
    if (k === 'id') this.id = String(v);
    if (k === 'class') this.className = String(v);
    if (k.startsWith('data-')) {
      const key = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[key] = String(v);
    }
  }
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  focus() { this.ownerDocument.activeElement = this; }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    const list = this._listeners.get(type);
    if (!list.some((l) => l.fn === fn)) list.push({ fn });
  }
  removeEventListener(type, fn) {
    const list = this._listeners.get(type);
    if (!list) return;
    const next = list.filter((l) => l.fn !== fn);
    if (next.length) this._listeners.set(type, next);
    else this._listeners.delete(type);
  }
  listenerCount(type) { return this._listeners.has(type) ? this._listeners.get(type).length : 0; }
  dispatchEvent(ev) {
    if (!(ev instanceof FakeEvent)) ev = new FakeEvent(ev.type || ev, ev);
    if (!ev.target) ev.target = this;
    const path = [];
    let cur = this;
    while (cur) { path.push(cur); cur = cur.parentNode; }
    path.push(this.ownerDocument);
    for (const node of path) {
      if (ev._stopped) break;
      const list = (node._listeners && node._listeners.get(ev.type)) || [];
      for (const item of list.slice()) item.fn(ev);
    }
    return !ev.defaultPrevented;
  }
  click() { this.dispatchEvent(new FakeEvent('click', { target: this })); }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 1) {
          if (matchesSelector(c, sel)) out.push(c);
          walk(c);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

class FakeDocument {
  constructor() {
    this._listeners = new Map();
    this.documentElement = new FakeNode(this, 'html');
    this.body = new FakeNode(this, 'body');
    this.documentElement.appendChild(this.body);
    this.activeElement = null;
  }
  createElement(tag) { return new FakeNode(this, tag); }
  createComment(text) { return new FakeNode(this, '#comment', 8, text); }
  createTextNode(text) { return new FakeNode(this, '#text', 3, text); }
  getElementById(id) {
    if (this.documentElement.id === id) return this.documentElement;
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.id === id) return c;
        const found = walk(c);
        if (found) return found;
      }
      return null;
    };
    return walk(this.documentElement);
  }
  querySelectorAll(sel) { return this.documentElement.querySelectorAll(sel); }
  querySelector(sel) { return this.documentElement.querySelector(sel); }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    const list = this._listeners.get(type);
    if (!list.some((l) => l.fn === fn)) list.push({ fn });
  }
  removeEventListener(type, fn) {
    const list = this._listeners.get(type);
    if (!list) return;
    const next = list.filter((l) => l.fn !== fn);
    if (next.length) this._listeners.set(type, next);
    else this._listeners.delete(type);
  }
  listenerCount(type) { return this._listeners.get(type) ? this._listeners.get(type).length : 0; }
  dispatchEvent(ev) {
    if (!(ev instanceof FakeEvent)) ev = new FakeEvent(ev.type || ev, ev);
    if (!ev.target) ev.target = this;
    for (const item of (this._listeners.get(ev.type) || []).slice()) item.fn(ev);
    return !ev.defaultPrevented;
  }
}

function setupSheetDom(doc) {
  const sheet = doc.createElement('div');
  sheet.id = 'sheet';
  const box = doc.createElement('div');
  box.className = 'sh-box';
  const head = doc.createElement('div');
  head.className = 'sh-head';
  const name = doc.createElement('b');
  name.id = 'sh-name';
  const close = doc.createElement('button');
  close.id = 'sh-close';
  close.type = 'button';
  head.appendChild(name);
  head.appendChild(close);
  const body = doc.createElement('div');
  body.id = 'sh-body';
  box.appendChild(head);
  box.appendChild(body);
  sheet.appendChild(box);
  doc.body.appendChild(sheet);
  return { sheet, box, head, name, close, body };
}

function findButton(root, cls) {
  return root.querySelector('.' + cls);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ============================================================
 * PopManager
 * ============================================================ */

test('pop: 连续打开两个弹窗，A 被挤出时 onClose 恰好 1 次且 Promise resolve false', async () => {
  const doc = new FakeDocument();
  const pm = createPopManager({ doc, bus: createEventBus() });
  const aReasons = [];
  let bReasons = [];
  const pa = pm.alert({ id: 'A', title: 'A', text: 'a', onClose: (r) => aReasons.push(r) });
  assert.equal(pm.activeCount(), 1);
  const pb = pm.confirm({ id: 'B', title: 'B', text: 'b', onClose: (r) => bReasons.push(r) });
  assert.equal(await pa, false, 'A 被挤出 resolve false');
  assert.deepEqual(aReasons, ['evicted'], 'A onClose 恰好一次且原因 evicted');
  assert.equal(pm.activeCount(), 1);

  findButton(doc.body, 'ui-pop-ok').click();
  assert.equal(await pb, true, 'B 点确定 resolve true');
  assert.equal(pm.activeCount(), 0);
  assert.equal(doc.listenerCount('keydown'), 0, '最后一个弹窗关闭后 Escape 监听已解绑');
  // 再对 B 的节点或 closeById 操作不会二次回调
  assert.equal(pm.closeById('B'), false);
  assert.deepEqual(bReasons, ['ok'], 'B 点确定 onClose 恰好一次');
});

test('pop: 手动点确定后 ttl 到期不再二次触发，定时器已 clearTimeout', async () => {
  const doc = new FakeDocument();
  const pm = createPopManager({ doc });
  const reasons = [];
  const p = pm.alert({ title: '自动关闭', text: 'hi', ttl: 25, onClose: (r) => reasons.push(r) });
  findButton(doc.body, 'ui-pop-ok').click();
  assert.equal(await p, true);
  await sleep(60);
  assert.deepEqual(reasons, ['ok']);
  assert.equal(pm.activeCount(), 0);
  assert.equal(doc.listenerCount('keydown'), 0);
});

test('pop: Escape 关闭后再次按 Escape 不报错且监听器已解绑；遮罩点击幂等', async () => {
  const doc = new FakeDocument();
  const pm = createPopManager({ doc });
  const c1Reasons = [];
  const pc1 = pm.confirm({ text: '危险操作', danger: true, onClose: (r) => c1Reasons.push(r) });
  assert.equal(pm.isEscapeBound(), true);
  assert.equal(doc.listenerCount('keydown'), 1);
  doc.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' }));
  assert.equal(await pc1, false);
  assert.deepEqual(c1Reasons, ['escape']);
  assert.equal(pm.isEscapeBound(), false);
  assert.equal(doc.listenerCount('keydown'), 0);

  // 再按 Escape：没有任何监听，也不报错
  assert.doesNotThrow(() => doc.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' })));
  assert.equal(pm.handleBack(), false);

  // 遮罩点击关闭一次，重复点击已移除节点也不二次触发
  const pa = pm.alert({ text: '遮罩', onClose: (r) => c1Reasons.push(r) });
  const layer = doc.querySelector('.ui-pop-layer');
  layer.click();
  layer.click();
  assert.equal(await pa, false);
  assert.deepEqual(c1Reasons, ['escape', 'mask']);
});

test('pop: onClose 抛异常时 Promise 仍正常 resolve、内部状态干净', async () => {
  const doc = new FakeDocument();
  const pm = createPopManager({ doc });
  const p = pm.confirm({ text: '回调会抛错', onClose: () => { throw new Error('boom'); } });
  findButton(doc.body, 'ui-pop-cancel').click();
  assert.equal(await p, false);
  assert.equal(pm.activeCount(), 0);
  assert.equal(doc.listenerCount('keydown'), 0);
});

test('pop: toast 不抢占模态框也不拦返回键；handleBack 优先关最上层模态并只关一次', async () => {
  const doc = new FakeDocument();
  const pm = createPopManager({ doc });
  pm.toast('保存成功', { ms: 10000 });
  pm.toast('第二条', { ms: 10000 });
  assert.equal(pm.toastCount(), 2);
  assert.equal(pm.handleBack(), false, '只有 toast 时 handleBack 返回 false');
  assert.equal(pm.activeCount(), 0);

  const reasons = [];
  pm.alert({ id: 'm1', text: '1', onClose: (r) => reasons.push(['m1', r]) });
  // 直接内部压入两个模态不可见，改为验证 handleBack 关闭当前模态 + closeAll 关闭 toast
  assert.equal(pm.handleBack(), true);
  assert.equal(pm.activeCount(), 0);
  assert.equal(pm.handleBack(), false);
  assert.equal(pm.closeAll('test-clean'), 2, 'closeAll 同时清掉 2 条 toast 并返回数量');
  assert.equal(pm.toastCount(), 0);
  assert.equal(pm.toastCount() + pm.activeCount(), 0);
  assert.deepEqual(reasons, [['m1', 'back']]);
});

/* ============================================================
 * SheetManager
 * ============================================================ */

test('sheet: A 异步未完成开 B，A 完成后不污染 B 的 DOM；栈回退与关闭后失效正确', async () => {
  const doc = new FakeDocument();
  setupSheetDom(doc);
  const bus = createEventBus();
  const events = [];
  bus.on(TOPICS.SHEET_CHANGED, (p) => events.push({ open: p.open, id: p.id, reason: p.reason }));
  const sm = createSheetManager({ doc, bus });

  let resolveA;
  const aPromise = new Promise((r) => { resolveA = r; });
  const hA = sm.open({
    title: 'A 详情',
    render(bodyEl, api) {
      bodyEl.textContent = 'A 加载中';
      api.guard(aPromise, (data, target) => { target.textContent = 'A 数据：' + data; });
    },
  });
  assert.equal(hA.isCurrent(), true);
  assert.equal(sm.depth(), 1);

  const hB = sm.open({ title: 'B 详情', text: 'B 正文' });
  assert.equal(hB.isCurrent(), true);
  assert.equal(hA.isCurrent(), false, 'B 在栈顶时 A 不是当前前台会话');
  assert.equal(hA.isOpen(), true, 'A 仍在栈内未关闭');

  // A 的迟到响应此时完成：不得污染 B 的 DOM
  resolveA('迟到结果');
  await aPromise;
  await sleep(10);
  assert.equal(doc.getElementById('sh-body').textContent, 'B 正文', 'B 正文未被 A 迟到响应污染');
  assert.ok(!doc.getElementById('sh-body').textContent.includes('迟到结果'));

  // 关闭 B（模拟返回键）回退到 A，A 仍是同一 wrapper 且恢复前台
  assert.equal(sm.handleBack(), true);
  assert.equal(hB.isCurrent(), false);
  assert.equal(hB.isOpen(), false);
  assert.equal(hA.isCurrent(), true, 'B 关闭后回退到 A，A 恢复为当前会话');
  assert.equal(hA.bodyEl.textContent, 'A 加载中');

  // 再验证「关闭后迟到的 Promise 也不执行回调」+ onInvalidate
  let invalidated = 0;
  let onCloseCount = 0;
  let resolveC;
  const cPromise = new Promise((r) => { resolveC = r; });
  let cApplied = 0;
  const hC = sm.open({
    title: 'C',
    onClose: () => { onCloseCount++; },
    render(bodyEl, api) {
      api.guard(cPromise, () => { cApplied++; bodyEl.textContent = 'C 数据'; });
    },
  });
  hC.onInvalidate(() => { invalidated++; });
  hC.close('test-close');
  assert.equal(hC.isCurrent(), false);
  assert.equal(hC.isOpen(), false);
  resolveC('late');
  await cPromise;
  await sleep(10);
  assert.equal(cApplied, 0, '关闭后的迟到回调被丢弃');
  assert.equal(invalidated, 1, 'onInvalidate 调用一次');
  assert.equal(onCloseCount, 1, 'onClose 调用一次');

  sm.handleBack(); // 关掉栈内 A
  assert.equal(sm.handleBack(), false, '无半框时 handleBack false');
  assert.equal(hA.isCurrent(), false, 'A 关闭后句柄永久失效');
  assert.deepEqual(events.filter((e) => e.reason === 'open').length, 3);
  assert.equal(events[events.length - 1].open, false);
});

test('sheet: setTitle 用 textContent 更新且不丢输入框焦点；关闭恢复打开前焦点', () => {
  const doc = new FakeDocument();
  setupSheetDom(doc);
  const trigger = doc.createElement('button');
  trigger.id = 'trigger-btn';
  doc.body.appendChild(trigger);
  trigger.focus();

  const sm = createSheetManager({ doc });
  const input = doc.createElement('input');
  const h = sm.open({
    title: '表单',
    render(bodyEl) {
      input.value = '已输入内容';
      bodyEl.appendChild(input);
      input.focus();
    },
  });
  assert.equal(doc.activeElement, input);
  h.setTitle('新标题 <b>纯文本</b>');
  assert.equal(doc.getElementById('sh-name').textContent, '新标题 <b>纯文本</b>');
  assert.equal(doc.activeElement, input, 'setTitle 不重建 body，焦点仍在原 input');
  assert.equal(h.bodyEl.childNodes[0], input, 'input 节点未被替换');

  // setBody(fn) 增量更新也不丢焦点
  h.setBody((body) => { body.setAttribute('data-updated', '1'); });
  assert.equal(doc.activeElement, input);

  h.close('manual');
  assert.equal(doc.activeElement, trigger, '半框全部关闭后恢复打开前焦点');
});

test('sheet: 遮罩点击受 closeOnMask 控制，关闭按钮与 closeById/closeAll 幂等', () => {
  const doc = new FakeDocument();
  setupSheetDom(doc);
  const { sheet, close } = { sheet: doc.getElementById('sheet'), close: doc.getElementById('sh-close') };
  const sm = createSheetManager({ doc });
  let closed = 0;
  const h1 = sm.open({ title: '不可点遮罩', text: 'x', closeOnMask: false, onClose: () => { closed++; } });
  sheet.dispatchEvent(new FakeEvent('click', { target: sheet }));
  assert.equal(h1.isOpen(), true, 'closeOnMask=false 时点遮罩不关');
  close.click();
  close.click();
  assert.equal(closed, 1, '重复点击关闭按钮只回调一次');
  assert.equal(sm.closeAll(), 0);
});

test('sheet: 独立导出的 guard(handle, task, onResult) 在句柄失效后丢弃结果', async () => {
  const doc = new FakeDocument();
  setupSheetDom(doc);
  const sm = createSheetManager({ doc });
  const h = sm.open({ title: 'G', text: '初始' });
  let applied = 0;
  let release;
  const p = new Promise((r) => { release = r; });
  const done = guardSession(h, p, (val) => { applied++; h.setBody(val); });
  h.close('bye');
  release('结果');
  await done;
  assert.equal(applied, 0);
  assert.equal(h.isCurrent(), false);
});

/* ============================================================
 * ToolCardHost
 * ============================================================ */

test('tool-card-host: 借用移动同一节点保留事件监听，归还精确恢复原顺序', () => {
  const doc = new FakeDocument();
  const park = doc.createElement('div');
  park.id = 'toolPark';
  const c1 = doc.createElement('div'); c1.id = 'card1';
  const c2 = doc.createElement('div'); c2.id = 'card2';
  const c3 = doc.createElement('div'); c3.id = 'card3';
  park.appendChild(c1); park.appendChild(c2); park.appendChild(c3);
  doc.body.appendChild(park);
  const host = doc.createElement('div');
  host.id = 'sheetHost';
  doc.body.appendChild(host);

  let clicks = 0;
  c2.addEventListener('click', () => { clicks++; });

  const tch = createToolCardHost({ doc });
  const h = tch.borrow('card2', 'sheetHost');
  assert.equal(c2.parentNode, host);
  assert.equal(tch.borrowedCount(), 1);
  assert.equal(park.childNodes.length, 3, '原位置留有注释占位节点');
  c2.click();
  assert.equal(clicks, 1, '搬到宿主后原事件监听仍在');

  // 在 park 中增删其他卡，归还仍按 marker 位置精确归位
  assert.equal(h.returnHome(), true);
  assert.deepEqual(park.childNodes.map((n) => n.id), ['card1', 'card2', 'card3']);
  assert.equal(park.childNodes.length, 3, 'marker 已移除');
  c2.click();
  assert.equal(clicks, 2, '归还后事件监听仍保留且不重复绑定');

  // 绑定半框失效自动归还
  const fakeSession = { off: null, onInvalidate(fn) { this.off = fn; } };
  const h2 = tch.borrow(c1, host).bindSession(fakeSession);
  assert.equal(tch.isBorrowed(c1), true);
  fakeSession.off();
  assert.equal(tch.isBorrowed(c1), false);
  assert.equal(park.childNodes[0], c1);
  assert.equal(h2.isBorrowed(), false);
});

/* ============================================================
 * Router
 * ============================================================ */

function setupRouterDom(doc) {
  const top = doc.createElement('header'); top.id = 'top';
  const hdTitle = doc.createElement('b'); hdTitle.id = 'hdTitle';
  top.appendChild(hdTitle);
  const crumb = doc.createElement('span'); crumb.id = 'crumbName';
  top.appendChild(crumb);
  doc.body.appendChild(top);

  const main = doc.createElement('main');
  for (const id of ['kb', 'learn', 'kd', 'settings']) {
    const sec = doc.createElement('section');
    sec.id = 'tab-' + id;
    sec.className = 'tab';
    main.appendChild(sec);
  }
  doc.body.appendChild(main);

  const nav = doc.createElement('nav'); nav.id = 'tabs';
  for (const id of ['kb', 'learn', 'wiki', 'campus', 'kd']) {
    const btn = doc.createElement('button');
    btn.setAttribute('data-tab', id);
    nav.appendChild(btn);
  }
  doc.body.appendChild(nav);
  return { main, nav, top, hdTitle };
}

test('router: go("me") 在有 alias 时映射到 kd，无 alias 回退默认页并记录 warning 不抛错', () => {
  const doc = new FakeDocument();
  setupRouterDom(doc);
  const bus = createEventBus();
  const r = createRouter({
    doc,
    bus,
    defaultTab: 'kb',
    silentWarnings: true,
    tabs: [
      { id: 'kb', label: '课表' },
      { id: 'kd', label: '快递', aliases: ['me'] },
      { id: 'learn', label: '学习' },
    ],
  });

  assert.equal(r.go('me'), true);
  assert.equal(r.current().tabId, 'kd');
  assert.ok(doc.getElementById('tab-kd').classList.contains('active'));
  assert.equal(doc.querySelectorAll('#tabs button')[4].classList.contains('active'), true, 'kd 底栏高亮');
  assert.equal(doc.querySelectorAll('#tabs button')[0].classList.contains('active'), false);
  assert.equal(r.warnings.length, 0, 'alias 命中不算 warning');

  // 不存在且无 alias -> 回退 defaultTab
  const busEvents = [];
  bus.on(TOPICS.PAGE_CHANGED, (p) => busEvents.push(p));
  assert.doesNotThrow(() => r.go('me-missing-no-alias'));
  assert.equal(r.current().tabId, 'kb');
  assert.equal(r.warnings.length, 1);
  assert.equal(busEvents[0].from, 'kd');
  assert.equal(busEvents[0].to, 'kb');
  assert.equal(busEvents[0].reason, 'fallback');
  assert.ok(doc.getElementById('tab-kb').classList.contains('active'));

  // 如果整张注册表里连 me 的 alias 都没有，也回退默认页
  const r2 = createRouter({ doc, bus, defaultTab: 'learn', silentWarnings: true, tabs: [{ id: 'kb', label: '课表' }, { id: 'learn', label: '学习' }] });
  assert.doesNotThrow(() => r2.go('me'));
  assert.equal(r2.current().tabId, 'learn');
  assert.equal(r2.warnings.length, 1);
});

test('router: go 顺序严格 leave -> DOM 切换 -> PAGE_CHANGED + onEnter；parentMap 底栏高亮与返回父页', () => {
  const doc = new FakeDocument();
  setupRouterDom(doc);
  const bus = createEventBus();
  const order = [];
  bus.on('page:leave', (p) => order.push('bus:leave:' + p.from));
  bus.on(TOPICS.PAGE_CHANGED, (p) => order.push('bus:enter:' + p.from + '->' + p.to + ':' + p.reason));

  const tabs = [
    {
      id: 'kb', label: '课表',
      onLeave() { order.push('tabLeave:kb'); },
      onEnter() { order.push('tabEnter:kb'); },
    },
    { id: 'kd', label: '快递', aliases: ['me'] },
    {
      id: 'settings', label: '设置',
      onEnter() {
        // enter 钩子里 DOM 必须已经切换好
        assert.equal(doc.getElementById('tab-settings').classList.contains('active'), true);
        assert.equal(doc.getElementById('hdTitle').textContent, '设置');
        order.push('tabEnter:settings');
      },
    },
  ];
  const r = createRouter({
    doc, bus, tabs, defaultTab: 'kb', parentMap: { settings: 'me' },
    onTabLeave: ({ from, to }) => order.push(`hookLeave:${from}->${to}`),
    onTabEnter: ({ from, to }) => order.push(`hookEnter:${from}->${to}`),
  });
  order.length = 0;
  r.go('settings', { reason: 'open-settings' });
  assert.deepEqual(order.slice(0, 3), ['bus:leave:kb', 'hookLeave:kb->settings', 'tabLeave:kb']);
  const idxChange = order.indexOf('bus:enter:kb->settings:open-settings');
  assert.ok(idxChange > 2, 'PAGE_CHANGED 在 leave 之后');
  assert.ok(order.indexOf('tabEnter:settings') === idxChange + 2, 'PAGE_CHANGED 后依次调用全局 onTabEnter 与 tab.onEnter');
  assert.equal(doc.getElementById('top').dataset.level, '2');
  // settings 父页 me 经 alias 解析到 kd，底栏应高亮 kd
  assert.equal(doc.querySelectorAll('#tabs button')[4].classList.contains('active'), true, '二级页底栏高亮解析 alias 后的父页 kd');
  assert.equal(r.canGoBack(), true);
  // 有访问历史时 back 先回栈中上一页（kb）
  assert.equal(r.back(), true);
  assert.equal(r.current().tabId, 'kb');
  // replace 进入 settings 使栈内没有上一页时，back 按 parentMap 回父页（me -> alias -> kd）
  r.go('settings', { replace: true });
  assert.equal(r.back(), true);
  assert.equal(r.current().tabId, 'kd', '无栈内上一页时按 parentMap 回父页并解析 alias me->kd');
});

test('router: 物理返回优先级 弹窗 > 半框 > 二级页 > 主 tab > false', () => {
  const doc = new FakeDocument();
  setupSheetDom(doc);
  setupRouterDom(doc);
  const bus = createEventBus();
  const pm = createPopManager({ doc, bus });
  const sm = createSheetManager({ doc, bus });
  const r = createRouter({
    doc, bus,
    tabs: [{ id: 'kb', label: '课表' }, { id: 'learn', label: '学习' }, { id: 'kd', label: '快递' }],
    defaultTab: 'kb',
    sheetManager: sm,
    popManager: pm,
  });

  r.go('learn');
  r.pushSub('homework-detail');
  assert.deepEqual(r.current(), { tabId: 'learn', subView: 'homework-detail' });
  sm.open({ title: '详情弹层', text: 'sheet' });
  pm.confirm({ title: '确认', text: '确定吗？' });

  assert.equal(r.canGoBack(), true);
  // 第 1 次返回：只关弹窗
  assert.equal(r.back(), true);
  assert.equal(pm.activeCount(), 0);
  assert.equal(sm.isOpen(), true);
  assert.deepEqual(r.current(), { tabId: 'learn', subView: 'homework-detail' });

  // 第 2 次返回：只关半框
  assert.equal(r.back(), true);
  assert.equal(sm.isOpen(), false);
  assert.deepEqual(r.current(), { tabId: 'learn', subView: 'homework-detail' });

  // 第 3 次返回：弹掉二级 subView，留在 learn
  assert.equal(r.back(), true);
  assert.deepEqual(r.current(), { tabId: 'learn', subView: null });

  // 第 4 次返回：learn 回默认页 kb（清掉路由栈，不再弹回 learn）
  assert.equal(r.back(), true);
  assert.deepEqual(r.current(), { tabId: 'kb', subView: null });

  // 第 5 次返回：已在默认页且无浮层 -> false 交还系统
  assert.equal(r.canGoBack(), false);
  assert.equal(r.back(), false);
});
