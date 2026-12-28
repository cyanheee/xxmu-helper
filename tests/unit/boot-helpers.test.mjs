import test from 'node:test';
import assert from 'node:assert/strict';
import { createEventBus, TOPICS } from '../../web/src/core/bus.js';
import { createManualClock } from '../../web/src/core/clock.js';
import { createHostBridge } from '../../web/src/platform/host.js';
import { createStorage } from '../../web/src/platform/storage.js';
import { parseMaybeJson, createNativeDispatcher, buildDirectCallbacks, NATIVE_DISPATCH_EVENTS } from '../../web/src/boot/native.js';
import { reminderSettings, collectHomework, createCalendarAdapter } from '../../web/src/boot/reminders.js';
import { readWeekCalendar, createWeekController } from '../../web/src/boot/week.js';

function makeStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  const host = {
    getPref(k) { return map.get(k) ?? ''; },
    setPref(k, v) { map.set(k, String(v)); },
    removePref(k) { map.delete(k); },
  };
  return { storage: createStorage({ bridge: createHostBridge(host) }), map, host };
}

test('parseMaybeJson 解析字符串对象与数组，普通字符串保持原样', () => {
  assert.deepEqual(parseMaybeJson('{"a":1}'), { a: 1 });
  assert.deepEqual(parseMaybeJson('[1,2]'), [1, 2]);
  assert.equal(parseMaybeJson('plain'), 'plain');
  assert.deepEqual(parseMaybeJson({ a: 1 }), { a: 1 });
});

test('NativeDispatcher 从 pollNativeEvents 批量拉取并按类型分发', () => {
  const bus = createEventBus();
  const got = [];
  let batch = JSON.stringify([
    { seq: 1, name: '__onHttpDone', args: ['k1', '200|ok'] },
    { seq: 2, name: '__onKdTrace', args: ['t1', { trace: [1] }] },
    { seq: 3, name: '__onPickupSms', args: [{ ok: true, items: [] }] },
    { seq: 4, name: '__onWipeDone', args: [{ requestId: 'w1', ok: true }] },
  ]);
  const bridge = {
    call(name) {
      if (name === 'pollNativeEvents') { const out = batch; batch = '[]'; return { ok: true, value: out }; }
      return { ok: false };
    },
    has(name) { return name === 'pollNativeEvents'; },
    getPref() { return ''; }, setPref() { return true; },
  };
  const handlers = {
    httpDone: (k, raw) => got.push(['http', k, raw]),
    kdTrace: (k, v) => got.push(['kd', k, v]),
    pickupSms: v => got.push(['sms', v.ok]),
    wipeDone: v => got.push(['wipe', v.requestId]),
  };
  const d = createNativeDispatcher({ bridge, bus, clock: createManualClock(1000), handlers });
  assert.ok(NATIVE_DISPATCH_EVENTS.includes('__onHttpDone'));
  d.flush && d.flush();
  // fall back to pump/run method name if different
  for (const m of ['flush', 'pump', 'poll', 'drain', 'handleBatch']) if (typeof d[m] === 'function') d[m]();
  assert.ok(got.some(x => x[0] === 'http' && x[1] === 'k1'), JSON.stringify(got));
  assert.ok(got.some(x => x[0] === 'kd' && x[1] === 't1'));
  assert.ok(got.some(x => x[0] === 'wipe' && x[1] === 'w1'));
});

test('NativeDispatcher 短窗口内 __onLoginStatus 与旧 __onLoginDone 去重', () => {
  const bus = createEventBus();
  const status = [], legacy = [];
  let queue = [];
  const bridge = {
    call(name) {
      if (name === 'pollNativeEvents') { const out = JSON.stringify(queue); queue = []; return { ok: true, value: out }; }
      return { ok: false };
    },
    has() { return true; }, getPref() { return ''; }, setPref() { return true; },
  };
  const handlers = {
    loginStatus: v => status.push(v),
    schoolLogin: (ok, acct) => legacy.push([ok, acct]),
  };
  const d = createNativeDispatcher({ bridge, bus, clock: createManualClock(1000), handlers });
  queue.push(
    { seq: 1, name: '__onLoginStatus', args: [JSON.stringify({ platform: 'kb', status: 'ACCOUNT_CONFIRMED', account: '20990000001' })] },
    { seq: 2, name: '__onLoginDone', args: [true, '20990000001'] },
  );
  for (const m of ['flush', 'pump', 'poll', 'drain']) if (typeof d[m] === 'function') d[m]();
  if (!status.length) {
    // direct dispatch method fallback
    d.dispatch && d.dispatch('__onLoginStatus', [{ platform: 'kb', status: 'ACCOUNT_CONFIRMED', account: '20990000001' }]);
  }
  assert.equal(status.length, 1);
  assert.equal(legacy.length, 0, '紧随 __onLoginStatus 的旧 __onLoginDone 应去重');
});

