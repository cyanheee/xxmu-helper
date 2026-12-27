/**
 * 半框（底部 Sheet / Drawer）会话管理器
 *
 * 采用「栈式多层半框」模型（非单层覆盖丢栈）：
 * - 每次 open() 压入一个新会话，每个会话拥有独立的 wrapper 节点（挂在 #sh-body 下），
 *   底层会话的 wrapper 暂时隐藏（display:none），顶层关闭后自动回退显示上一层。
 * - 句柄 handle.isCurrent() / api.isActive() 语义：
 *     会话未被关闭 **且** 当前位于栈顶（前台可见）时为 true。
 *   这样 A 被 B 盖住时 A 的迟到异步默认被 guard 丢弃，绝不会改写前台内容；
 *   B 关闭露出 A 后，若 A 的会话仍未关闭，A.isCurrent() 会重新为 true。
 *   handle.isOpen() 则表示「会话还活着（可能在栈内被盖住）」，关闭后永久为 false。
 * - 会话一旦关闭（按钮、遮罩、handle.close、handleBack、closeAll），立即：
 *   done=true -> AbortController.abort() -> 执行全部 onInvalidate 回调 -> 移除 wrapper ->
 *   调用一次 onClose(reason) -> 广播 TOPICS.SHEET_CHANGED。旧句柄此后永远失效。
 * - 防焦点丢失：setTitle 只改 textContent；setBody(fn) 把 wrapper 交给回调做增量 DOM 更新，
 *   不强制 innerHTML 清空。事件绑定只用 addEventListener，不动 onclick，由 destroy() 统一清理。
 */

import { TOPICS } from '../core/bus.js';

function removeNode(node) {
  if (!node) return;
  if (typeof node.remove === 'function') { node.remove(); return; }
  if (node.parentNode && typeof node.parentNode.removeChild === 'function') {
    node.parentNode.removeChild(node);
  }
}

function clearChildren(el) {
  if (!el) return;
  if (typeof el.replaceChildren === 'function') { el.replaceChildren(); return; }
  while (el.childNodes && el.childNodes.length) {
    const last = el.childNodes[el.childNodes.length - 1];
    if (typeof el.removeChild === 'function') el.removeChild(last);
    else break;
  }
}

function safeOn(el, type, fn) {
  if (!el || typeof el.addEventListener !== 'function') return () => {};
  el.addEventListener(type, fn);
  return () => {
    try { el.removeEventListener(type, fn); } catch { /* 忽略 */ }
  };
}

/**
 * 独立导出的 guard(handle, task, onResult?, onError?)，便于不在 render 回调内部时也能直接引用。
 * task 可以是 Promise 或返回 Promise/值的函数；只有 handle.isCurrent() 为 true 才调用 onResult。
 * 若未传 onResult 且 task 的返回值本身是函数，则在仍 current 时以 (handle.bodyEl) 调用它。
 */
export function guard(handle, task, onResult, onError) {
  let started;
  try {
    started = typeof task === 'function' ? task(() => !!(handle && handle.isCurrent()), handle) : task;
  } catch (err) {
    started = Promise.reject(err);
  }
  return Promise.resolve(started).then((val) => {
    if (!handle || !handle.isCurrent()) return undefined;
    try {
      if (typeof onResult === 'function') onResult(val, handle.bodyEl, handle);
      else if (typeof val === 'function') val(handle.bodyEl);
    } catch (err) {
      if (typeof onError === 'function') { try { onError(err); } catch { /* 忽略 */ } }
    }
    return val;
  }, (err) => {
    if (handle && handle.isCurrent() && typeof onError === 'function') {
      try { onError(err); } catch { /* 忽略 */ }
    }
    return undefined;
  });
}

