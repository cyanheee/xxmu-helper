import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MIGRATION_VERSION, MIGRATION_FLAG_KEY, MIGRATION_BACKUP_KEY,
  needsMigration, convertLegacyScheduleCache, convertLegacyOps, createLegacyMigration,
} from '../../web/src/migration/legacy.js';
import { createHostBridge } from '../../web/src/platform/host.js';
import { createStorage } from '../../web/src/platform/storage.js';
import { createSnapshotStore } from '../../web/src/state/snapshot.js';
import { createEventBus, TOPICS } from '../../web/src/core/bus.js';
import { createManualClock } from '../../web/src/core/clock.js';
import { assessCandidate } from '../../web/src/domain/schedule-parse.js';
import { readOps, applyOps } from '../../web/src/domain/lesson-cmd.js';
import { createTodoStore } from '../../web/src/domain/todo.js';
import { createGradesStore } from '../../web/src/domain/grades.js';
import { createFocusController } from '../../web/src/domain/focus.js';
import { readCalendar } from '../../web/src/domain/calendar.js';

const OWNER = '20990000001';
const TERM = '2026-2027-1';
const START = '2026-08-31';
const TIMES = ['08:00~08:40', '08:50~09:30', '09:50~10:30', '10:40~11:20'];

/** 真实形状：照 web/sync.js buildSchedule / normalize 字段合成 */
function makeLegacySchedule(overrides = {}) {
  return {
    user: OWNER,
    synced_at: 1767200000, // 秒
    term: TERM,
    cells: [
      { day: 1, period: 1, courses: [{ name: '高等数学', teacher: '王老师', weeks: '1-16[1-2]', room: 'A201' }] },
      { day: 3, period: 3, courses: [{ name: '医用物理', teacher: '李老师', weeks: '1-9单周[3-4]', room: 'B102' }] },
    ],
    courses: [
      { name: '高等数学', teacher: '王老师', room: 'A201', day: 1, weeks: [1, 2, 3, 4, 5, 6, 7, 8], periods: [1, 2], raw_weeks: '1-8[1-2]' },
      { name: '医用物理', teacher: '李老师', room: 'B102', day: 3, weeks: [1, 3, 5, 7, 9], periods: [3, 4], raw_weeks: '1-9单周[3-4]' },
      { name: '有机化学实验', teacher: '赵老师', room: 'C303', day: 5, weeks: [2, 4, 6, 8], periods: [5, 6], raw_weeks: '2-8双周[5-6]' },
    ],
    times: TIMES.slice(),
    count: 3,
    showable: 3,
    bad_weeks: [],
    _source: 'app',
    ...overrides,
  };
}

function makeLegacyHomework() {
  return {
    works: [
      { name: '第一章习题', course: '高等数学', end: '2026-12-30 23:59', end_ts: 1798703940, status: '未提交', open: true },
    ],
    exams: [
      { name: '期末机考', course: '大学英语', end: '2027-01-10 10:00', end_ts: 1799588400, start_ts: 1799584800, status: '未考', upcoming: false },
    ],
    synced_at: 1767250000,
    courses: 2,
    errors: [],
  };
}

/**
 * 造可控 Host + createHostBridge + storage + snaps 环境。
 * opts: { prefs, scheduleCache, noAtomic, failSet(key), throwSet(key), silentDrop(key), omitHost }
 */
function makeEnv(opts = {}) {
  const prefs = new Map(Object.entries(opts.prefs || {}));
  const files = { schedule: opts.scheduleCache ?? '', homework: opts.homeworkFileCache ?? '' };
  const writes = [];
  const hostCalls = [];
  let cachedScheduleFail = !!opts.cachedScheduleWriteFail;

  const host = {
    getPref(k) { return prefs.get(k) ?? ''; },
    setPref(k, v) {
      writes.push([k, String(v)]);
      if (opts.throwSet && opts.throwSet(k)) throw new Error('模拟原生 setPref 抛异常');
      if (opts.failSet && opts.failSet(k)) return; // 模拟 Java commit() false / 静默未落盘
      prefs.set(k, String(v));
    },
    removePref(k) { prefs.delete(k); },
    cachedSchedule() { return files.schedule; },
    saveCachedSchedule(json) {
      hostCalls.push('saveCachedSchedule');
      if (cachedScheduleFail) return false;
      files.schedule = json; return true;
    },
    externalSchedule() { return ''; },
  };
  if (!opts.noAtomic) {
    host.saveScheduleAtomic = (json) => {
      hostCalls.push('saveScheduleAtomic');
      if (cachedScheduleFail) return false;
      files.schedule = json; return true;
    };
  }
  Object.assign(host, opts.extraHost || {});

  const raw = opts.useBareHost ? host : createHostBridge(host);
  const bridge = raw;
  const storage = createStorage({ bridge });
  const clock = opts.clock || createManualClock(1767300000000);
  const bus = createEventBus();
  const events = [];
  bus.on(TOPICS.SCHEDULE_CHANGED, (p) => events.push(['schedule', p]));
  bus.on(TOPICS.HOMEWORK_CHANGED, (p) => events.push(['homework', p]));
  const snaps = opts.snaps || createSnapshotStore({ storage, clock });
  return {
    host, bridge, storage, clock, bus, events, snaps, prefs, files, writes, hostCalls,
    env: { bridge, storage, snaps, bus, clock },
    setScheduleFail(v) { cachedScheduleFail = v; },
  };
}

