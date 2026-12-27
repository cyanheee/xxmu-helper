/**
 * 旧版（v2.23.1 及更早）本地数据 → v3 无损迁移模块。
 *
 * 设计红线：
 * 1. 先备份后动手：任何业务键被改写前，先把全部相关原始 pref 字符串与课表/作业文件缓存原文
 *    写入唯一备份键 `xxmu_mig_v2_backup` 并回读校验；备份写不进立即中止，0 个业务键被动。
 * 2. 备份永不二次覆盖：一旦备份键已存在（含上次中途失败留下的），重跑只复用，绝不清掉第一次的真貌。
 * 3. 坏 JSON 绝不覆盖原文：解析失败的原样保留，记入 warnings 与 skipped，其余正常数据照常迁移。
 * 4. 幂等与可重试：只有全部写入回读验证通过后才写 `xxmu_migration_version = '3'`；
 *    版本标志 >= 3 时再次调用直接返回 `alreadyDone:true`，不做任何写入。
 *
 * 桥契约（固定约定，方便 boot.js 直接传 createHostBridge(host) 的返回值）：
 * - `bridge.getPref(key)`：单参数，返回字符串，无值返回 `''`。
 * - `bridge.setPref(key, value)`：写字符串；返回值若为 `false` 视为立即失败，其余靠回读验证。
 * - 可选课表文件缓存能力（裸 Host 或 createHostBridge 封装均可）：
 *   `has(name)` / `call(name, ...args)`（返回 `{ok, value}`），或直接 `bridge.raw.<name>`。
 *   读：`cachedSchedule()` → 字符串；写：优先 `saveScheduleAtomic(json)`（返回 true），
 *   否则 `saveCachedSchedule(json)`，写后统一用 `cachedSchedule()` 回读比对。
 */

import { TOPICS } from '../core/bus.js';
import { systemClock } from '../core/clock.js';

export const MIGRATION_VERSION = 3;
export const MIGRATION_FLAG_KEY = 'xxmu_migration_version';
export const MIGRATION_BACKUP_KEY = 'xxmu_mig_v2_backup';

/** 备份里课表/作业文件缓存原文的字段名（沿用旧 export.js 命名） */
const BACKUP_SCHEDULE_FILE = 'schedule_cache';
const BACKUP_HOMEWORK_FILE = 'homework_cache';

/** 需要在迁移前备份的相关 SharedPreferences 原始字符串键 */
const BACKUP_PREF_KEYS = [
  'xxmu_start', 'xxmu_weeks', 'xxmu_term', 'xxmu_user',
  'xxmu_kb_ops', 'xxmu_kb_ok',
  'xxmu_mytodo', 'xxmu_focus',
  'xxmu_grades', 'xxmu_grades_revealed', 'xxmu_gpa_target', 'xxmu_gpa_remain',
  'xxmu_theme', 'xxmu_skin', 'xxmu_sort', 'xxmu_filter', 'xxmu_done_view', 'xxmu_launch_tab',
  'xxmu_remind_on', 'xxmu_remind_mins', 'xxmu_remind_mode',
  'xxmu_remind_hw', 'xxmu_remind_hw_lead', 'xxmu_remind_exam_lead',
  'xxmu_remind_todo', 'xxmu_remind_todo_lead',
  'xxmu_cx_homework', 'xxmu_cx_at', 'xxmu_cx_dead',
  'xxmu_ykt_todo', 'xxmu_ykt_todo__bound', 'xxmu_ykt_region',
  'xxmu_zhs_todo', 'xxmu_zhs_mode',
  'xxmu_xq_capture_src', 'xxmu_xq_auto',
  'xxmu_src_chaoxing', 'xxmu_src_yuketang', 'xxmu_src_zhihuishu', 'xxmu_src_xiqueer',
  'xxmu_src_filter',
  'xxmu_water_devs', 'xxmu_water_guard', 'xxmu_water_settle',
  'xxmu_wiki_mine', 'xxmu_guide_mine',
  'xxmu_kfree_campus', 'xxmu_kfree_build', 'xxmu_elec_room',
];

