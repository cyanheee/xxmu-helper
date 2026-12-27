/**
 * 弹窗管理器（Alert / Confirm / Toast）
 *
 * 设计约定（根治旧 pop.js 的重复回调、Escape 泄漏、TTL 竞态）：
 * 1. 每个弹窗实例有唯一 id 与幂等 finish(reason, value)：先标记 done、清 TTL、
 *    解绑事件、移除 DOM、结算 Promise，再调用 onClose(reason)。因此 onClose 抛错
 *    也不会影响 Promise 结算或再次触发关闭。
 * 2. 通道分层：
 *    - 模态通道（confirm / alert）：同一时刻只展示 1 个，新的顶掉旧的；
 *      被顶掉（evicted）的旧弹窗 Promise 以 false 结算并触发 onClose('evicted')。
 *      toast 属于独立的非模态轻提示，不抢占模态框，也不拦截物理返回键；
 *      toast 最多同时保留 3 条，超出时最早的一条按 'evicted' 关闭。
 * 3. Escape 键盘监听只在有模态弹窗时挂在 doc 上，最后一个模态框关闭立即解绑。
 * 4. 不写 window.__onBack：由外层（或 router）调用 handleBack() 统一分发。
 */

const DEFAULT_TOAST_MS = 2200;
const MAX_TOASTS = 3;

function safeOn(el, type, fn, opts) {
  if (!el || typeof el.addEventListener !== 'function') return () => {};
  el.addEventListener(type, fn, opts);
  return () => {
    if (typeof el.removeEventListener === 'function') {
      try { el.removeEventListener(type, fn, opts); } catch { el.removeEventListener(type, fn); }
    }
  };
}

function removeNode(node) {
  if (!node) return;
  if (typeof node.remove === 'function') { node.remove(); return; }
  if (node.parentNode && typeof node.parentNode.removeChild === 'function') {
    node.parentNode.removeChild(node);
  }
}

function setDataset(el, key, value) {
  if (!el) return;
  try {
    if (el.dataset) el.dataset[key] = String(value);
    if (typeof el.setAttribute === 'function') el.setAttribute('data-' + key, String(value));
  } catch { /* 轻量测试桩没有 dataset 时忽略 */ }
}

