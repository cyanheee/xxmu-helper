/** 统一事件总线：替代全局 window.__onXxx 单槽互相覆盖 */
export const TOPICS = Object.freeze({
  AUTH_CHANGED: 'auth:changed',
  ACCOUNT_CHANGED: 'account:changed',
  SCHEDULE_CHANGED: 'schedule:changed',
  HOMEWORK_CHANGED: 'homework:changed',
  TODO_CHANGED: 'todo:changed',
  FOCUS_CHANGED: 'focus:changed',
  GRADES_CHANGED: 'grades:changed',
  REMINDERS_CHANGED: 'reminders:changed',
  THEME_CHANGED: 'theme:changed',
  SKIN_CHANGED: 'skin:changed',
  PAGE_CHANGED: 'page:changed',
  SHEET_CHANGED: 'sheet:changed',
  APP_RESUME: 'app:resume',
  APP_PAUSE: 'app:pause',
  NETWORK_ONLINE: 'net:online',
  NETWORK_OFFLINE: 'net:offline',
});

export function createEventBus() {
  const subs = new Map();
  let errHandler = null;
  function on(topic, fn) {
    if (typeof fn !== 'function') throw new TypeError('listener must be function');
    if (!subs.has(topic)) subs.set(topic, new Set());
    const set = subs.get(topic);
    set.add(fn);
    return () => { set.delete(fn); };
  }
  return {
    on,
    once(topic, fn) {
      const off = on(topic, (p) => { off(); fn(p); });
      return off;
    },
    off(topic, fn) {
      const set = subs.get(topic);
      if (set) set.delete(fn);
    },
    emit(topic, payload) {
      const set = subs.get(topic);
      if (!set || !set.size) return 0;
      let called = 0;
      for (const fn of Array.from(set)) {
        try { fn(payload); called++; }
        catch (e) { if (errHandler) { try { errHandler(e, topic); } catch {} } }
      }
      return called;
    },
    listenerCount(topic) { return subs.get(topic) ? subs.get(topic).size : 0; },
    onError(fn) { errHandler = fn; },
    clear() { subs.clear(); },
  };
}