/** 迁移时「只校验备份、绝不改写」的个人创作与偏好键（v3 domain 直接读同键同格式） */
const PRESERVE_JSON_PREF_KEYS = ['xxmu_mytodo', 'xxmu_focus', 'xxmu_grades'];

/**
 * 旧作业/考试缓存候选键 → v3 SnapshotStore domain 映射。
 * - domain 用稳定的来源 id（chaoxing / yuketang / zhihuishu / xiqueer）。
 * - xxmu_cx_homework 原键原内容保留给 Java 桌面小组件（ClassWidget/WidgetDue）读取。
 * - 同一 domain 有多个候选键时选 synced_at 最新的一份导入 lastGood。
 */
const LEGACY_SOURCE_GROUPS = [
  { domain: 'chaoxing', source: 'chaoxing', keys: ['xxmu_cx_homework', 'xxmu_src_chaoxing'] },
  { domain: 'yuketang', source: 'yuketang', keys: ['xxmu_ykt_todo', 'xxmu_src_yuketang'] },
  { domain: 'zhihuishu', source: 'zhihuishu', keys: ['xxmu_zhs_todo', 'xxmu_src_zhihuishu'] },
  { domain: 'xiqueer', source: 'xiqueer', keys: ['xxmu_xq_capture_src', 'xxmu_src_xiqueer'] },
];

const VALID_OP_TYPES = new Set(['stop', 'move', 'add', 'holiday']);

/* ---------------- 基础工具 ---------------- */

const isPlainObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function toIntArray(value, max = 200) {
  if (!Array.isArray(value)) return [];
  const set = new Set();
  for (const n of value) {
    const v = Number(n);
    if (Number.isInteger(v) && v > 0 && v <= max) set.add(v);
  }
  return [...set].sort((a, b) => a - b);
}

/** 展开逗号/区间数字段（不含单双周逻辑，供下面复用） */
function expandNumSeg(seg, max) {
  const out = [];
  for (const part of String(seg || '').split(',')) {
    const t = part.trim();
    if (!t) continue;
    const m = /^(\d+)(?:-(\d+))?$/.exec(t);
    if (!m) continue;
    const a = +m[1], b = +(m[2] || m[1]);
    if (a < 1 || b < a || b > max) continue;
    for (let i = a; i <= b; i++) out.push(i);
  }
  return out;
}

/**
 * 纯函数：解析旧版周次原文（兼容 `1-16[3-4]`、`1-8,9-16`、`1-16(单)`、`单周`、`双周` 等写法）。
 * 仅用于旧课表 `courses` 缺 `weeks` 数组时的兜底补齐；已有 `weeks` 数组原样保留。
 */
function parseWeeksFallback(rawWeeks, fallbackPeriod, maxWeeks = 53) {
  let s = String(rawWeeks || '').normalize('NFKC').replace(/\s+/g, '');
  if (!s) return { weeks: [], periods: [] };
  let periods = [];
  const br = /\[([^\]]+)\]节?$/.exec(s);
  if (br) {
    periods = [...new Set(expandNumSeg(br[1], 30))].sort((a, b) => a - b);
    s = s.slice(0, br.index);
  }
  if (!periods.length && fallbackPeriod > 0) periods = [fallbackPeriod];

  let parity = null;
  if (/单/.test(s)) parity = 1;
  else if (/双/.test(s)) parity = 0;
  s = s.replace(/[单双]周?|[周次]/g, '').replace(/[()（）]/g, '');
  const weeks = [...new Set(expandNumSeg(s, maxWeeks))]
    .filter((w) => parity == null || w % 2 === parity)
    .sort((a, b) => a - b);
  return { weeks, periods };
}

/** 统一读取课表文件缓存（支持 createHostBridge 封装或裸 Host） */
function readCachedScheduleFile(bridge) {
  if (!bridge) return '';
  try {
    if (typeof bridge.call === 'function' && (bridge.has?.('cachedSchedule') || bridge.has === undefined)) {
      const r = bridge.call('cachedSchedule');
      if (r && r.ok && typeof r.value === 'string') return r.value;
      if (r && r.ok) return r.value == null ? '' : String(r.value);
    }
    if (typeof bridge.raw?.cachedSchedule === 'function') {
      const v = bridge.raw.cachedSchedule();
      return v == null ? '' : String(v);
    }
    if (typeof bridge.cachedSchedule === 'function') {
      const v = bridge.cachedSchedule();
      return v == null ? '' : String(v);
    }
  } catch { /* 读取异常按空串处理 */ }
  return '';
}