/* ================= A. 常量与 needsMigration ================= */

test('A1 常量导出：MIGRATION_VERSION=3 及两个固定存储键', () => {
  assert.equal(MIGRATION_VERSION, 3);
  assert.equal(MIGRATION_FLAG_KEY, 'xxmu_migration_version');
  assert.equal(MIGRATION_BACKUP_KEY, 'xxmu_mig_v2_backup');
});

test('A2 needsMigration：标志缺失返回 true，且 bridge.getPref 严格单参调用', () => {
  let argLen = -1;
  const b = { getPref(...args) { argLen = args.length; assert.equal(args[0], MIGRATION_FLAG_KEY); return ''; } };
  assert.equal(needsMigration(b), true);
  assert.equal(argLen, 1);
});

test('A3 needsMigration：标志 0/1/2 需要迁移，3 及以上已完成', () => {
  for (const v of ['0', '1', '2']) assert.equal(needsMigration({ getPref: () => v }), true);
  for (const v of ['3', '4', '99']) assert.equal(needsMigration({ getPref: () => v }), false);
});

test('A4 needsMigration：非数字脏标志按需要迁移处理（幂等保护不丢数据）', () => {
  for (const v of ['abc', 'v3', 'NaN']) assert.equal(needsMigration({ getPref: () => v }), true);
});

test('A5 needsMigration：兼容 createHostBridge 且 getPref 抛异常时不误判为已完成', () => {
  const host = { getPref() { throw new Error('native fail'); } };
  assert.equal(needsMigration(createHostBridge(host)), true);
  const okBridge = createHostBridge({ getPref: (k) => (k === MIGRATION_FLAG_KEY ? '3' : '') });
  assert.equal(needsMigration(okBridge), false);
});

/* ================= B. convertLegacyScheduleCache 纯函数 ================= */

test('B1 转换真实 buildSchedule 缓存：课程/教师/教室/周次/节次/times/_source 全保留并标 _migratedFrom:2', () => {
  const src = makeLegacySchedule();
  const out = convertLegacyScheduleCache(JSON.stringify(src), { owner: OWNER, defaultTermId: TERM });
  assert.ok(out && typeof out === 'object');
  assert.equal(out._migratedFrom, 2);
  assert.equal(out._source, 'app');
  assert.equal(out.owner, OWNER);
  assert.equal(out.user, OWNER);
  assert.equal(out.term, TERM);
  assert.equal(out.termId, TERM);
  assert.equal(out.synced_at, src.synced_at);
  assert.deepEqual(out.times, TIMES);
  assert.equal(out.courses.length, 3);
  assert.deepEqual(out.courses[1], src.courses[1]); // 单周数组原样保留
  assert.deepEqual(out.courses[2], src.courses[2]); // 双周数组原样保留
  assert.deepEqual(out.cells, src.cells);
  assert.equal('committedAt' in out, false, '不伪造 committedAt，避免旧缓存压过新同步');
});

test('B2 周次兜底解析支持单双周与 [节次] 写法（weeks 缺失时从 raw_weeks 补齐）', () => {
  const src = makeLegacySchedule({
    courses: [
      { name: '单周课', teacher: '甲', room: 'R1', day: 2, weeks: [], periods: [], raw_weeks: '1-7(单周)[3-4]' },
      { name: '双周课', teacher: '乙', room: 'R2', day: 4, weeks: [], periods: [], raw_weeks: '2-6双周[1-2]' },
    ],
  });
  const out = convertLegacyScheduleCache(src, { owner: OWNER, defaultTermId: TERM });
  assert.deepEqual(out.courses[0].weeks, [1, 3, 5, 7]);
  assert.deepEqual(out.courses[0].periods, [3, 4]);
  assert.deepEqual(out.courses[1].weeks, [2, 4, 6]);
  assert.deepEqual(out.courses[1].periods, [1, 2]);
  assert.equal(out.showable, 2);
});

test('B3 bad_weeks 原样保留不丢，showable 与 count 按可展示课程统计', () => {
  const bad = [{ name: '神秘课程', raw_weeks: '待定周', day: 6, period: 7 }];
  const src = makeLegacySchedule({ bad_weeks: bad });
  const out = convertLegacyScheduleCache(src, { owner: OWNER, defaultTermId: TERM });
  assert.deepEqual(out.bad_weeks, bad);
  assert.equal(out.count, 3);
  assert.equal(out.showable, 3);
});

test('B4 defaultTermId 兜底补学期标签；已有 term 优先保留原标签', () => {
  const src = makeLegacySchedule({ term: undefined, termId: undefined, user: undefined });
  const out = convertLegacyScheduleCache(src, { owner: OWNER, defaultTermId: '2026-2027-2' });
  assert.equal(out.term, '2026-2027-2');
  assert.equal(out.termId, '2026-2027-2');
  assert.equal(out.user, OWNER);
  const keep = convertLegacyScheduleCache(makeLegacySchedule({ term: '2025-2026-2' }), { owner: OWNER, defaultTermId: '2026-2027-1' });
  assert.equal(keep.term, '2025-2026-2');
});

test('B5 坏 JSON / 非对象 / 无课程结构输入返回 null，不抛异常', () => {
  assert.equal(convertLegacyScheduleCache('{bad json', {}), null);
  assert.equal(convertLegacyScheduleCache('[1,2,3]', {}), null);
  assert.equal(convertLegacyScheduleCache('{"foo":1}', {}), null);
  assert.equal(convertLegacyScheduleCache(null, {}), null);
});

