import { TOPICS } from '../core/bus.js';
import { stableHash, dueTime } from './calendar.js';

const priority = { exam: 0, course: 1, todo: 2, hw: 3 };
export function buildDesiredEvents({ courses = [], items = [], todos = [], settings = {}, nowMs = Date.now() }) {
  const events = new Map();
  function add(x, kind) {
    if (x.done || x.cancelled || settings[kind] === false || settings.enabled === false) return;
    const dueMs = dueTime(x,kind);
    if (!Number.isFinite(dueMs)) return;
    let atMs = dueMs - (settings[kind+'LeadMinutes'] ?? 0)*60000;
    if (kind === 'todo') {
      const d = new Date(dueMs);
      atMs = +new Date(d.getFullYear(), d.getMonth(), d.getDate() - (settings.todoLeadDays ?? 0), 8);
    }
    if (!Number.isFinite(atMs) || atMs < nowMs - (settings.graceMs ?? 1800000)) return;
    const key = [x.source || '', x.sourceStableKey ?? x.externalId ?? x.id ?? x.courseId ?? x.name ?? x.title].join(':');
    const id = stableHash(`${kind}|${key}|${atMs}`);
    events.set(id, { id, kind, title: x.title || x.name || x.text || '提醒', room: x.room || '', atMs, dueMs,
      leadMs: dueMs-atMs, tab: x.tab || (kind === 'course' ? 'kb' : kind === 'todo' ? 'todo' : 'hw'), mode: settings[kind+'Mode'] ?? settings.mode ?? 'normal' });
  }
  courses.forEach(x => add(x,'course'));
  items.forEach(x => add(x,x.kind === 'exam' || x.type === 'exam' ? 'exam' : 'hw'));
  todos.forEach(x => add(x,'todo'));
  return [...events.values()].sort((a,b) => a.atMs-b.atMs || a.id.localeCompare(b.id));
}

export function createReminderService({ bridge, bus, clock = { nowMs: Date.now }, storage, calendarAdapter, maxAlarms = 500 }) {
  let timer, settings = {}, lastPlanResult, revision = storage.read('remind_revision',0).value;
  const delivered = storage.read('remind_delivered',{}).value;
  const scheduled = storage.read('remind_scheduled',{}).value;
  function markDelivered(id) {
    delivered[id] = clock.nowMs();
    storage.write('remind_delivered',delivered);
  }
  function send(items) {
    const payload = JSON.stringify({ revision: ++revision, items });
    if (bridge.has('applyReminderPlan')) {
      const r = bridge.call('applyReminderPlan',payload);
      if (!r.ok) throw Error();
      return JSON.parse(r.value);
    }
    const legacy = JSON.stringify(items);
    if (!bridge.has('scheduleReminders') || !bridge.call('cancelReminders').ok) throw Error();
    const r = bridge.call('scheduleReminders',legacy);
    if (!r.ok || !Number.isInteger(r.value) || r.value < 0) throw Error();
    return { ok: r.value === items.length, scheduled: r.value, failed: items.length-r.value };
  }
  function apply(input) {
    clearTimeout(timer);
    let items = [], capped = 0;
    try {
      const data = input ?? calendarAdapter(), nowMs = clock.nowMs();
      const prefs = { ...data.settings, ...settings };
      for (const map of [scheduled,delivered]) for (const id of Object.keys(map)) if (map[id] < nowMs-604800000) delete map[id];
      const events = buildDesiredEvents({ ...data, settings: prefs, nowMs });
      for (const e of events) {
        if (delivered[e.id] != null) continue;
        const at = e.atMs > nowMs ? e.atMs : scheduled[e.id] ?? nowMs+30000;
        if (at <= nowMs) continue;
        items.push({ id: e.id, at, title: e.title, body: e.room || e.title, type: e.kind, tab: e.tab, mode: e.mode, sound: prefs.sound || '' });
      }
      if (items.length > maxAlarms) {
        capped = items.length-maxAlarms;
        items.sort((a,b) => priority[a.type]-priority[b.type] || a.at-b.at).splice(maxAlarms);
      }
      const r = send(items);
      if (!Number.isInteger(r.scheduled)) throw Error();
      // 旧壳只返回总数；部分成功时也固定本批补发槽，避免重绘推迟。
      if (r.scheduled > 0) for (const item of items) scheduled[item.id] = item.at;
      storage.write('remind_scheduled',scheduled);
      storage.write('remind_delivered',delivered);
      storage.write('remind_revision',revision);
      lastPlanResult = { ...r, capped, revision };
    } catch { lastPlanResult = { ok: false, scheduled: 0, failed: items.length, capped, error: '提醒计划未能更新' }; }
    bus.emit(TOPICS.REMINDERS_CHANGED,lastPlanResult);
    return lastPlanResult;
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(() => apply(),300); }
  const offs = [TOPICS.SCHEDULE_CHANGED,TOPICS.HOMEWORK_CHANGED,TOPICS.TODO_CHANGED,TOPICS.ACCOUNT_CHANGED].map(t => bus.on(t,schedule));
  return { apply, markDelivered, updateSettings(patch) { Object.assign(settings,patch); schedule(); },
    get lastPlanResult() { return lastPlanResult; }, dispose() { clearTimeout(timer); offs.forEach(off => off()); } };
}