/** 读取可选的 Java 文件作业缓存（只进备份，不强行改写） */
function readCachedHomeworkFile(bridge) {
  if (!bridge) return '';
  try {
    if (typeof bridge.call === 'function' && bridge.has?.('cachedHomework')) {
      const r = bridge.call('cachedHomework');
      if (r && r.ok) return r.value == null ? '' : String(r.value);
    }
    if (typeof bridge.raw?.cachedHomework === 'function') {
      const v = bridge.raw.cachedHomework();
      return v == null ? '' : String(v);
    }
  } catch { /* 忽略 */ }
  return '';
}

/* ---------------- 纯转换函数 ---------------- */

/**
 * 纯函数：把旧版 `Host.cachedSchedule()` 的 JSON 转成 v3 `schedule-store` 兼容对象。
 * - 保留原 `times` 作息、`courses` 教师/教室/周次/节次、`cells`、`bad_weeks` 与 `synced_at`（秒）；
 * - 补 `owner` 与 `termId`，`user` 缺省时用 owner 补齐；`term` 优先保留原学期标签，缺省用 `defaultTermId`；
 * - 标 `_migratedFrom: 2`；不写 `committedAt`，避免旧缓存被误判成比新同步还新。
 * @returns {object|null} 转换后的 JSON 对象；输入不是合法 JSON 对象时返回 null。
 */
export function convertLegacyScheduleCache(rawJson, { owner = '', defaultTermId = '' } = {}) {
  let data = rawJson;
  if (typeof rawJson === 'string') {
    try { data = JSON.parse(rawJson); } catch { return null; }
  }
  if (!isPlainObj(data)) return null;
  if (!Array.isArray(data.courses) && !Array.isArray(data.cells)) return null;

  const courses = [];
  const extraBad = [];
  if (Array.isArray(data.courses)) {
    for (const c of data.courses) {
      if (!isPlainObj(c)) continue;
      const fallbackPeriod = Number(c.period) || (Array.isArray(c.periods) ? Number(c.periods[0]) : 0) || 0;
      let weeks = toIntArray(c.weeks);
      let periods = toIntArray(c.periods, 30);
      if (!weeks.length && c.raw_weeks) {
        const p = parseWeeksFallback(c.raw_weeks, fallbackPeriod);
        weeks = p.weeks;
        if (!periods.length) periods = p.periods;
      }
      const item = {
        ...c,
        name: typeof c.name === 'string' ? c.name : String(c.name ?? ''),
        teacher: c.teacher == null ? '' : String(c.teacher),
        room: c.room == null ? '' : String(c.room),
        day: Number(c.day) || 0,
        weeks,
        periods,
        raw_weeks: c.raw_weeks ?? c.rawWeeks ?? '',
      };
      courses.push(item);
      if (item.day > 0 && weeks.length === 0 && item.raw_weeks) {
        extraBad.push({ name: item.name, raw_weeks: item.raw_weeks, day: item.day, period: periods[0] || fallbackPeriod });
      }
    }
  } else if (Array.isArray(data.cells)) {
    // 极老缓存只有 cells 时兜底展开（cells 项形如 {day, period, courses:[{name,teacher,weeks,room}]}）
    for (const cell of data.cells) {
      if (!isPlainObj(cell) || !Array.isArray(cell.courses)) continue;
      for (const c of cell.courses) {
        if (!isPlainObj(c)) continue;
        const p = parseWeeksFallback(c.weeks, Number(cell.period) || 0);
        courses.push({
          name: String(c.name ?? ''), teacher: String(c.teacher ?? ''), room: String(c.room ?? ''),
          day: Number(cell.day) || 0, weeks: p.weeks, periods: p.periods.length ? p.periods : [Number(cell.period) || 0].filter(Boolean),
          raw_weeks: String(c.weeks ?? ''),
        });
      }
    }
  }

  const badWeeks = Array.isArray(data.bad_weeks)
    ? data.bad_weeks.map((b) => (isPlainObj(b) ? { ...b } : b))
    : [];
  const seenBad = new Set(badWeeks.map((b) => JSON.stringify(isPlainObj(b) ? [b.name, b.day, b.raw_weeks] : b)));
  for (const b of extraBad) {
    const sig = JSON.stringify([b.name, b.day, b.raw_weeks]);
    if (!seenBad.has(sig)) { seenBad.add(sig); badWeeks.push(b); }
  }

  const ownerVal = owner || data.owner || data.user || '';
  const userVal = data.user || owner || '';
  const termVal = data.term || defaultTermId || '';
  const termIdVal = data.termId || data.term || defaultTermId || '';
  const showable = courses.filter((c) => c.weeks.length > 0).length;

  const out = {
    ...data,
    user: userVal,
    owner: ownerVal,
    term: termVal,
    termId: termIdVal,
    synced_at: Number(data.synced_at) || 0,
    cells: Array.isArray(data.cells) ? data.cells : [],
    courses,
    times: Array.isArray(data.times) ? data.times.slice() : [],
    count: courses.length,
    showable,
    bad_weeks: badWeeks,
    _source: data._source || 'app',
    _migratedFrom: 2,
  };
  if (courses.length === 0) out.authoritativeEmpty = true;
  return out;
}

