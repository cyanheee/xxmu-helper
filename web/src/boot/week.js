/**
 * 周次视图控制（boot 胶水层）
 *
 * 课表页把「当前查看周」存成内部闭包变量，没有对外 setter；NOVA 周带需要直接
 * 切到目标周。这里用「UI 时钟偏移」作为共享的查看周状态：
 * - 覆盖期间 `ctx.clock.nowMs()` 返回目标周内同星期的时刻，课表页按原有逻辑
 *   用 `weekOfDate(now, startDate, totalWeeks)` 算出目标周，网格、周次、日期
 *   标题、栏头日期全部一致；
 * - 周次按钮（#prev/#next/#today）由本模块在捕获阶段接管，不模拟点击页面按钮，
 *   也避免课表页内部 `week` 闭包残留；
 * - 离开课表页 / 切换账号 / 改学期时清除覆盖，其他页面看到的时钟恢复真实时间。
 */
import { readCalendar, weekOfDate, DEFAULT_START } from '../domain/calendar.js';
import { clamp } from '../core/util.js';
import { TOPICS } from '../core/bus.js';

/** 读取学期设置（与 schedule.js 的 calendar() 回退口径一致） */
export function readWeekCalendar(storage) {
  const r = readCalendar(storage);
  if (r && r.ok && r.value) return r.value;
  return {
    startDate: DEFAULT_START,
    totalWeeks: 21,
    termId: '2026-2027-1',
    confirmed: false,
    error: (r && r.error) || '学期设置损坏，请重新确认',
  };
}

export function createWeekController({ storage, realClock, bus, getSchedulePage } = {}) {
  const weekCalendar = () => readWeekCalendar(storage);
  let override = null; // { target, shiftDays }
  let emit = true;

  function rawWeek(cal, ms) {
    const n = weekOfDate(new Date(ms), cal.startDate, cal.totalWeeks);
    return Number.isFinite(n) ? n : 1;
  }
  function realCurrent(cal = weekCalendar()) {
    return clamp(rawWeek(cal, realClock.nowMs()), 1, cal.totalWeeks);
  }
  /** UI 时钟：覆盖期间整体平移到目标周（保持星期与时刻，整周偏移） */
  function virtualNow() {
    const real = realClock.nowMs();
    if (!override) return real;
    const d = new Date(real);
    d.setDate(d.getDate() + override.shiftDays);
    return d.getTime();
  }
  const clock = { nowMs: virtualNow, isVirtual: () => !!override };

  function refresh() {
    let page = null;
    try { page = typeof getSchedulePage === 'function' ? getSchedulePage() : null; } catch { page = null; }
    try { page?.refresh?.(); } catch { /* 页面未挂载时忽略 */ }
  }

  /** 切到第 w 周；w 为空/非法时回到真实当前周 */
  function setWeek(value, opts = {}) {
    const cal = weekCalendar();
    const realRaw = rawWeek(cal, realClock.nowMs());
    const displayReal = clamp(realRaw, 1, cal.totalWeeks);
    let target;
    if (value == null || value === '') target = displayReal;
    else {
      const n = Math.round(Number(value));
      target = Number.isFinite(n) ? clamp(n, 1, cal.totalWeeks) : displayReal;
    }
    const before = override ? override.target : displayReal;
    if (target === displayReal) override = null;
    else override = { target, shiftDays: (target - realRaw) * 7 };
    refresh();
    if (emit && target !== before) {
      // 让 NOVA 周带等订阅方同步读数（不含 calendar 字段，不会触发学期重载）
      try { bus.emit(TOPICS.SCHEDULE_CHANGED, { week: target, viewOnly: true }); } catch { /* 忽略 */ }
    }
    return target;
  }

  function shift(step) {
    const cal = weekCalendar();
    const cur = override ? override.target : realCurrent(cal);
    return setWeek(clamp(cur + Math.round(Number(step) || 0), 1, cal.totalWeeks));
  }

  function current() {
    const cal = weekCalendar();
    return override ? clamp(override.target, 1, cal.totalWeeks) : realCurrent(cal);
  }

  function clear(opts = {}) {
    if (!override) return;
    override = null;
    if (opts.refresh !== false) refresh();
  }

  /** 捕获阶段接管真实周次按钮（不触发页面内部闭包的 week 状态） */
  function bindNavigation(doc) {
    if (!doc || typeof doc.addEventListener !== 'function') return () => {};
    const handler = (e) => {
      const t = e.target;
      const btn = t && typeof t.closest === 'function' ? t.closest('#prev,#next,#today') : null;
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      if (btn.id === 'today') setWeek(null);
      else shift(btn.id === 'next' ? 1 : -1);
    };
    doc.addEventListener('click', handler, true);
    return () => doc.removeEventListener('click', handler, true);
  }

  return {
    clock,
    weekCalendar,
    realCurrent,
    setWeek,
    shift,
    current,
    clear,
    refresh,
    bindNavigation,
    isOverridden: () => !!override,
    overrideTarget: () => (override ? override.target : null),
    /** 内部选项：是否在切周后广播（E2E/单测可直接调用） */
    setEmit(on) { emit = !!on; },
  };
}