test('B6 不改入参对象，且普通有课旧缓存通过 v3 assessCandidate 校验（不会白屏被拒）', () => {
  const src = makeLegacySchedule();
  const snapshot = JSON.stringify(src);
  const out = convertLegacyScheduleCache(JSON.stringify(src), { owner: OWNER, defaultTermId: TERM });
  assert.equal(JSON.stringify(src), snapshot);
  const verdict = assessCandidate(out, null, 21);
  assert.equal(verdict.canReplace, true, verdict.reason);
});

/* ================= C. convertLegacyOps 纯函数 ================= */

function v1OpsFixture() {
  return [
    { type: 'stop', name: '高等数学', day: 0, periods: null, weeks: [9] }, // 旧版只写「第9周」时 day=0
    { type: 'stop', name: '医用物理', day: 3, periods: [3, 4], weeks: [2, 4] },
    { type: 'move', name: '大学英语', from: { weeks: [10], day: 5, periods: [1, 2] }, to: { weeks: [11], day: 6, periods: [3, 4], room: 'D401' } },
    { type: 'holiday', weeks: [6], name: '国庆调休', dates: '2026-10-05 ~ 2026-10-11' },
    { type: 'add', name: '学术讲座', day: 4, periods: [7, 8], weeks: [12], room: '报告厅', teacher: '', raw_weeks: '', _cmd: true },
  ];
}

test('C1 v1 数组转 {v:2,ops}，每条补 owner/term/termId，原 type/from/to/dates 全保留', () => {
  const src = v1OpsFixture();
  const r = convertLegacyOps(JSON.stringify(src), { owner: OWNER, termId: TERM, totalWeeks: 21 });
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  assert.equal(r.value.v, 2);
  assert.equal(r.ops.length, 5);
  for (const op of r.ops) {
    assert.equal(op.owner, OWNER);
    assert.equal(op.term, TERM);
    assert.equal(op.termId, TERM);
  }
  assert.equal(r.ops[0].type, 'stop');
  assert.equal('op' in r.ops[0], false, 'v1 stop 不塞 op 字段以保留 v2 day=0 兼容分支');
  assert.deepEqual(r.ops[2].from, src[2].from);
  assert.deepEqual(r.ops[2].to, src[2].to);
  assert.equal(r.ops[3].dates, '2026-10-05 ~ 2026-10-11');
  assert.equal(JSON.parse(r.text).v, 2);
});

test('C2 转换后 v2 指令通过真实 readOps 与 applyOps：本学期生效、下学期换学期后不重放', () => {
  const e = makeEnv({ prefs: { xxmu_kb_ops: JSON.stringify(v1OpsFixture()) } });
  const r = createLegacyMigration(e.env);
  const res = r.run({ owner: OWNER, termId: TERM, startDate: START, totalWeeks: 21 });
  assert.equal(res.ok, true);
  const storage = e.storage;
  const parsed = readOps(storage);
  assert.equal(parsed.status, 'ok');
  assert.equal(parsed.v, 2);

  const courses = [
    { name: '高等数学', day: 2, weeks: [9], periods: [1, 2], teacher: '王老师', room: 'A201' },
    { name: '高等数学', day: 3, weeks: [8], periods: [1, 2], teacher: '王老师', room: 'A201' },
    { name: '大学英语', day: 5, weeks: [10], periods: [1, 2], teacher: '孙老师', room: 'B201' },
    { name: '体育', day: 1, weeks: [6], periods: [1, 2], teacher: '周老师', room: '操场' },
  ];
  const calNow = { startDate: START, totalWeeks: 21, termId: TERM, owner: OWNER };
  const applied = applyOps(courses, parsed.ops, calNow);
  assert.equal(applied.ok, true, applied.warnings?.join(';'));
  assert.equal(applied.appliedCount, 4, 'stop(day=0 生效)、move、holiday(第6周放假)、add 共 4 条生效，医用物理 stop 无匹配只告警');
  assert.equal(applied.instances.some((c) => c.name === '体育' && c.week === 6), false, '第6周假期内的体育课被放假指令移除');
  assert.equal(applied.instances.some((c) => c.name === '高等数学' && c.week === 9), false, '第9周的高等数学被停掉');
  assert.equal(applied.instances.some((c) => c.name === '高等数学' && c.week === 8), true, '第8周同名课保留');
  assert.equal(applied.instances.some((c) => c.name === '大学英语' && c.day === 6 && c.week === 11), true, '调课落到新时间');

  const calNext = { startDate: '2027-09-06', totalWeeks: 21, termId: '2027-2028-1', owner: OWNER };
  const next = applyOps(courses, parsed.ops, calNext);
  assert.equal(next.ok, true);
  assert.equal(next.appliedCount, 0, '换学期后旧改课一条都不重放');
});

test('C3 迁移后的 v2 指令在 Java 小组件兼容的形状（wrapper.v=2 且元素带 type）', () => {
  const r = convertLegacyOps(JSON.stringify(v1OpsFixture()), { owner: OWNER, termId: TERM });
  const obj = JSON.parse(r.text);
  assert.equal(obj.v, 2);
  for (const op of obj.ops) {
    assert.ok(typeof op.type === 'string' && op.type.length > 0);
    assert.ok(Array.isArray(op.weeks) || op.type === 'move');
  }
});