/**
 * 纯函数：把旧版 `xxmu_kb_ops`（v1 裸数组）转成 v2 `{v:2, ops:[...]}`。
 * - 每条指令补 `owner`、`term`、`termId` 绑定当前账号与当前学期，防止下学期换学期后错误重放；
 * - 保留 v1 的 `type` 字段且不额外塞 `op` 字段，使 v2 `normalize` 对 `stop` 的 `day:0` 兼容分支继续生效，
 *   同时保留 `type` 让 Java `ClassWidget.readOps` 与 v3 `readOps` 校验都能识别；
 * - 已是 `{v:2,...}` 的对象（或 `v===2` 包装）原样保留，不改动。
 * @returns {{ok:boolean, changed:boolean, ops:Array, value:object|null, text:string, migrated:number, error?:string, raw?:string}}
 */
export function convertLegacyOps(rawText, { owner = '', termId = '' } = {}) {
  const rawStr = typeof rawText === 'string' ? rawText : JSON.stringify(rawText ?? null);
  let parsed = rawText;
  if (typeof rawText === 'string') {
    try { parsed = JSON.parse(rawText); } catch (e) {
      return { ok: false, changed: false, ops: [], value: null, text: rawStr, raw: rawStr, migrated: 0, error: `JSON 解析失败：${e && e.message || e}` };
    }
  }

  if (isPlainObj(parsed) && parsed.v === 2 && Array.isArray(parsed.ops)) {
    return { ok: true, changed: false, ops: parsed.ops, value: parsed, text: rawStr, migrated: 0 };
  }

  if (!Array.isArray(parsed)) {
    return { ok: false, changed: false, ops: [], value: null, text: rawStr, raw: rawStr, migrated: 0, error: '改课指令不是 v1 数组或 v2 {v:2,ops} 对象' };
  }

  const out = [];
  for (const item of parsed) {
    if (!isPlainObj(item)) continue;
    const type = item.type || item.op;
    if (!VALID_OP_TYPES.has(type)) continue;
    const row = {
      ...item,
      type: item.type || type,
      owner: String(owner || ''),
      term: String(termId || ''),
      termId: String(termId || ''),
    };
    // 确保不意外多出 op 字段（v1 原生无 op 字段时保留 v2 兼容分支）
    if (!Object.prototype.hasOwnProperty.call(item, 'op')) delete row.op;
    out.push(row);
  }

  const value = { v: 2, ops: out };
  return { ok: true, changed: true, ops: out, value, text: JSON.stringify(value), migrated: out.length };
}

/* ---------------- 迁移器 ---------------- */