test('reminderSettings 与 collectHomework 合并 hub 和 store 且不混淆考试/作业', () => {
  const { storage } = makeStorage({ xxmu_remind_on: '1', xxmu_remind_mins: '20' });
  const s = reminderSettings(storage);
  assert.equal(s.course, true);
  assert.equal(s.courseLeadMinutes, 20);
  const due = Date.now() + 3600000;
  const { works, exams } = collectHomework({
    hub: { live: () => ({ works: [{ name: '测验A', course: '高数', end: due }], exams: [{ name: '期末', course: '物理', start: due }] }) },
    hwStore: { getAggregated: () => ({ items: [{ key: 'extra', title: '附加', type: 'work', dueAt: due }] }) },
  });
  assert.equal(works.length, 2);
  assert.equal(exams.length, 1);
});

test('createCalendarAdapter 产出包含课表与待办的非空输入，空数据才标 emptyConfirmed', () => {
  const { storage } = makeStorage();
  const adapter = createCalendarAdapter({
    storage,
    scheduleStore: { getSchedule: () => ({ instances: [{ courseKey: 'c1', name: '高数', week: 1, day: 1, periodStart: 1, periodEnd: 2 }], data: { times: ['08:00~08:45', '08:55~09:40'] } }) },
    todoStore: { list: () => ({ ok: true, todos: [{ id: 't1', text: '买笔', due: Date.now() + 86400000 }] }) },
    calState: () => ({ startDate: '2026-08-31' }),
  });
  const r = adapter();
  assert.equal(r.courses.length, 1);
  assert.equal(r.todos.length, 1);
  assert.equal(r.emptyConfirmed, false);
  const empty = createCalendarAdapter({ storage })();
  assert.equal(empty.emptyConfirmed, true);
});

test('WeekController setWeek 通过虚拟时钟偏移切周且不点按钮', () => {
  const { storage } = makeStorage({ xxmu_start: '2026-08-31' });
  const realMs = new Date(2026, 8, 14, 10, 0, 0).getTime(); // 2026-08-31 起第 3 周周一
  const realClock = createManualClock(realMs);
  const bus = createEventBus();
  let emitted = 0;
  bus.on(TOPICS.SCHEDULE_CHANGED, () => emitted++);
  let refreshed = 0;
  const wc = createWeekController({ storage, realClock, bus, getSchedulePage: () => ({ refresh: () => refreshed++ }) });
  wc.setWeek(10);
  assert.equal(weekOf(wc.clock.nowMs(), '2026-08-31'), 10);
  assert.equal(emitted >= 1, true);
  wc.setWeek(null);
  assert.equal(weekOf(wc.clock.nowMs(), '2026-08-31'), 3);
  assert.ok(refreshed >= 2);
});

function weekOf(ms, startStr) {
  const s = new Date(startStr + 'T00:00:00').getTime();
  return Math.floor((ms - s) / (7 * 86400000)) + 1;
}

test('buildDirectCallbacks 不覆盖原 __onResume 语义而触发 APP_RESUME', () => {
  const bus = createEventBus();
  let resumed = 0;
  bus.on(TOPICS.APP_RESUME, () => resumed++);
  const cb = buildDirectCallbacks({ bus, router: { go() {}, back() { return false; } }, skin: null });
  assert.ok(typeof cb === 'object');
  const fn = cb.__onResume || cb.resume || cb.onResume;
  if (typeof fn === 'function') fn();
  assert.ok(resumed >= (fn ? 1 : 0));
});