test('C4 已带 {v:2, ops} 的输入无需转换，原对象与原文本原样保留', () => {
  const v2 = { v: 2, ops: [{ op: 'stop', type: 'stop', name: '物理', owner: 'other', term: 'other-term', weeks: [2] }] };
  const raw = JSON.stringify(v2);
  const r = convertLegacyOps(raw, { owner: OWNER, termId: TERM });
  assert.equal(r.ok, true);
  assert.equal(r.changed, false);
  assert.deepEqual(r.value, v2);
});

test('C5 坏 JSON 与非指令数组形状返回 ok:false，原文完整带回且不抛异常', () => {
  const bad = '[{"type":"stop","name":"高数"';
  const r = convertLegacyOps(bad, { owner: OWNER, termId: TERM });
  assert.equal(r.ok, false);
  assert.equal(r.raw, bad);
  assert.equal(typeof r.error, 'string');
  assert.equal(convertLegacyOps('{"foo":123}', {}).ok, false);
});

test('C6 脏元素（null/数字/未知类型）被剔除，合法指令与附加字段完整保留', () => {
  const arr = [null, 42, { type: 'unknown', name: 'x' }, { type: 'add', name: '辅修导论', day: 7, weeks: [3], periods: [9, 10], note: '自定义备注' }];
  const r = convertLegacyOps(JSON.stringify(arr), { owner: OWNER, termId: TERM });
  assert.equal(r.ok, true);
  assert.equal(r.ops.length, 1);
  assert.equal(r.ops[0].note, '自定义备注');
  assert.equal(r.ops[0].name, '辅修导论');
});

/* ================= D. run 完整迁移与集成 ================= */

test('D1 完整覆盖安装：课表原子写、改课转 v2、作业进快照、版本写 3', () => {
  const schedJson = JSON.stringify(makeLegacySchedule());
  const hwJson = JSON.stringify(makeLegacyHomework());
  const opsJson = JSON.stringify(v1OpsFixture());
  const e = makeEnv({
    scheduleCache: schedJson,
    prefs: { xxmu_kb_ops: opsJson, xxmu_cx_homework: hwJson },
  });
  const mig = createLegacyMigration(e.env);
  const res = mig.run({ owner: OWNER, termId: TERM, startDate: START, totalWeeks: 21 });
  assert.equal(res.ok, true);
  assert.deepEqual(res.errors, []);
  assert.ok(res.migrated.includes('schedule_cache'));
  assert.ok(res.migrated.includes('xxmu_kb_ops'));
  assert.ok(res.migrated.includes('chaoxing'));
  assert.equal(res.backupKey, MIGRATION_BACKUP_KEY);
  assert.deepEqual(e.hostCalls, ['saveScheduleAtomic'], '有 saveScheduleAtomic 时优先原子写');
  assert.equal(JSON.parse(e.files.schedule)._migratedFrom, 2);
  assert.equal(JSON.parse(e.prefs.get('xxmu_kb_ops')).v, 2);
  assert.equal(needsMigration(e.bridge), false);
  assert.equal(e.prefs.get(MIGRATION_FLAG_KEY), '3');
  assert.equal(mig.run({ owner: OWNER, termId: TERM }).alreadyDone, true);
});

test('D2 无 saveScheduleAtomic 时退回 saveCachedSchedule（createHostBridge.call 路径）并回读成功', () => {
  const e = makeEnv({ noAtomic: true, scheduleCache: JSON.stringify(makeLegacySchedule()) });
  const res = createLegacyMigration(e.env).run({ owner: OWNER, termId: TERM });
  assert.equal(res.ok, true);
  assert.deepEqual(e.hostCalls, ['saveCachedSchedule']);
  assert.equal(JSON.parse(e.files.schedule).owner, OWNER);
});

test('D3 成功迁移后发出 SCHEDULE_CHANGED 与 HOMEWORK_CHANGED 刷新事件（各带 {migrated:true}）', () => {
  const e = makeEnv({
    scheduleCache: JSON.stringify(makeLegacySchedule()),
    prefs: { xxmu_cx_homework: JSON.stringify(makeLegacyHomework()) },
  });
  const res = createLegacyMigration(e.env).run({ owner: OWNER, termId: TERM });
  assert.equal(res.ok, true);
  assert.deepEqual(e.events, [
    ['schedule', { migrated: true }],
    ['homework', { migrated: true }],
  ]);
});