/**
 * 创建旧数据迁移器。
 * @param {object} deps
 * @param {object} deps.bridge Host 桥（约定 `getPref(k)` 单参、`setPref(k,v)`，见文件头契约）
 * @param {object} [deps.storage] 可选 createStorage 实例（bridge 缺省时兜底取 storage.bridge）
 * @param {object} deps.snaps SnapshotStore 实例（`getRecord(domain)` / `commitSuccess(domain, data, meta)`）
 * @param {object} deps.bus 事件总线（`emit(TOPICS.SCHEDULE_CHANGED, ...)`）
 * @param {object} [deps.clock] `{ nowMs() }` 时钟，缺省用 systemClock
 */
export function createLegacyMigration({ bridge, storage, snaps, bus, clock } = {}) {
  const B = bridge || storage?.bridge || null;
  const CLK = (clock && typeof clock.nowMs === 'function') ? clock : systemClock;

  function getPref(key) {
    try {
      if (typeof B?.getPref === 'function') {
        const v = B.getPref(key); // 固定单参数
        return v == null ? '' : String(v);
      }
      if (typeof B?.raw?.getPref === 'function') {
        const v = B.raw.getPref(key);
        return v == null ? '' : String(v);
      }
    } catch { /* fallthrough */ }
    return '';
  }

  /** 写字符串并回读精确比对：返回 true 才算落盘成功 */
  function writeRawVerified(key, value) {
    const v = String(value);
    try {
      let r;
      if (typeof B?.setPref === 'function') r = B.setPref(key, v);
      else if (typeof B?.raw?.setPref === 'function') r = B.raw.setPref(key, v);
      else return false;
      if (r === false) return false;
    } catch {
      return false;
    }
    try { return getPref(key) === v; } catch { return false; }
  }

  /** 写迁移后的课表到 Java 文件缓存并回读验证 */
  function writeScheduleCacheVerified(json) {
    try {
      const canAtomic = !!(B?.has?.('saveScheduleAtomic')) || typeof B?.raw?.saveScheduleAtomic === 'function';
      if (canAtomic) {
        if (typeof B?.call === 'function') {
          const r = B.call('saveScheduleAtomic', json);
          if (!r || !r.ok || r.value !== true) return false;
        } else {
          const rawFn = B.raw?.saveScheduleAtomic || B.saveScheduleAtomic;
          if (typeof rawFn !== 'function' || rawFn.call(B.raw || B, json) !== true) return false;
        }
      } else if (typeof B?.call === 'function') {
        const r = B.call('saveCachedSchedule', json);
        if (!r || !r.ok || r.value === false) return false;
      } else {
        const fn = B.raw?.saveCachedSchedule || B.saveCachedSchedule;
        if (typeof fn !== 'function') return false;
        if (fn.call(B.raw || B, json) === false) return false;
      }
    } catch {
      return false;
    }
    return readCachedScheduleFile(B) === json;
  }

  return {
    convertLegacyScheduleCache,
    convertLegacyOps,

    /**
     * 执行迁移。同步完成，返回结果对象。
     * @param {{owner?:string, termId?:string, startDate?:string, totalWeeks?:number}} opts
     * @returns {{ok:boolean, migrated:string[], skipped:string[], warnings:string[], errors:string[], backupKey:string, alreadyDone?:boolean, error?:string}}
     */
    run({ owner = '', termId = '', startDate = '', totalWeeks = 0 } = {}) {
      const migrated = [];
      const skipped = [];
      const warnings = [];
      const errors = [];
      const backupKey = MIGRATION_BACKUP_KEY;

      const failNow = (message) => ({
        ok: false, migrated, skipped, warnings, errors, backupKey, error: message,
      });

      // 1. 版本标志幂等短路
      if (!needsMigration(B)) {
        return { ok: true, alreadyDone: true, migrated: [], skipped: [], warnings: [], errors: [], backupKey };
      }

      // 2. 读取相关原始数据，先写完整原始备份并回读校验（已有备份绝不覆盖）
      const values = {};
      for (const key of BACKUP_PREF_KEYS) {
        try {
          const raw = getPref(key);
          if (raw !== '') values[key] = raw;
        } catch (e) {
          warnings.push(`备份读取 ${key} 异常：${e && e.message || e}`);
        }
      }
      const rawScheduleBefore = readCachedScheduleFile(B);
      const rawHomeworkFile = readCachedHomeworkFile(B);
      if (rawScheduleBefore !== '') values[BACKUP_SCHEDULE_FILE] = rawScheduleBefore;
      if (rawHomeworkFile !== '') values[BACKUP_HOMEWORK_FILE] = rawHomeworkFile;

      const existingBackupRaw = getPref(backupKey);
      let backupExisted = false;
      if (existingBackupRaw !== '') {
        backupExisted = true;
        try {
          const parsed = JSON.parse(existingBackupRaw);
          if (!isPlainObj(parsed) || !isPlainObj(parsed.values)) {
            warnings.push('已有迁移备份键存在但结构异常，按「不覆盖原始备份」原则保留原值');
          }
        } catch {
          warnings.push('已有迁移备份键存在但非合法 JSON，按「不覆盖原始备份」原则保留原值');
        }
      }

      if (!backupExisted) {
        const backupJson = JSON.stringify({ at: CLK.nowMs(), values });
        if (!writeRawVerified(backupKey, backupJson)) {
          return {
            ok: false, migrated: [], skipped: [], warnings,
            errors: ['迁移前备份写入或回读校验失败'], backupKey,
            error: '迁移前备份写入失败，已中止',
          };
        }
        // 二次严格校验：备份必须是可完整解析且 values 是对象
        try {
          const verify = JSON.parse(getPref(backupKey));
          if (!isPlainObj(verify) || !isPlainObj(verify.values)) throw new Error('bad backup shape');
        } catch {
          return {
            ok: false, migrated: [], skipped: [], warnings,
            errors: ['迁移前备份回读 JSON 校验失败'], backupKey,
            error: '迁移前备份写入失败，已中止',
          };
        }
      }

      // 3. 迁移课表文件缓存
      if (rawScheduleBefore.trim() !== '') {
        const parsedSched = (() => { try { return JSON.parse(rawScheduleBefore); } catch { return null; } })();
        const defaultTermId = termId || (isPlainObj(parsedSched) ? (parsedSched.term || '') : '');
        const converted = convertLegacyScheduleCache(rawScheduleBefore, { owner, defaultTermId });
        if (!converted) {
          skipped.push('schedule_cache');
          warnings.push('旧课表缓存不是合法 JSON 对象，已保留原缓存文件并跳过');
        } else {
          const json = JSON.stringify(converted);
          if (!writeScheduleCacheVerified(json)) {
            errors.push('迁移后课表缓存写入或回读验证失败');
            return failNow('课表缓存迁移写入失败');
          }
          migrated.push('schedule_cache');
        }
      } else {
        skipped.push('schedule_cache');
      }

      // 4. 迁移改课指令 xxmu_kb_ops
      const rawOps = getPref('xxmu_kb_ops');
      if (rawOps !== '') {
        const conv = convertLegacyOps(rawOps, { owner, termId, totalWeeks });
        if (!conv.ok) {
          skipped.push('xxmu_kb_ops');
          warnings.push(`xxmu_kb_ops ${conv.error}，已保留原文不覆盖`);
        } else if (!conv.changed) {
          skipped.push('xxmu_kb_ops');
        } else if (writeRawVerified('xxmu_kb_ops', conv.text)) {
          migrated.push('xxmu_kb_ops');
        } else {
          errors.push('xxmu_kb_ops 写入或回读验证失败');
          return failNow('改课指令迁移写入失败');
        }
      }

      // 5. 作业/考试多源旧缓存导入 SnapshotStore 的 lastGood（不覆盖更新快照，不改原 pref）
      const canUseSnaps = !!(snaps && typeof snaps.getRecord === 'function' && typeof snaps.commitSuccess === 'function');
      for (const group of LEGACY_SOURCE_GROUPS) {
        let chosen = null; // { key, data, syncedAtSec }
        let sawCorrupt = false;
        for (const key of group.keys) {
          const raw = getPref(key);
          if (!raw) continue;
          let d = null;
          try { d = JSON.parse(raw); } catch { d = null; }
          if (!isPlainObj(d) || (!Array.isArray(d.works) && !Array.isArray(d.exams))) {
            sawCorrupt = true;
            continue;
          }
          // 降级/失效状态的空快照不当作有效作业导入
          if (d.state === 'stale' || d.state === 'degraded') continue;
          const syncedAtSec = Number(d.synced_at);
          const score = Number.isFinite(syncedAtSec) && syncedAtSec > 0 ? syncedAtSec : 0;
          if (!chosen || score > chosen.score) chosen = { key, data: d, score };
        }
        if (sawCorrupt) warnings.push(`旧来源缓存（${group.keys.join('/')}）存在无法解析的 JSON 或结构，已保留原键原文`);
        if (!chosen) {
          skipped.push(group.domain);
          continue;
        }
        if (!canUseSnaps) {
          skipped.push(group.domain);
          warnings.push('未注入可用的 SnapshotStore（snaps），跳过导入 lastGood');
          continue;
        }

        try {
          const prev = snaps.getRecord(group.domain);
          const prevGood = prev && prev.lastGood;
          const syncedAtSec = Number(chosen.data.synced_at);
          const hasValidSynced = Number.isFinite(syncedAtSec) && syncedAtSec > 0;
          const committedAt = hasValidSynced ? Math.round(syncedAtSec * 1000) : CLK.nowMs();
          const prevCommittedMs = prevGood ? (Number(prevGood.committedAt) || (Number(prevGood.data?.synced_at) * 1000) || 0) : 0;

          // 已有 lastGood 时：旧缓存时间更旧、或旧缓存本身没有 synced_at 时间戳，一律不覆盖
          if (prevGood && (!hasValidSynced || committedAt <= prevCommittedMs)) {
            skipped.push(group.domain);
            continue;
          }

          const w = snaps.commitSuccess(group.domain, chosen.data, {
            committedAt,
            owner: String(owner || ''),
            term: String(termId || ''),
            source: group.source,
            meta: { migratedFrom: 'legacy', sourceKey: chosen.key },
          });
          if (w && w.ok === false) throw new Error(w.error || 'commitSuccess 返回失败');
          const after = snaps.getRecord(group.domain);
          if (!after || !after.lastGood) throw new Error('快照回读 lastGood 为空');
          migrated.push(group.domain);
        } catch (e) {
          errors.push(`导入 ${group.domain} 快照失败：${e && e.message || e}`);
          return failNow(`来源快照迁移失败（${group.domain}）`);
        }
      }

      // 6. 个人创作与偏好键：v3 domain 直接读同键同格式，原样保留；非 JSON 只告警不覆盖
      for (const key of PRESERVE_JSON_PREF_KEYS) {
        const raw = getPref(key);
        if (!raw) continue;
        try { JSON.parse(raw); } catch { warnings.push(`${key} 不是合法 JSON，已原样保留等待用户处理`); }
      }

      // 7. 全部验证通过后写版本标志并回读确认
      if (!writeRawVerified(MIGRATION_FLAG_KEY, String(MIGRATION_VERSION))) {
        errors.push('迁移完成版本标志写入或回读失败');
        return failNow('迁移完成标志写入失败');
      }

      // 8. 通知 UI 刷新课表与作业
      try { bus?.emit?.(TOPICS.SCHEDULE_CHANGED, { migrated: true }); } catch { /* 监听器异常不影响迁移结果 */ }
      try { bus?.emit?.(TOPICS.HOMEWORK_CHANGED, { migrated: true }); } catch { /* 同上 */ }

      return { ok: true, migrated, skipped, warnings, errors, backupKey };
    },
  };
}

/**
 * 是否需要执行迁移：标志缺失、非正数数值或 `< MIGRATION_VERSION` 时为 true。
 * @param {{getPref:(k:string)=>string}} bridge
 */
export function needsMigration(bridge) {
  let raw = '';
  try {
    if (typeof bridge?.getPref === 'function') raw = bridge.getPref(MIGRATION_FLAG_KEY); // 单参数
    else if (typeof bridge?.raw?.getPref === 'function') raw = bridge.raw.getPref(MIGRATION_FLAG_KEY);
  } catch { return true; }
  if (raw == null || String(raw).trim() === '') return true;
  const v = Number(raw);
  return !Number.isFinite(v) || v < MIGRATION_VERSION;
}
