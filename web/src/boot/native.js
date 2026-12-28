/**
 * 原生事件队列单点分发器（boot 专用）
 *
 * Java 侧（MainActivity）：
 * - 有 `window.__onNativeKick` 时只调它，让页面统一 `Host.pollNativeEvents()`；
 * - 队列 poll() 返回 JSON 数组（每项 `{seq, name, args}`）并清空队列；
 * - 同一动作可能同时发 `__onLoginStatus`（带 platform/status/reqId）与老的
 *   `__onLoginDone` / `__onCxDone` / `__onSrcDone_<id>`，这里按 platform 短窗口去重，
 *   只把规范化后的结果交给业务一次。
 * - 未知事件不盲目调用 window[name]，显式分发表之外一律忽略。
 */
import { TOPICS } from '../core/bus.js';

export const NATIVE_DISPATCH_EVENTS = Object.freeze([
  '__onHttpDone',
  '__onHttpRejected',
  '__onKdTrace',
  '__onPickupSms',
  '__onWipeDone',
  '__onLoginStatus',
  '__onLoginDone',
  '__onCxDone',
  '__onApkDownload',
]);

/** 原生直调（evaluateJavascript 调 window.__xxx，不走事件队列）的入口名 */
export const NATIVE_DIRECT_CALLBACKS = Object.freeze([
  '__onResume',
  '__onThemeSys',
  '__onBack',
  '__onQrText',
  '__onImagePicked',
  '__onWaterCapture',
  '__onKdDone',
  '__onApkProgress',
  '__onApkPicked',
  '__onApkUpload',
  '__onPhotoProgress',
  '__onPhotoUploaded',
  '__onNotifyPerm',
]);