test('D4 个人创作键原格式兼容真实 v3 store：mytodo 裸数组不加 owner 包装，focus/grades 原样可读', () => {
  const todoRaw = JSON.stringify([{ id: 't1', text: '交解剖学实验报告', due: '2026-12-30', done: false, at: 1767200000000 }]);
  const focusRaw = JSON.stringify({ settings: { mode: 'pomo', focusMin: 30, restMin: 5 }, log: { '2026-12-27': 45 } });
  const gradesRaw = JSON.stringify({ list: [{ name: '系统解剖学', credit: 3, score: 92, term: TERM }], saved_at: 1767200000000 });
  const e = makeEnv({ prefs: { xxmu_mytodo: todoRaw, xxmu_focus: focusRaw, xxmu_grades: gradesRaw } });
  const res = createLegacyMigration(e.env).run({ owner: OWNER, termId: TERM });
  assert.equal(res.ok, true);

  // 原键原值一字未改
  assert.equal(e.prefs.get('xxmu_mytodo'), todoRaw);
  assert.equal(e.prefs.get('xxmu_focus'), focusRaw);
  assert.equal(e.prefs.get('xxmu_grades'), gradesRaw);

  // 真实 domain store 直接读出
  const todo = createTodoStore({ storage: e.storage, bus: e.bus, clock: e.clock }).list();
  assert.equal(todo.ok, true);
  assert.equal(todo.todos[0].text, '交解剖学实验报告');
  assert.equal(todo.todos.length, 1);

  const grades = createGradesStore({ storage: e.storage, bus: e.bus }).load();
  assert.equal(grades.ok, true);
  assert.equal(grades.list.length, 1);
  assert.equal(grades.stat.gpa !== null, true);

  const focus = createFocusController({ storage: e.storage, bus: e.bus, clock: e.clock }).tick();
  assert.equal(focus.ok, true);
  assert.equal(focus.log['2026-12-27'], 45);
});

test('D5 主题/皮肤/提醒开关与学期日历键原样不动且 v3 readCalendar 直接读取', () => {
  const prefs = {
    xxmu_theme: 'dark', xxmu_skin: 'nova-brass',
    xxmu_remind_on: '1', xxmu_remind_mins: '30', xxmu_remind_hw: '1',
    xxmu_start: START, xxmu_weeks: '21', xxmu_term: TERM,
  };
  const e = makeEnv({ prefs });
  const res = createLegacyMigration(e.env).run({ owner: OWNER, termId: TERM });
  assert.equal(res.ok, true);
  for (const [k, v] of Object.entries(prefs)) assert.equal(e.prefs.get(k), v);
  const cal = readCalendar(e.storage);
  assert.equal(cal.ok, true);
  assert.equal(cal.value.termId, TERM);
  assert.equal(cal.value.startDate, START);
  assert.equal(cal.value.totalWeeks, 21);
});

test('D6 空环境（从未同步过的新装/刚清空）：迁移正常完成、版本落盘、不强造 lastGood', () => {
  const e = makeEnv();
  const res = createLegacyMigration(e.env).run({ owner: OWNER, termId: TERM });
  assert.equal(res.ok, true);
  assert.deepEqual(res.warnings, []);
  assert.equal(e.prefs.get(MIGRATION_FLAG_KEY), '3');
  assert.equal(e.snaps.getRecord('chaoxing').lastGood, null);
});

/* ================= E. 作业/多源快照导入规则 ================= */

test('E1 xxmu_cx_homework 导入 chaoxing lastGood：秒转毫秒、owner/term、meta 溯源字段齐全', () => {
  const hw = makeLegacyHomework();
  const e = makeEnv({ prefs: { xxmu_cx_homework: JSON.stringify(hw) } });
  const res = createLegacyMigration(e.env).run({ owner: OWNER, termId: TERM });
  assert.equal(res.ok, true);
  const rec = e.snaps.getRecord('chaoxing');
  assert.ok(rec.lastGood);
  assert.equal(rec.lastGood.committedAt, hw.synced_at * 1000);
  assert.equal(rec.lastGood.owner, OWNER);
  assert.equal(rec.lastGood.term, TERM);
  assert.equal(rec.lastGood.data.synced_at, hw.synced_at);
  assert.equal(rec.lastGood.data.works[0].name, '第一章习题');
  assert.deepEqual(rec.lastGood.meta, { migratedFrom: 'legacy', sourceKey: 'xxmu_cx_homework' });
});

test('E2 xxmu_cx_homework 原键原内容保留不动（Java ClassWidget/WidgetDue 桌面小组件继续可读）', () => {
  const hwJson = JSON.stringify(makeLegacyHomework());
  const e = makeEnv({ prefs: { xxmu_cx_homework: hwJson } });
  const res = createLegacyMigration(e.env).run({ owner: OWNER, termId: TERM });
  assert.equal(res.ok, true);
  assert.equal(e.prefs.get('xxmu_cx_homework'), hwJson);
  const parsed = JSON.parse(e.prefs.get('xxmu_cx_homework'));
  assert.equal(parsed.works[0].end_ts, 1798703940); // 小组件读 end_ts / name / course
});

test('E3 已存在更新的 lastGood 时不被旧缓存覆盖（新快照数据与 committedAt 原封不动）', () => {
  const hw = makeLegacyHomework(); // synced_at 1767250000 → 1767250000000
  const e = makeEnv({ prefs: { xxmu_cx_homework: JSON.stringify(hw) } });
  const newerData = { works: [], exams: [], synced_at: 1767280000, tag: 'newer-v3-sync' };
  e.snaps.commitSuccess('chaoxing', newerData, { committedAt: hw.synced_at * 1000 + 5000000, owner: OWNER, term: TERM });

  const res = createLegacyMigration(e.env).run({ owner: OWNER, termId: TERM });
  assert.equal(res.ok, true);
  assert.ok(res.skipped.includes('chaoxing'));
  const after = e.snaps.getRecord('chaoxing').lastGood;
  assert.equal(after.data.tag, 'newer-v3-sync');
  assert.equal(after.committedAt, hw.synced_at * 1000 + 5000000);
});

