/**
 * 提醒服务胶水层（boot）
 * - 提醒设置读取口径与 ui/academic/calendar.js 的 reminderSettings 一致
 * - calendarAdapter() 汇总：课表当前有效实例 + 作息 times + 作业/考试（hub/hwStore）+ 待办
 */
import { normalizeHomeworkItem } from '../domain/homework.js';

const SWITCHES = { course: 'on', hw: 'hw', exam: 'exam', todo: 'todo' };

export function reminderSettings(storage) {
  const read = (k) => storage.readRaw('remind_' + k);
  const prefs = {
    courseLeadMinutes: +(read('mins') ?? 10),
    hwLeadMinutes: 60 * (read('hw_lead') ?? 2),
    examLeadMinutes: 60 * (read('exam_lead') ?? 1),
    todoLeadDays: +(read('todo_lead') ?? 1),
    mode: read('mode') || 'normal',
  };
  for (const [k, v] of Object.entries(SWITCHES)) {
    prefs[k] = (read(v) ?? (k === 'exam' ? read('hw') : null)) === '1';
  }
  prefs.enabled = Object.keys(SWITCHES).some((k) => prefs[k]);
  return prefs;
}

function prep(x, type, source) {
  return normalizeHomeworkItem({
    ...x,
    type,
    title: x.title || x.name,
    courseName: x.courseName || x.course,
    startAt: x.startAt ?? x.start_ts ?? x.start,
    dueAt: x.dueAt ?? x.end_ts ?? x.end ?? x.due,
    doneReliable: x.doneReliable ?? x.statusReliable,
  }, source || x.source || 'multi', type);
}

/** 汇总作业/考试（hub.live 与 hwStore 合并，按 key 去重） */
export function collectHomework({ hub, hwStore } = {}) {
  const map = new Map();
  let live = null;
  try { live = hub && typeof hub.live === 'function' ? hub.live() : null; } catch { live = null; }
  if (live) {
    for (const x of live.works || []) {
      if (!x || (!x.name && !x.title)) continue;
      const item = prep(x, 'work', x.source || 'multi');
      map.set(item.key, item);
    }
    for (const x of live.exams || []) {
      if (!x || (!x.name && !x.title)) continue;
      const item = prep(x, 'exam', x.source || 'multi');
      map.set(item.key, item);
    }
  }
  let stored = null;
  try { stored = hwStore && typeof hwStore.getAggregated === 'function' ? hwStore.getAggregated() : null; } catch { stored = null; }
  for (const x of (stored && stored.items) || []) map.set(x.key, x);
  const all = [...map.values()];
  return { works: all.filter((x) => x.type !== 'exam'), exams: all.filter((x) => x.type === 'exam') };
}

/**
 * 生成 reminders 服务需要的 calendarAdapter()。
 * 返回 {startDate, times, courses, works, exams, todos, settings, emptyConfirmed}
 */
export function createCalendarAdapter({ storage, scheduleStore, hwStore, hub, todoStore, calState, getWeek } = {}) {
  return function calendarAdapter() {
    const cal = (() => {
      try { const c = calState && calState(); return c || {}; } catch { return {}; }
    })();
    let schedule = {};
    try { schedule = scheduleStore && typeof scheduleStore.getSchedule === 'function' ? scheduleStore.getSchedule() : {}; } catch { schedule = {}; }
    const allCourses = Array.isArray(schedule.instances) ? schedule.instances : [];
    let courses = allCourses;
    // 只有当前查看周时提醒仍按整学期展开（不因查看别的周漏排）
    const times = (schedule.data && schedule.data.times) || schedule.times || [];
    const { works, exams } = collectHomework({ hub, hwStore });
    let todos = [];
    try { const r = todoStore && todoStore.list && todoStore.list(); todos = (r && r.ok !== false && Array.isArray(r.todos) ? r.todos : []).map((t) => ({ ...t, type: 'todo' })); } catch { todos = []; }
    const settings = reminderSettings(storage);
    const count = courses.length + works.length + exams.length + todos.length;
    return {
      startDate: cal.startDate,
      times,
      courses,
      works,
      exams,
      todos,
      settings,
      emptyConfirmed: count === 0,
    };
  };
}
