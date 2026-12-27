/** window.Host 桥的安全封装：能力探测、写入结果回读、测试替身友好 */
export function createHostBridge(hostObj) {
  const H = hostObj || (typeof globalThis !== 'undefined' ? globalThis.Host : null) || null;
  const has = (name) => !!(H && typeof H[name] === 'function');

  function call(name, ...args) {
    if (!has(name)) return { ok: false, missing: true, value: undefined };
    try { return { ok: true, value: H[name](...args) }; }
    catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  }

  function getPref(key, fallback = '') {
    if (has('getPref')) {
      try { const v = H.getPref(key); return (v == null || v === '') ? fallback : String(v); }
      catch { /* fallthrough */ }
    }
    try { const v = globalThis.localStorage ? localStorage.getItem(key) : null; return v == null ? fallback : v; }
    catch { return fallback; }
  }

  /** 写入并回读验证：返回 true 才表示落盘成功（解决旧代码吞异常假成功） */
  function setPrefVerified(key, value) {
    const v = String(value);
    if (has('setPref')) {
      try {
        H.setPref(key, v);
        const back = H.getPref(key);
        return back === v;
      } catch { return false; }
    }
    try {
      if (globalThis.localStorage) {
        localStorage.setItem(key, v);
        return localStorage.getItem(key) === v;
      }
      return false;
    } catch { return false; }
  }

  function removePref(key) {
    if (has('removePref')) { try { H.removePref(key); } catch {} }
    try { if (globalThis.localStorage) localStorage.removeItem(key); } catch {}
  }

  return { raw: H, has, call, getPref, setPref: setPrefVerified, removePref };
}