test('E4 已存在的 lastGood 更旧时（或为空时）旧缓存正常补写', () => {
  const hw = makeLegacyHomework();
  const e = makeEnv({ prefs: { xxmu_cx_homework: JSON.stringify(hw) } });
  e.snaps.commitSuccess('chaoxing', { works: [], exams: [], synced_at: 1700000000 }, { committedAt: 1700000000000 });
  const res = createLegacyMigration(e.env).run({ owner: OWNER, termId: TERM });
  assert.equal(res.ok, true);
  assert.equal(e.snaps.getRecord('chaoxing').lastGood.data.synced_at, hw.synced_at);
});

test('E5 synced_at 为 0：committedAt 用 clock.nowMs() 而 data.synced_at 保持 0；且已有快照时不覆盖', () => {
  const hw = { ...makeLegacyHomework(), synced_at: 0 };
  const clock = createManualClock(1767400000123);
  const e1 = makeEnv({ prefs: { xxmu_cx_homework: JSON.stringify(hw) }, clock });
  assert.equal(createLegacyMigration(e1.env).run({ owner: OWNER, termId: TERM }).ok, true);
  const good1 = e1.snaps.getRecord('chaoxing').lastGood;
  assert.equal(good1.committedAt, 1767400000123);
  assert.equal(good1.data.synced_at, 0);

  // 已有快照时，无时间戳旧缓存不得覆盖
  const e2 = makeEnv({ prefs: { xxmu_cx_homework: JSON.stringify(hw) }, clock });
  e2.snaps.commitSuccess('chaoxing', { tag: 'keep-me', works: [], exams: [], synced_at: 10 }, { committedAt: 1000 });
  assert.equal(createLegacyMigration(e2.env).run({ owner: OWNER, termId: TERM }).ok, true);
  assert.equal(e2.snaps.getRecord('chaoxing').lastGood.data.tag, 'keep-me');
});

test('E6 多源缓存键（xxmu_ykt_todo/xxmu_zhs_todo/xxmu_src_yuketang/xxmu_xq_capture_src）导入对应 domain，降级快照与坏 JSON 不污染 lastGood', () => {
  const e = makeEnv({
    prefs: {
      xxmu_ykt_todo: JSON.stringify({ works: [{ name: '雨课堂作业' }], exams: [], synced_at: 1767200100, state: 'ok' }),
      xxmu_src_yuketang: JSON.stringify({ works: [{ name: '较旧重复键' }], exams: [], synced_at: 1767200001, state: 'ok' }),
      xxmu_zhs_todo: JSON.stringify({ works: [], exams: [{ name: '知到考试' }], synced_at: 1767200200, state: 'ok' }),
      xxmu_xq_capture_src: JSON.stringify({ works: [], exams: [], synced_at: 0, state: 'degraded', error: '暂未接入' }),
      xxmu_src_zhihuishu: '{broken json',
    },
  });
  const res = createLegacyMigration(e.env).run({ owner: OWNER, termId: TERM });
  assert.equal(res.ok, true);
  assert.equal(e.snaps.getRecord('yuketang').lastGood.data.works[0].name, '雨课堂作业', '同源多键取 synced_at 最新者');
  assert.equal(e.snaps.getRecord('yuketang').lastGood.meta.sourceKey, 'xxmu_ykt_todo');
  assert.equal(e.snaps.getRecord('zhihuishu').lastGood.data.exams[0].name, '知到考试');
  assert.equal(e.snaps.getRecord('xiqueer').lastGood, null, 'degraded 空缓存不进 lastGood');
  assert.equal(e.prefs.get('xxmu_src_zhihuishu'), '{broken json', '坏 JSON 原键不动');
  assert.ok(res.warnings.some((w) => w.includes('xxmu_src_zhihuishu')));
});

/* ================= F. 备份、失败中止、幂等与断点重跑 ================= */

test('F1 迁移前先写完整原始备份：values 含全部原始 pref 原文与文件缓存原文，且是第一次 setPref', () => {
  const schedJson = JSON.stringify(makeLegacySchedule());
  const opsJson = JSON.stringify(v1OpsFixture());
  const hwJson = JSON.stringify(makeLegacyHomework());
  const e = makeEnv({
    scheduleCache: schedJson,
    prefs: { xxmu_kb_ops: opsJson, xxmu_cx_homework: hwJson, xxmu_mytodo: '[{"text":"背组胚"}]', xxmu_theme: 'light' },
  });
  const res = createLegacyMigration(e.env).run({ owner: OWNER, termId: TERM });
  assert.equal(res.ok, true);
  assert.equal(e.writes[0][0], MIGRATION_BACKUP_KEY, '第一次写入必须是备份键');
  const backupRaw = e.prefs.get(MIGRATION_BACKUP_KEY);
  const backup = JSON.parse(backupRaw);
  assert.equal(typeof backup.at, 'number');
  assert.equal(backup.values.xxmu_kb_ops, opsJson);
  assert.equal(backup.values.xxmu_cx_homework, hwJson);
  assert.equal(backup.values.xxmu_mytodo, '[{"text":"背组胚"}]');
  assert.equal(backup.values.xxmu_theme, 'light');
  assert.equal(backup.values.schedule_cache, schedJson);
});