export function parseMaybeJson(value) {
  if (typeof value !== 'string') return value;
  const s = value.trim();
  if (!s) return value;
  if (!/^[[{]/.test(s)) return value;
  try { return JSON.parse(s); } catch { return value; }
}

export function createNativeDispatcher({ bridge, bus, clock, dedupeMs = 2500, handlers = {} } = {}) {
  const now = () => {
    try {
      if (typeof clock === 'function') return Number(clock());
      if (clock && typeof clock.nowMs === 'function') return Number(clock.nowMs());
    } catch { /* 忽略 */ }
    return Date.now();
  };
  const statusAt = new Map(); // platform -> 最近一次 __onLoginStatus 到达时间
  let scheduled = false;
  let running = false;
  let again = false;

  function call(fn, ...args) {
    if (typeof fn !== 'function') return false;
    try { fn(...args); return true; } catch (e) {
      try { handlers.onError?.(e); } catch { /* 忽略 */ }
      return false;
    }
  }

  function recent(platform) {
    const at = statusAt.get(String(platform));
    return at != null && now() - at < dedupeMs && now() - at >= 0;
  }

  /**
   * 分发一条原生事件。返回是否被本分发表识别（未知事件返回 false）。
   */
  function dispatch(name, args) {
    if (typeof name !== 'string' || !name) return false;
    const list = Array.isArray(args) ? args : [args];
    switch (name) {
      case '__onHttpDone':
        return call(handlers.httpDone, list[0], list[1]) || true;
      case '__onHttpRejected':
        // Java: event("__onHttpRejected", key, "ERR:DuplicateKey")
        return call(handlers.httpDone, list[0], list[1] || 'ERR:Rejected') || true;
      case '__onKdTrace':
        return call(handlers.kdTrace, list[0], list[1]) || true;
      case '__onPickupSms':
        return call(handlers.pickupSms, list[0]) || true;
      case '__onWipeDone':
        return call(handlers.wipeDone, parseMaybeJson(list[0])) || true;
      case '__onApkDownload':
        return call(handlers.apkDownload, list[0] === true, list[1] == null ? '' : String(list[1])) || true;
      case '__onLoginStatus': {
        const info = parseMaybeJson(list[0]);
        const obj = info && typeof info === 'object' && !Array.isArray(info) ? info : {};
        if (obj.platform) statusAt.set(String(obj.platform), now());
        return call(handlers.loginStatus, obj) || true;
      }
      case '__onLoginDone': {
        if (recent('kb')) return true; // 已由 __onLoginStatus 处理
        return call(handlers.schoolLogin, list[0] === true, list[1] == null ? '' : String(list[1]), 'legacy') || true;
      }
      case '__onCxDone': {
        if (recent('cx')) return true;
        return call(handlers.cxLogin, list[0] === true, list[1] == null ? '' : String(list[1]), 'legacy') || true;
      }
      default:
        break;
    }
    if (name.startsWith('__onSrcDone_')) {
      const id = name.slice('__onSrcDone_'.length);
      if (!id) return false;
      if (recent(id)) return true; // 已由 __onLoginStatus 处理
      return call(handlers.sourceLogin, id, list[0] === true, list[1] == null ? '' : String(list[1]), 'legacy') || true;
    }
    return false;
  }

  /** 拉取并分发队列里的全部事件（同步） */
  function pollOnce(maxPolls = 8) {
    let handled = 0;
    for (let i = 0; i < maxPolls; i++) {
      if (!bridge || typeof bridge.call !== 'function') break;
      const r = bridge.call('pollNativeEvents');
      if (!r || !r.ok || r.value == null || r.value === '') break;
      let arr;
      try { arr = typeof r.value === 'string' ? JSON.parse(r.value) : r.value; } catch { break; }
      if (!Array.isArray(arr) || !arr.length) break;
      for (const ev of arr) {
        if (!ev || typeof ev.name !== 'string') continue;
        dispatch(ev.name, ev.args);
        handled++;
      }
    }
    return handled;
  }

  function flush() {
    if (running) { again = true; return 0; }
    running = true;
    let total = 0;
    try {
      let guard = 0;
      do {
        again = false;
        total += pollOnce();
      } while (again && ++guard < 4);
    } finally {
      running = false;
    }
    return total;
  }

  /** 同步合并的 kick：Java 可能连续多次调用，这里合并到一个微任务 */
  function kick() {
    if (running) { again = true; return; }
    if (scheduled) return;
    scheduled = true;
    const run = () => {
      scheduled = false;
      flush();
    };
    if (typeof queueMicrotask === 'function') queueMicrotask(run);
    else Promise.resolve().then(run);
  }

  return {
    dispatch,
    pollOnce,
    flush,
    kick,
    /** 分发器就绪后拉起一次积压事件（boot 在所有 handler 就绪后调用） */
    start() { return pollOnce(); },
    _statusAt: statusAt,
  };
}

/**
 * 原生直调入口（window.__onXxx）的默认实现表；boot 用它们把直调转成 bus 事件。
 */
export function buildDirectCallbacks({ bus, router, skin } = {}) {
  const emit = (topic, payload) => { try { bus?.emit?.(topic, payload); } catch { /* 忽略 */ } };
  return {
    __onResume() { emit(TOPICS.APP_RESUME, { source: 'native' }); },
    __onThemeSys() { emit(TOPICS.APP_RESUME, { source: 'system-theme' }); },
    __onBack() {
      try {
        if (skin && typeof skin.handleBack === 'function' && skin.handleBack() === true) return true;
      } catch { /* 忽略 */ }
      try { return !!(router && typeof router.back === 'function' && router.back()); } catch { return false; }
    },
    __onQrText(text) { emit('native:qr-text', text == null ? '' : String(text)); },
    __onImagePicked(dataUrl) { emit('native:image-picked', dataUrl == null ? '' : String(dataUrl)); },
    __onWaterCapture(raw) { emit('native:water-capture', raw); },
    __onKdDone(raw) { emit('native:kd-done', raw); },
    __onApkProgress(got, total) {
      const g = Number(got), t = Number(total);
      emit('update:apk-progress', t > 0 ? Math.max(0, Math.min(100, Math.round(g / t * 100))) : (Number.isFinite(g) ? g : 0));
    },
    __onApkPicked(name, size, path) { emit('native:apk-picked', { name, size, path }); },
    __onApkUpload(key, raw) { emit('native:apk-upload', { key, raw }); },
    __onPhotoProgress(stage) { emit('native:photo-progress', stage); },
    __onPhotoUploaded(ok, msgOrKey, st) { emit('native:photo-uploaded', { ok: ok === true, message: msgOrKey, state: st }); },
    __onNotifyPerm(granted) { emit('native:notify-perm', granted === true); },
  };
}