export function createPopManager({ doc, bus } = {}) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  if (!d) throw new Error('createPopManager 需要可用的 doc');

  const modals = [];
  const toasts = [];
  let seq = 0;
  let escapeBound = false;
  let savedFocus = null;

  function emitChange(reason) {
    if (bus && typeof bus.emit === 'function') {
      try { bus.emit('ui:pop:change', { activeCount: modals.length, reason }); } catch { /* 总线异常不影响弹窗 */ }
    }
  }

  function onEscape(ev) {
    if (ev && ev.key !== 'Escape' && ev.key !== 'Esc') return;
    const top = modals[modals.length - 1];
    if (!top) return;
    if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
    finishModal(top, 'escape', false);
  }

  function syncEscapeListener() {
    if (modals.length > 0 && !escapeBound) {
      d.addEventListener('keydown', onEscape, true);
      escapeBound = true;
    } else if (modals.length === 0 && escapeBound) {
      try { d.removeEventListener('keydown', onEscape, true); }
      catch { d.removeEventListener('keydown', onEscape); }
      escapeBound = false;
    }
  }

  function restoreFocusIfIdle() {
    if (modals.length !== 0 || !savedFocus) return;
    const target = savedFocus;
    savedFocus = null;
    try {
      if (target && typeof target.focus === 'function' && target.isConnected !== false) {
        target.focus();
      }
    } catch { /* 元素已销毁时忽略焦点恢复 */ }
  }

  function finishModal(inst, reason, value) {
    if (!inst || inst.done) return false;
    inst.done = true;
    if (inst.timer != null) {
      clearTimeout(inst.timer);
      inst.timer = null;
    }
    const idx = modals.indexOf(inst);
    if (idx >= 0) modals.splice(idx, 1);
    for (const off of inst.cleanups.splice(0)) {
      try { off(); } catch { /* 忽略单个解绑异常 */ }
    }
    removeNode(inst.root);
    syncEscapeListener();
    restoreFocusIfIdle();

    // 先 resolve 保证 Promise 状态唯一确定，再执行外部回调
    inst.resolve(Boolean(value));
    if (typeof inst.onClose === 'function') {
      try { inst.onClose(reason, Boolean(value)); } catch { /* 回调异常不破坏状态 */ }
    }
    emitChange(reason);
    return true;
  }

  function finishToast(inst, reason = 'manual') {
    if (!inst || inst.done) return false;
    inst.done = true;
    if (inst.timer != null) {
      clearTimeout(inst.timer);
      inst.timer = null;
    }
    const idx = toasts.indexOf(inst);
    if (idx >= 0) toasts.splice(idx, 1);
    removeNode(inst.el);
    if (typeof inst.onClose === 'function') {
      try { inst.onClose(reason); } catch { /* 忽略 */ }
    }
    return true;
  }

  function allocId(prefix, requested) {
    const base = requested != null && requested !== '' ? String(requested) : `${prefix}-${++seq}`;
    // 若显式 id 与现存实例冲突，先淘汰旧实例，保证当前活跃 id 唯一
    const clashModal = modals.find((m) => m.id === base);
    if (clashModal) finishModal(clashModal, 'evicted', false);
    const clashToast = toasts.find((t) => t.id === base);
    if (clashToast) finishToast(clashToast, 'evicted');
    return base;
  }

  function makeEl(tag, cls, text) {
    const el = d.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = String(text);
    return el;
  }

  function openModal(kind, opts = {}) {
    const isConfirm = kind === 'confirm';
    if (!modals.length) {
      savedFocus = d.activeElement || null;
    }
    const id = allocId(isConfirm ? 'confirm' : 'alert', opts.id);
    const layer = makeEl('div', `ui-pop-layer ui-pop-${kind}`);
    setDataset(layer, 'popId', id);
    layer.setAttribute?.('role', 'presentation');

    const card = makeEl('div', `ui-pop-card pop-${kind}`);
    card.setAttribute?.('role', 'dialog');
    card.setAttribute?.('aria-modal', 'true');

    const titleEl = makeEl('div', 'ui-pop-title', opts.title != null ? opts.title : (isConfirm ? '确认操作' : '提示'));
    card.appendChild(titleEl);

    if (opts.html != null && !isConfirm) {
      const htmlBody = makeEl('div', 'ui-pop-text ui-pop-html');
      htmlBody.innerHTML = String(opts.html);
      card.appendChild(htmlBody);
    } else {
      const text = opts.text != null ? opts.text : '';
      if (text !== '' || !isConfirm) {
        const textEl = makeEl('div', 'ui-pop-text', text);
        card.appendChild(textEl);
      }
    }

    const row = makeEl('div', 'ui-pop-actions');
    let cancelBtn = null;
    if (isConfirm) {
      cancelBtn = makeEl('button', 'ui-pop-btn ui-pop-cancel', opts.cancelText || '取消');
      cancelBtn.type = 'button';
      row.appendChild(cancelBtn);
    }
    const okBtn = makeEl('button', 'ui-pop-btn ui-pop-ok' + (opts.danger ? ' danger' : ''), opts.okText || (isConfirm ? '确定' : '知道了'));
    okBtn.type = 'button';
    row.appendChild(okBtn);
    card.appendChild(row);
    layer.appendChild(card);

    const host = d.body || d.documentElement || d;
    if (host && typeof host.appendChild === 'function') host.appendChild(layer);

    const inst = {
      id,
      kind,
      root: layer,
      card,
      titleEl,
      okBtn,
      cancelBtn,
      done: false,
      timer: null,
      cleanups: [],
      resolve: null,
      onClose: typeof opts.onClose === 'function' ? opts.onClose : null,
    };

    const promise = new Promise((resolve) => { inst.resolve = resolve; });
    inst.promise = promise;

    inst.cleanups.push(safeOn(okBtn, 'click', (e) => {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      finishModal(inst, 'ok', true);
    }));
    if (cancelBtn) {
      inst.cleanups.push(safeOn(cancelBtn, 'click', (e) => {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        finishModal(inst, 'cancel', false);
      }));
    }
    inst.cleanups.push(safeOn(card, 'click', (e) => {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
    }));
    inst.cleanups.push(safeOn(layer, 'click', (e) => {
      if (opts.closeOnMask === false) return;
      if (!e || e.target === layer) finishModal(inst, 'mask', false);
    }));

    // 先把自己放进栈，再淘汰旧模态框：避免替换过程中提前解绑 Escape / 抖动恢复焦点
    modals.push(inst);
    syncEscapeListener();

    const ttl = Number(opts.ttl != null ? opts.ttl : opts.ms);
    if (Number.isFinite(ttl) && ttl > 0) {
      inst.timer = setTimeout(() => finishModal(inst, 'ttl', false), ttl);
    }

    // 模态通道互斥：其余未关闭的模态框统一按 evicted 关闭（Promise=false + onClose('evicted')）
    for (const other of modals.slice()) {
      if (other !== inst && !other.done) finishModal(other, 'evicted', false);
    }

    // Promise 上挂载只读句柄，兼容只 await Promise 与需要手动关闭两种用法
    try {
      Object.defineProperty(promise, 'id', { value: id, enumerable: false });
      Object.defineProperty(promise, 'close', {
        value: (reason = 'manual') => finishModal(inst, reason, false),
        enumerable: false,
      });
    } catch { /* 冻结环境忽略扩展属性 */ }

    emitChange('open');
    return promise;
  }

  function toast(text, opts = {}) {
    const o = opts || {};
    const id = allocId('toast', o.id);
    const el = makeEl('div', 'ui-pop-toast', text == null ? '' : text);
    setDataset(el, 'toastId', id);
    el.setAttribute?.('role', 'status');
    const host = d.body || d.documentElement || d;
    if (host && typeof host.appendChild === 'function') host.appendChild(el);

    const inst = { id, el, done: false, timer: null, onClose: typeof o.onClose === 'function' ? o.onClose : null };
    const ms = Number(o.ms != null ? o.ms : DEFAULT_TOAST_MS);
    if (Number.isFinite(ms) && ms > 0) {
      inst.timer = setTimeout(() => finishToast(inst, 'ttl'), ms);
    }
    toasts.push(inst);
    while (toasts.length > MAX_TOASTS) finishToast(toasts[0], 'evicted');
    return {
      id,
      close: (reason = 'manual') => finishToast(inst, reason),
    };
  }

  return {
    alert: (opts = {}) => openModal('alert', opts),
    confirm: (opts = {}) => openModal('confirm', opts),
    toast,

    activeCount() {
      return modals.length;
    },
    toastCount() {
      return toasts.length;
    },
    activeIds() {
      return modals.map((m) => m.id);
    },

    closeById(id, reason = 'manual') {
      const mid = String(id);
      const m = modals.find((item) => item.id === mid);
      if (m) return finishModal(m, reason, false);
      const t = toasts.find((item) => item.id === mid);
      if (t) return finishToast(t, reason);
      return false;
    },

    closeAll(reason = 'closeAll') {
      let count = 0;
      for (const m of modals.slice()) if (finishModal(m, reason, false)) count++;
      for (const t of toasts.slice()) if (finishToast(t, reason)) count++;
      return count;
    },

    /** 只处理模态弹窗（toast 不拦返回）；关闭最上层并返回 true */
    handleBack() {
      const top = modals[modals.length - 1];
      if (!top) return false;
      finishModal(top, 'back', false);
      return true;
    },

    /** 是否正挂着 Escape 监听（便于自检与测试断言） */
    isEscapeBound() {
      return escapeBound;
    },

    destroy() {
      this.closeAll('destroy');
      syncEscapeListener();
    },
  };
}