test('F2 备份键写入失败（setPref 抛异常）：立即中止，0 个业务键被修改，报固定中文错误', () => {
  const schedJson = JSON.stringify(makeLegacySchedule());
  const opsJson = JSON.stringify(v1OpsFixture());
  const hwJson = JSON.stringify(makeLegacyHomework());
  const e = makeEnv({
    scheduleCache: schedJson,
    prefs: { xxmu_kb_ops: opsJson, xxmu_cx_homework: hwJson, xxmu_mytodo: '[{"text":"原值"}]' },
    throwSet: (k) => k === MIGRATION_BACKUP_KEY,
  });
  const res = createLegacyMigration(e.env).run({ owner: OWNER, termId: TERM });
  assert.equal(res.ok, false);
  assert.equal(res.error, '迁移前备份写入失败，已中止');
  assert.equal(e.prefs.get('xxmu_kb_ops'), opsJson);
  assert.equal(e.prefs.get('xxmu_cx_homework'), hwJson);
  assert.equal(e.prefs.get('xxmu_mytodo'), '[{"text":"原值"}]');
  assert.equal(e.files.schedule, schedJson);
  assert.equal(e.prefs.has(MIGRATION_FLAG_KEY), false);
  assert.equal(e.events.length, 0, '中止时不发刷新事件');
});

test('F3 备份回读被截断（写坏/掉字）：JSON 校验失败同样中止且业务键原值不变', () => {
  const opsJson = JSON.stringify(v1OpsFixture());
  const e = makeEnv({
    scheduleCache: JSON.stringify(makeLegacySchedule()),
    prefs: { xxmu_kb_ops: opsJson },
    extraHost: {
      setPref(k, v) {
        if (k === MIGRATION_BACKUP_KEY) e.prefs.set(k, v.slice(0, 15)); // 模拟截断落盘
        else e.prefs.set(k, String(v));
      },
    },
  });
  const res = createLegacyMigration(e.env).run({ owner: OWNER, termId: TERM });
  assert.equal(res.ok, false);
  assert.equal(res.error, '迁移前备份写入失败，已中止');
  assert.equal(e.prefs.get('xxmu_kb_ops'), opsJson);
  assert.equal(needsMigration(e.bridge), true);
});

test('F4 重复执行第二次返回 alreadyDone:true，零写入且原始备份不被覆盖、不重复发事件', () => {
  const e = makeEnv({
    scheduleCache: JSON.stringify(makeLegacySchedule()),
    prefs: { xxmu_kb_ops: JSON.stringify(v1OpsFixture()), xxmu_cx_homework: JSON.stringify(makeLegacyHomework()) },
  });
  const mig = createLegacyMigration(e.env);
  const first = mig.run({ owner: OWNER, termId: TERM });
  assert.equal(first.ok, true);
  const backupAfterFirst = e.prefs.get(MIGRATION_BACKUP_KEY);
  const writeCountAfterFirst = e.writes.length;
  const eventsAfterFirst = e.events.length;

  const second = mig.run({ owner: OWNER, termId: TERM });
  assert.equal(second.ok, true);
  assert.equal(second.alreadyDone, true);
  assert.deepEqual(second.migrated, []);
  assert.deepEqual(second.skipped, []);
  assert.equal(e.writes.length, writeCountAfterFirst, '第二次执行没有任何 setPref');
  assert.equal(e.prefs.get(MIGRATION_BACKUP_KEY), backupAfterFirst);
  assert.equal(e.events.length, eventsAfterFirst);
});

test('F5 迁移前已存在备份键（上次失败遗留）绝不覆盖，保留第一次迁移前真貌', () => {
  const legacyBackup = JSON.stringify({ at: 123456789, values: { xxmu_kb_ops: 'PRE_FIRST_RUN_ORIGINAL' } });
  const e = makeEnv({
    prefs: {
      [MIGRATION_BACKUP_KEY]: legacyBackup,
      xxmu_kb_ops: JSON.stringify(v1OpsFixture()),
    },
  });
  const res = createLegacyMigration(e.env).run({ owner: OWNER, termId: TERM });
  assert.equal(res.ok, true);
  assert.equal(e.prefs.get(MIGRATION_BACKUP_KEY), legacyBackup);
});

test('F6 模拟中途失败（xxmu_kb_ops 写失败）→ 版本标志不设置 → 恢复后重跑成功，且备份仍是第一次真貌', () => {
  const origOps = JSON.stringify(v1OpsFixture());
  const origSched = JSON.stringify(makeLegacySchedule());
  let failOps = true;
  const e = makeEnv({
    scheduleCache: origSched,
    prefs: { xxmu_kb_ops: origOps },
    failSet: (k) => failOps && k === 'xxmu_kb_ops',
  });
  const mig = createLegacyMigration(e.env);
  const r1 = mig.run({ owner: OWNER, termId: TERM });
  assert.equal(r1.ok, false);
  assert.ok(r1.errors.length > 0);
  assert.equal(e.prefs.get(MIGRATION_FLAG_KEY) ?? '', '', '中途失败不得写迁移完成标志');
  assert.equal(needsMigration(e.bridge), true);
  const backup1 = e.prefs.get(MIGRATION_BACKUP_KEY);
  assert.ok(JSON.parse(backup1).values.xxmu_kb_ops === origOps);
  assert.equal(JSON.parse(backup1).values.schedule_cache, origSched);
  assert.equal(e.prefs.get('xxmu_kb_ops'), origOps, 'xxmu_kb_ops 写失败时原值未被破坏');

  // 恢复存储能力后重跑
  failOps = false;
  const r2 = mig.run({ owner: OWNER, termId: TERM, startDate: START, totalWeeks: 21 });
  assert.equal(r2.ok, true);
  assert.equal(e.prefs.get(MIGRATION_FLAG_KEY), '3');
  assert.equal(JSON.parse(e.prefs.get('xxmu_kb_ops')).v, 2);
  assert.equal(e.prefs.get(MIGRATION_BACKUP_KEY), backup1, '重跑不覆盖第一次备份快照');
  assert.equal(JSON.parse(r2 && e.files.schedule).courses.length, 3);
});