export function createSheetManager({ doc, bus } = {}) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  if (!d) throw new Error('createSheetManager 需要可用的 doc');

  function mk(tag, cls, text, id) {
    const el = d.createElement(tag);
    if (cls) el.className = cls;
    if (id) el.id = id;
    if (text != null) el.textContent = String(text);
    return el;
  }

  // 兼容真实 DOM 结构：优先复用现有 #sheet / .sh-box / #sh-body
  let root = d.getElementById ? d.getElementById('sheet') : null;
  if (!root) {
    root = mk('div', 'ui-sheet-root', null, 'sheet');
    (d.body || d.documentElement || d).appendChild(root);
  }
  let box = root.querySelector ? root.querySelector('.sh-box') : null;
  if (!box) {
    box = mk('div', 'sh-box');
    root.appendChild(box);
  }
  let head = box.querySelector ? box.querySelector('.sh-head') : null;
  if (!head) {
    head = mk('div', 'sh-head');
    box.insertBefore(head, box.firstChild || null);
  }
  // 旧页面标题 id 是 sh-name，部分文档写 sh-title，两者都兼容
  let titleEl = d.getElementById('sh-title') || d.getElementById('sh-name') ||
    (head.querySelector ? head.querySelector('.sh-title, .sh-name') : null);
  if (!titleEl) {
    titleEl = mk('b', 'sh-title', '', 'sh-name');
    head.insertBefore(titleEl, head.firstChild || null);
  }
  let subEl = (box.querySelector && box.querySelector('.ui-sh-sub')) || null;
  let closeBtn = d.getElementById('sh-close') || (head.querySelector ? head.querySelector('button') : null);
  if (!closeBtn) {
    closeBtn = mk('button', 'pill ui-sh-close', '关闭', 'sh-close');
    closeBtn.type = 'button';
    head.appendChild(closeBtn);
  }
  let bodyContainer = d.getElementById('sh-body') || (box.querySelector ? box.querySelector('#sh-body, .sh-body') : null);
  if (!bodyContainer) {
    bodyContainer = mk('div', 'sh-body', null, 'sh-body');
    box.appendChild(bodyContainer);
  }

  const stack = [];
  const recByHandle = new WeakMap();
  let seq = 0;
  let savedFocus = null;
  let boxClasses = [];
  const cleanups = [];

  function emitSheet(reason, extra = {}) {
    if (!bus || typeof bus.emit !== 'function') return;
    const top = stack[stack.length - 1];
    try {
      bus.emit(TOPICS.SHEET_CHANGED, {
        open: stack.length > 0,
        depth: stack.length,
        id: top ? top.id : null,
        title: top ? top.title : '',
        reason,
        ...extra,
      });
    } catch { /* 总线异常不影响半框 */ }
  }

  function syncTopDom() {
    const top = stack[stack.length - 1] || null;
    for (const rec of stack) {
      const isTop = rec === top;
      if (!isTop && rec.wrapper.parentNode===bodyContainer) removeNode(rec.wrapper);
      if (isTop && rec.wrapper.parentNode!==bodyContainer) bodyContainer.appendChild(rec.wrapper);
      if (rec.wrapper.style) rec.wrapper.style.display = isTop ? '' : 'none';
      rec.wrapper.setAttribute?.('aria-hidden', isTop ? 'false' : 'true');
      rec.wrapper.classList?.toggle('active', isTop);
    }
    if (box && box.classList) {
      for (const c of boxClasses) box.classList.remove(c);
      boxClasses = [];
      if (top && top.className) {
        boxClasses = String(top.className).split(/\s+/).filter(Boolean);
        for (const c of boxClasses) box.classList.add(c);
      }
    }
    if (top) {
      root.classList?.add('on');
      root.setAttribute?.('aria-hidden', 'false');
      titleEl.textContent = String(top.title != null ? top.title : '');
      if (top.subtitle) {
        if (!subEl) {
          subEl = mk('div', 'ui-sh-sub');
          titleEl.parentNode && titleEl.parentNode.appendChild(subEl);
        }
        subEl.textContent = String(top.subtitle);
        if (subEl.style) subEl.style.display = '';
      } else if (subEl) {
        if (subEl.style) subEl.style.display = 'none';
      }
    } else {
      root.classList?.remove('on');
      root.setAttribute?.('aria-hidden', 'true');
      titleEl.textContent = '';
      if (subEl && subEl.style) subEl.style.display = 'none';
      for (const c of boxClasses) box.classList?.remove(c);
      boxClasses = [];
      // 栈已空，确保容器内没有遗留会话节点
      for (const child of Array.from(bodyContainer.childNodes || [])) {
        if (child && child.__sheetSessionId) removeNode(child);
      }
      if (savedFocus) {
        const target = savedFocus;
        savedFocus = null;
        try {
          if (target && typeof target.focus === 'function' && target.isConnected !== false) target.focus();
        } catch { /* 忽略焦点恢复异常 */ }
      }
    }
  }

  function invalidateRecord(rec, reason) {
    if (rec.done) return false;
    rec.done = true;
    rec.reason = reason;
    const idx = stack.indexOf(rec);
    if (idx >= 0) stack.splice(idx, 1);

    if (rec.controller && typeof rec.controller.abort === 'function') {
      try { rec.controller.abort(); } catch { /* 忽略 */ }
    }
    const fns = Array.from(rec.invalidators);
    rec.invalidators.clear();
    for (const fn of fns) {
      try { fn(reason, rec.id); } catch { /* 单个取消回调异常不影响其余 */ }
    }
    removeNode(rec.wrapper);
    syncTopDom();

    if (typeof rec.opts.onClose === 'function') {
      try { rec.opts.onClose(reason, rec.id); } catch { /* 回调异常不外溢 */ }
    }
    emitSheet('close', { sessionId: rec.id, closeReason: reason });
    return true;
  }

  function makeGuard(handle, task, onResult, onError) {
    const rec = recByHandle.get(handle);
    const api = rec ? rec.api : null;
    if (typeof onResult === 'function' && rec) {
      // 包装成 (val, bodyEl, api)，与 api.guard 习惯一致
      return guard(handle, task, (val, bodyEl) => onResult(val, bodyEl, api), onError);
    }
    return guard(handle, task, onResult, onError);
  }

  cleanups.push(safeOn(closeBtn, 'click', () => {
    const top = stack[stack.length - 1];
    if (top) invalidateRecord(top, 'button');
  }));
  cleanups.push(safeOn(root, 'click', (ev) => {
    const top = stack[stack.length - 1];
    if (!top) return;
    if (top.opts.closeOnMask === false) return;
    if (!ev || ev.target === root) invalidateRecord(top, 'mask');
  }));

  function open(opts = {}) {
    const o = opts || {};
    if (!stack.length) savedFocus = (d && d.activeElement) || null;
    // 栈从空重新开始时清理一次非会话残留，但不触碰其他仍活跃会话的 wrapper
    if (!stack.length) clearChildren(bodyContainer);

    const id = `sheet-${++seq}`;
    const wrapper = mk('div', 'ui-sheet-session');
    wrapper.__sheetSessionId = id;
    wrapper.setAttribute?.('data-sheet-id', id);
    bodyContainer.appendChild(wrapper);

    const rec = {
      id,
      opts: o,
      title: o.title != null ? o.title : '',
      subtitle: o.subtitle,
      className: o.className || '',
      wrapper,
      done: false,
      reason: null,
      invalidators: new Set(),
      controller: typeof AbortController !== 'undefined' ? new AbortController() : null,
      handle: null,
      api: null,
    };

    const handle = {
      id,
      isCurrent: () => !rec.done && stack[stack.length - 1] === rec,
      isOpen: () => !rec.done,
      setTitle(t) {
        rec.title = t == null ? '' : String(t);
        if (!rec.done && stack[stack.length - 1] === rec) titleEl.textContent = rec.title;
        return handle;
      },
      setBody(elOrFn) {
        if (rec.done) return false;
        if (typeof elOrFn === 'function') {
          // 增量函数形式：不自动清空，调用方可在原输入框上改 value/text，避免丢焦点
          const ret = elOrFn(wrapper, rec.api);
          if (ret && ret.nodeType && ret.parentNode !== wrapper) wrapper.appendChild(ret);
          return true;
        }
        if (elOrFn != null && typeof elOrFn === 'object' && elOrFn.nodeType) {
          clearChildren(wrapper);
          wrapper.appendChild(elOrFn);
          return true;
        }
        wrapper.textContent = elOrFn == null ? '' : String(elOrFn);
        return true;
      },
      updateContent(elOrFn) {
        return handle.setBody(elOrFn);
      },
      close(reason = 'manual') {
        return invalidateRecord(rec, reason);
      },
      onInvalidate(fn) {
        if (typeof fn !== 'function' || rec.done) return () => {};
        rec.invalidators.add(fn);
        return () => { rec.invalidators.delete(fn); };
      },
      get bodyEl() { return wrapper; },
      get signal() { return rec.controller ? rec.controller.signal : undefined; },
    };

    const api = {
      id,
      isActive: () => handle.isCurrent(),
      isCurrent: () => handle.isCurrent(),
      get bodyEl() { return wrapper; },
      signal: handle.signal,
      setTitle: (t) => handle.setTitle(t),
      setBody: (x) => handle.setBody(x),
      close: (reason) => handle.close(reason),
      guard: (task, onResult, onError) => makeGuard(handle, task, onResult, onError),
    };
    rec.handle = handle;
    rec.api = api;
    recByHandle.set(handle, rec);

    stack.push(rec);
    syncTopDom();
    emitSheet('open', { sessionId: id });

    if (typeof o.render === 'function') {
      try {
        const ret = o.render(wrapper, api);
        if (ret && typeof ret.then === 'function') {
          ret.catch((err) => {
            if (handle.isCurrent()) wrapper.textContent = '加载失败：' + ((err && err.message) || String(err));
          });
        } else if (ret && ret.nodeType && ret.parentNode !== wrapper) {
          wrapper.appendChild(ret);
        }
      } catch (err) {
        wrapper.textContent = '加载失败：' + ((err && err.message) || String(err));
      }
    } else if (o.text != null) {
      wrapper.textContent = String(o.text);
    }

    return handle;
  }

  return {
    open,

    /** 供需要保护会话 id 的场景显式校验：只有仍在栈内且未失效的 id 才认 */
    isSessionCurrent(id) {
      const top = stack[stack.length - 1];
      return !!(top && top.id === id && !top.done);
    },

    isOpen() {
      return stack.length > 0;
    },
    depth() {
      return stack.length;
    },
    current() {
      const top = stack[stack.length - 1];
      return top ? top.handle : null;
    },

    setTitle(t) {
      const top = stack[stack.length - 1];
      if (top) top.handle.setTitle(t);
    },

    updateContent(elOrFn) {
      const top = stack[stack.length - 1];
      if (top) return top.handle.setBody(elOrFn);
      return false;
    },

    /** guard(handle, task, onResult?, onError?)：迟到结果自动丢弃 */
    guard: makeGuard,

    handleBack() {
      const top = stack[stack.length - 1];
      if (!top) return false;
      invalidateRecord(top, 'back');
      return true;
    },

    closeTop(reason = 'close') {
      const top = stack[stack.length - 1];
      if (!top) return false;
      return invalidateRecord(top, reason);
    },

    closeAll(reason = 'closeAll') {
      let n = 0;
      for (const rec of stack.slice().reverse()) {
        if (invalidateRecord(rec, reason)) n++;
      }
      return n;
    },

    destroy() {
      this.closeAll('destroy');
      for (const off of cleanups.splice(0)) { try { off(); } catch { /* 忽略 */ } }
    },
  };
}
