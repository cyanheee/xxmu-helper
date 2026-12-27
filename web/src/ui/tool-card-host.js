/**
 * 工具实体卡借用/归还宿主
 *
 * 替代旧代码 parkTools / openToolCard 的「搬来搬去、关半框 innerHTML 清空」：
 * - 借用时直接移动**同一个 DOM 节点**到目标容器，因此节点上的事件监听、计时器引用、
 *   已输入的表单状态全部保留；绝不 clone（clone 会丢监听并制造重复 id）。
 * - 借走前在卡的**原位置**插入一个注释占位节点（Comment），归还时用
 *   `marker.parentNode.insertBefore(card, marker)` + 移除 marker 精确插回原索引位置，
 *   即使原容器其他兄弟节点顺序变了也不靠猜 id 硬凑位置。
 */

function resolveEl(doc, ref) {
  if (!ref) return null;
  if (typeof ref === 'object' && ref.nodeType) return ref;
  const s = String(ref);
  if (typeof doc.getElementById === 'function') {
    const byId = doc.getElementById(s);
    if (byId) return byId;
  }
  if (typeof doc.querySelector === 'function') {
    try { return doc.querySelector(s); } catch { return null; }
  }
  return null;
}

export function createToolCardHost({ doc } = {}) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  if (!d) throw new Error('createToolCardHost 需要可用的 doc');

  // key -> { key, card, marker, originParent, host }
  const records = new Map();

  function keyOf(cardOrKey) {
    if (cardOrKey && typeof cardOrKey === 'object' && cardOrKey.nodeType) {
      for (const r of records.values()) if (r.card === cardOrKey) return r.key;
      return cardOrKey.id || cardOrKey;
    }
    return String(cardOrKey);
  }

  function findRecord(cardOrKey) {
    if (cardOrKey && typeof cardOrKey === 'object' && cardOrKey.nodeType) {
      for (const r of records.values()) if (r.card === cardOrKey) return r;
      return null;
    }
    const k = String(cardOrKey);
    if (records.has(k)) return records.get(k);
    for (const r of records.values()) if (r.card && r.card.id === k) return r;
    return null;
  }

  function makeMarker(key) {
    if (typeof d.createComment === 'function') return d.createComment('tool-card:' + key);
    const span = d.createElement('span');
    span.className = 'tool-card-anchor';
    span.style && (span.style.display = 'none');
    span.setAttribute?.('data-tool-anchor', key);
    return span;
  }

  function returnOne(rec) {
    if (!rec) return false;
    const { card, marker, originParent } = rec;
    let ok = false;
    if (marker && marker.parentNode && typeof marker.parentNode.insertBefore === 'function') {
      try {
        marker.parentNode.insertBefore(card, marker);
        marker.parentNode.removeChild(marker);
        ok = true;
      } catch { ok = false; }
    }
    if (!ok && originParent && typeof originParent.appendChild === 'function') {
      // 兜底：占位符所在父级被外部销毁时退回原父容器末尾
      try { originParent.appendChild(card); ok = true; } catch { ok = false; }
    }
    records.delete(rec.key);
    return ok;
  }

  function borrow(cardOrId, hostOrId, opts = {}) {
    const card = resolveEl(d, cardOrId);
    const host = resolveEl(d, hostOrId && typeof hostOrId === 'object' && hostOrId.bodyEl ? hostOrId.bodyEl : hostOrId);
    if (!card) throw new Error('tool-card-host: 找不到工具卡 ' + String(cardOrId));
    if (!host) throw new Error('tool-card-host: 找不到宿主容器 ' + String(hostOrId));
    if (!host.appendChild) throw new Error('tool-card-host: 目标容器不支持 appendChild');

    // 已借出：原占位 marker 仍在原位置，直接移动到新的宿主即可
    let rec = findRecord(cardOrId) || findRecord(card);
    if (rec) {
      if (opts.anchor) {
        const anchorEl = resolveEl(d, opts.anchor);
        if (anchorEl && anchorEl.parentNode === host && typeof host.insertBefore === 'function') host.insertBefore(card, anchorEl);
        else host.appendChild(card);
      } else {
        host.appendChild(card);
      }
      rec.host = host;
      return makeHandle(rec);
    }

    const key = typeof cardOrId === 'string' ? cardOrId : (card.id || ('card-' + (records.size + 1)));
    const marker = makeMarker(key);
    const originParent = card.parentNode || null;
    if (originParent && typeof originParent.insertBefore === 'function') {
      originParent.insertBefore(marker, card);
    }

    if (opts.anchor) {
      const anchorEl = resolveEl(d, opts.anchor);
      if (anchorEl && anchorEl.parentNode === host && typeof host.insertBefore === 'function') host.insertBefore(card, anchorEl);
      else host.appendChild(card);
    } else {
      host.appendChild(card);
    }
    if (card.style && opts.restoreDisplay !== false) card.style.display = '';

    rec = { key, card, marker, originParent, host };
    records.set(key, rec);
    return makeHandle(rec);
  }

  function makeHandle(rec) {
    return {
      get key() { return rec.key; },
      get card() { return rec.card; },
      isMounted() { return records.get(rec.key) === rec && rec.card.parentNode === rec.host; },
      isBorrowed() { return records.get(rec.key) === rec; },
      returnHome() { return returnOne(rec); },
      /** 绑定半框会话：半框关闭时自动把卡还回原位 */
      bindSession(sessionHandle) {
        if (sessionHandle && typeof sessionHandle.onInvalidate === 'function') {
          sessionHandle.onInvalidate(() => returnOne(rec));
        }
        return this;
      },
    };
  }

  return {
    borrow,
    /** mount 为 borrow 的别名 */
    mount: borrow,
    returnHome(cardOrId) {
      return returnOne(findRecord(cardOrId));
    },
    returnAll() {
      let n = 0;
      for (const rec of Array.from(records.values())) if (returnOne(rec)) n++;
      return n;
    },
    isBorrowed(cardOrId) {
      return !!findRecord(cardOrId);
    },
    borrowedCount() {
      return records.size;
    },
    resolveEl: (ref) => resolveEl(d, ref),
  };
}