test('F7 课表缓存文件写入失败：run 返回 ok:false 且不写版本标志，修复后可重试', () => {
  const origSched = JSON.stringify(makeLegacySchedule());
  const e = makeEnv({ scheduleCache: origSched, cachedScheduleWriteFail: true });
  const mig = createLegacyMigration(e.env);
  const r1 = mig.run({ owner: OWNER, termId: TERM });
  assert.equal(r1.ok, false);
  assert.equal(e.prefs.get(MIGRATION_FLAG_KEY) ?? '', '');
  assert.equal(e.files.schedule, origSched);
  e.setScheduleFail(false);
  const r2 = mig.run({ owner: OWNER, termId: TERM });
  assert.equal(r2.ok, true);
  assert.equal(e.prefs.get(MIGRATION_FLAG_KEY), '3');
});

test('F8 快照 commitSuccess 失败/抛异常：run 返回 ok:false 且不写版本标志，重跑可完成', () => {
  let broken = true;
  const e = makeEnv({ prefs: { xxmu_cx_homework: JSON.stringify(makeLegacyHomework()) } });
  const flakySnaps = {
    getRecord: (d) => e.snaps.getRecord(d),
    commitSuccess(d, data, meta) {
      if (broken) return { ok: false, error: '模拟磁盘满' };
      return e.snaps.commitSuccess(d, data, meta);
    },
  };
  const mig = createLegacyMigration({ ...e.env, snaps: flakySnaps });
  const r1 = mig.run({ owner: OWNER, termId: TERM });
  assert.equal(r1.ok, false);
  assert.equal(e.prefs.get(MIGRATION_FLAG_KEY) ?? '', '');
  assert.equal(e.snaps.getRecord('chaoxing').lastGood, null);
  broken = false;
  const r2 = mig.run({ owner: OWNER, termId: TERM });
  assert.equal(r2.ok, true);
  assert.equal(e.prefs.get(MIGRATION_FLAG_KEY), '3');
});

test('F9 版本标志写入失败：返回 ok:false 且 needsMigration 保持 true', () => {
  const e = makeEnv({ failSet: (k) => k === MIGRATION_FLAG_KEY });
  const res = createLegacyMigration(e.env).run({ owner: OWNER, termId: TERM });
  assert.equal(res.ok, false);
  assert.equal(needsMigration(e.bridge), true);
});

test('F10 run 遇到 xxmu_kb_ops 坏 JSON：原键原文不动、warnings 与 skipped 有记录，其余照常迁移成功', () => {
  const badOps = '[{"type":"stop","name":"未闭合"';
  const e = makeEnv({
    scheduleCache: JSON.stringify(makeLegacySchedule()),
    prefs: { xxmu_kb_ops: badOps, xxmu_cx_homework: JSON.stringify(makeLegacyHomework()) },
  });
  const res = createLegacyMigration(e.env).run({ owner: OWNER, termId: TERM });
  assert.equal(res.ok, true);
  assert.equal(e.prefs.get('xxmu_kb_ops'), badOps, '坏 JSON 原文绝不能被覆盖');
  assert.ok(res.skipped.includes('xxmu_kb_ops'));
  assert.ok(res.warnings.some((w) => w.includes('xxmu_kb_ops')));
  assert.ok(res.migrated.includes('schedule_cache'));
  assert.ok(res.migrated.includes('chaoxing'));
  assert.equal(e.prefs.get(MIGRATION_FLAG_KEY), '3');
});

test('F11 桥契约直接兼容裸 Host（无 createHostBridge 包装、setPref 无返回值）以及无 .raw 的简单桥', () => {
  // 1) 裸 Host（getPref/setPref/cachedSchedule/saveCachedSchedule 直接挂在 bridge 上）
  const prefs = new Map();
  const bare = {
    getPref(k) { return prefs.get(k) ?? ''; },
    setPref(k, v) { prefs.set(k, String(v)); }, // 无返回
    cachedSchedule: () => '',
    saveCachedSchedule() { return true; },
  };
  const r1 = createLegacyMigration({ bridge: bare }).run({ owner: OWNER, termId: TERM });
  assert.equal(r1.ok, true);
  assert.equal(prefs.get(MIGRATION_FLAG_KEY), '3');

  // 2) 只有 getPref/setPref 的极简 mock，getPref 断言严格单参
  const store = new Map();
  let singleArgViolations = 0;
  const minimalBridge = {
    getPref(k) { if (arguments.length !== 1) singleArgViolations++; return store.get(k) ?? ''; },
    setPref(k, v) { store.set(k, String(v)); },
  };
  assert.equal(needsMigration(minimalBridge), true);
  const r2 = createLegacyMigration({ bridge: minimalBridge, snaps: { getRecord: () => ({ lastGood: null }), commitSuccess: () => ({ ok: true }) } }).run();
  assert.equal(r2.ok, true);
  assert.equal(singleArgViolations, 0);
  assert.equal(store.get(MIGRATION_FLAG_KEY), '3');
});
