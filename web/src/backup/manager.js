/**
 * 河医大助手 v3 · 事务型「备份与恢复」模块（纯 ESM、零 DOM、零网络）。
 *
 * ============================================================================
 * IO 适配器契约（推荐：字符串级 SharedPreferences 原值 IO）
 * ============================================================================
 * 构造管理器：`createBackupManager({ bus, clock })`（bus/clock 均可选）。
 * 每次方法调用注入 `io` 对象，**所有方法均为同步调用**：
 *   - 优先使用 `io.readRaw(key)` / `io.writeRaw(key, rawString)`（若提供）；
 *   - 否则使用 `io.read(key)` / `io.write(key, rawString)`。
 *   - `read` / `readRaw` 返回该键的**字符串原值**（SharedPreferences 里的原始字符串），
 *     键不存在或为空时返回 `null` 或 `''`。不要把对象直接作为返回值，也不要在这里 JSON.parse。
 *   - `write` / `writeRaw` 接收**序列化后的字符串原值**：
 *       · 结构化字段（待办、专注、成绩、kb_ops 等）写入 `JSON.stringify(value)`；
 *       · 普通文本偏好（开学日、主题等）写入原字符串本身（如 `'2026-08-31'`，不加引号）。
 *     返回 `void` / `true` / `{ok:true}` 均可；返回 `false` 或 `{ok:false}` 视为写入失败，
 *     并且模块每次写入后都会**回读原值校验**，回读不一致同样判定失败并触发回滚。
 *   - 可选 `io.remove(key)`：物理删除键（undo 删除本次新增键、回滚恢复「原本不存在」状态时使用；
 *     若未提供 `remove`，则写入空字符串 `''` 代替）。
 *   - 也兼容 `platform/storage.js` 的 `{ status, raw }` 返回形态（自动取 `raw`），
 *     但推荐在 UI 层用几行桥接直接传 `readRaw`/`writeRaw`/`remove`，避免二次包装差异。
 *
 * ============================================================================
 * 备份范围设计（白名单，绝不扫前缀）
 * ============================================================================
 * 备份：用户自己创作/修改的数据与设置（我的待办、改课指令 kb_ops、开学日与周数、
 *       专注历史与设置、成绩、提醒开关与全部提前量（含旧版漏掉的 remind_todo / remind_todo_lead）、
 *       外观偏好、饮水机设备清单（不含 token）、个人 WIKI/攻略等）。
 * 不备份课表远端缓存 / schedule_cache / homework_cache / 网页快照：这些是由教务账号拉取的
 *       远端缓存或原始 HTML，混入备份容易把旧账号的课表带到新账号造成混淆；课表上的个人修改
 *       已经通过 `xxmu_kb_ops`（叠加指令）完整表达，恢复指令即可重放出个人课表。
 * 脱敏：学号 `xxmu_user` 需 `includeIdentity:true`；饮水手机号 `xxmu_water_phone`、
 *       快充手机号 `xxmu_kd_phone`、宿舍/教室房间 `xxmu_elec_room` 需 `includeContact:true`。
 * 永不导出/导入：票据 ticket/ticket_exp、license*、water_token、admin_key、fp、Cookie、
 *       自动重放 URL（xq_auto）、网页快照（zhs_find / xq_last_raw）、在途运行态（water_live）、
 *       原生闹钟队列（remind_list）等（带不带 `xxmu_` 前缀一律硬拦截）。
 *
 * 合并幂等规则：
 *   - 待办：按稳定 `id` 合并；`keep_local` 同 id 保留本机、新 id 追加；`overwrite` 同 id 用备份覆盖。
 *     缺 id 的条目按内容生成确定性 id，重复导入同一文件绝不产生重复条目。
 *   - 专注：log 按 `YYYY-MM-DD` 日期键合并，**不累加分钟数**——`keep_local` 本机同日优先，
 *     `overwrite` 备份同日覆盖；settings 同理合并。因此重复恢复分钟数绝不变大。
 *   - 成绩：按 `学期|课程名` 稳定键合并；`keep_local` 本机同课程优先，`overwrite` 备份覆盖。
 *   - 设置类（开学日、周数、提醒开关与提前量、主题等）：按备份覆盖。
 *   - 改课指令 `kb_ops`：默认整体替换为备份指令（保持指令顺序语义，重复恢复幂等）。
 */

import { TOPICS } from '../core/bus.js';
import { stableHash, parseLocalDate } from '../core/util.js';

export const BACKUP_FORMAT = 2;
export const APP_ID = 'xxmu-helper';
export const SNAPSHOT_KEY = '__xxmu_pre_restore_snapshot';

const encoder = new TextEncoder();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const RUNTIME_SETTING_RE = /^(endTime|startTime|startedAt|running|paused|remaining|remainingSec|deadline|sessionStart|phaseEndAt|tickId|timerState)$/i;

/* ------------------------------------------------------------------ 工具 */

function isPlainObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  if (typeof a === 'object') {
    const ka = Object.keys(a).filter((k) => k !== '__proto__' && k !== 'constructor');
    const kb = Object.keys(b).filter((k) => k !== '__proto__' && k !== 'constructor');
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
      if (!hasOwn(b, k) || !deepEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const keys = Object.keys(v).filter((k) => k !== '__proto__' && k !== 'constructor' && v[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
}

function cloneJson(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

function isValidDateStr(s) {
  return typeof s === 'string' && DATE_RE.test(s) && parseLocalDate(s) !== null;
}

function nowIso(clock) {
  try {
    let v;
    if (typeof clock === 'function') v = clock();
    else if (clock && typeof clock.now === 'function') v = clock.now();
    if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString();
    if (typeof v === 'number' && Number.isFinite(v)) return new Date(v).toISOString();
    if (typeof v === 'string' && v) return v;
  } catch { /* 回退系统时间 */ }
  return new Date().toISOString();
}

/* ---------------------------------------------------------- 硬黑名单 */

const FORBIDDEN_EXACT = new Set([
  'ticket', 'ticket_exp', 'license', 'license_id', 'water_token', 'admin_key', 'fp',
  'cookie', 'cookies', 'xq_auto', 'zhs_find', 'xq_last_raw', 'water_live', 'remind_list',
  'water_uid', 'ykt_auth', 'zhs_auth', 'acct_cx', 'acct_kb', 'cx_homework', 'cx_at',
  'verified', 'role', 'kd_sms', 'kd_pin_tb', 'xq_capture', 'xq_capture_src',
]);

function shortKey(key) {
  let s = String(key || '').toLowerCase().trim();
  while (s.startsWith('xxmu_')) s = s.slice(5);
  return s;
}

/** 硬黑名单判定：即使白名单误写同名键，导出/导入都会被这里拦下。 */
function isForbiddenKey(key) {
  const raw = String(key || '');
  if (!raw || raw.startsWith('__')) return true; // 内部键（含恢复快照）禁止从备份注入
  const s = shortKey(raw);
  if (s.startsWith('license')) return true;
  if (s.includes('cookie') || s.includes('token') || s.includes('password') || s.includes('passwd') || s.includes('secret')) return true;
  if (s === 'auth' || s.endsWith('_auth')) return true;
  return FORBIDDEN_EXACT.has(s);
}

/** 报告中只允许出现常规标识符形态的键名，绝不回显恶意文件塞在键名里的值。 */
function safeKeyLabel(key) {
  const s = String(key || '');
  return /^[A-Za-z0-9_]{1,64}$/.test(s) ? s : '[非常规键名已隐藏]';
}

function isNestedIdentityKey(k) {
  return ['user', 'studentid', 'student_id', 'stuid', 'stu_id', 'acct', 'account'].includes(String(k).toLowerCase());
}

function isNestedContactKey(k) {
  return ['phone', 'mobile', 'tel', 'telephone', 'water_phone', 'kd_phone', 'room', 'elec_room'].includes(String(k).toLowerCase());
}

/** 递归剥离对象/数组里嵌套的敏感子键（例如饮水机设备对象里夹带的 token/手机号）。 */
function stripNestedSensitive(value, opts, stats) {
  if (Array.isArray(value)) return value.map((x) => stripNestedSensitive(x, opts, stats));
  if (!isPlainObj(value)) return value;
  const out = {};
  for (const k of Object.keys(value)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const lk = k.toLowerCase();
    if (isForbiddenKey(k) || lk === 'fp') {
      stats.touched = true;
      continue;
    }
    if (!opts.includeContact && isNestedContactKey(lk)) { stats.touched = true; continue; }
    if (!opts.includeIdentity && isNestedIdentityKey(lk)) { stats.touched = true; continue; }
    out[k] = stripNestedSensitive(value[k], opts, stats);
  }
  return out;
}

/* ---------------------------------------------------------- Schema 校验 */

function okVal(value, dropped = 0) { return { ok: true, value, dropped }; }
function badVal(error) { return { ok: false, error: String(error || '字段格式不合法'), dropped: 0 }; }

function deterministicTodoId(item) {
  const basis = {
    text: item.text || '', title: item.title || '', content: item.content || '',
    due: item.due || '', at: item.at || 0,
  };
  return 'todo_' + stableHash(stableStringify(basis));
}

function validateTodos(v) {
  if (!Array.isArray(v)) return badVal('我的待办必须是数组');
  const out = [];
  const seen = new Set();
  let dropped = 0;
  for (const item of v) {
    if (!isPlainObj(item)) { dropped++; continue; }
    const hasText = ['text', 'title', 'content'].some((f) => typeof item[f] === 'string' && item[f].trim().length > 0 && item[f].length <= 10000);
    if (!hasText || typeof item.done !== 'boolean') { dropped++; continue; }
    const copy = stripNestedSensitive(cloneJson(item), { includeContact: true, includeIdentity: true }, { touched: false });
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : deterministicTodoId(item);
    if (seen.has(id)) continue; // 同一备份内部同 id 先去重
    seen.add(id);
    copy.id = id;
    out.push(copy);
  }
  if (v.length > 0 && out.length === 0) return badVal('待办数组内没有有效条目');
  return okVal(out, dropped);
}

function sanitizeFocusSettings(s) {
  const out = {};
  if (!isPlainObj(s)) return out;
  for (const [k, v] of Object.entries(s)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype' || RUNTIME_SETTING_RE.test(k)) continue;
    if (typeof v === 'string' && v.length <= 200) out[k] = v;
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean') out[k] = v;
  }
  return out;
}

function validateFocus(v) {
  if (!isPlainObj(v)) return badVal('专注数据必须是对象');
  if (v.settings !== undefined && !isPlainObj(v.settings)) return badVal('专注 settings 必须是对象');
  if (v.log !== undefined && !isPlainObj(v.log)) return badVal('专注 log 必须是对象');
  const settings = sanitizeFocusSettings(v.settings || {});
  const rawLog = isPlainObj(v.log) ? v.log : {};
  const log = {};
  let dropped = 0;
  for (const [d, m] of Object.entries(rawLog)) {
    if (isValidDateStr(d) && typeof m === 'number' && Number.isFinite(m) && m >= 0 && m <= 1440) {
      log[d] = m;
    } else {
      dropped++;
    }
  }
  if (Object.keys(rawLog).length > 0 && Object.keys(log).length === 0 && Object.keys(settings).length === 0) {
    return badVal('专注 log 没有合法的日期与分钟数（0~1440）');
  }
  return okVal({ settings, log }, dropped);
}

function validGradeItem(g) {
  if (!isPlainObj(g)) return false;
  const name = typeof g.name === 'string' && g.name.trim() ? g.name.trim() : (typeof g.course === 'string' ? g.course.trim() : '');
  if (!name || name.length > 200) return false;
  if (g.credit !== undefined && g.credit !== null && g.credit !== '') {
    const cr = Number(g.credit);
    if (!Number.isFinite(cr) || cr < 0 || cr > 100) return false;
  }
  if (g.score !== undefined && g.score !== null && (typeof g.score === 'object' || typeof g.score === 'function')) return false;
  return true;
}

function validateGrades(v) {
  const isArr = Array.isArray(v);
  if (!isArr && !(isPlainObj(v) && Array.isArray(v.list))) {
    return badVal('成绩必须是数组或 {list:[...]} 结构');
  }
  const arr = isArr ? v : v.list;
  const out = [];
  let dropped = 0;
  for (const g of arr) {
    if (validGradeItem(g)) out.push(cloneJson(g));
    else dropped++;
  }
  if (arr.length > 0 && out.length === 0) return badVal('成绩列表内没有有效课程条目');
  return okVal(isArr ? out : { ...v, list: out }, dropped);
}

function validOp(op) {
  return isPlainObj(op) && typeof op.type === 'string' && op.type.trim().length > 0 && op.type.length <= 32;
}

function validateKbOps(v) {
  const isArr = Array.isArray(v);
  if (!isArr && !(isPlainObj(v) && Array.isArray(v.ops))) {
    return badVal('改课指令必须是数组或 {v:2, ops:[...]}');
  }
  const arr = isArr ? v : v.ops;
  const out = [];
  let dropped = 0;
  for (const op of arr) {
    if (validOp(op)) out.push(cloneJson(op));
    else dropped++;
  }
  if (arr.length > 0 && out.length === 0) return badVal('改课指令内没有有效指令');
  return okVal(isArr ? out : { ...v, ops: out }, dropped);
}

function validateObjArray(v) {
  if (!Array.isArray(v)) return badVal('字段必须是对象数组');
  const out = [];
  let dropped = 0;
  for (const item of v) {
    if (isPlainObj(item)) out.push(cloneJson(item));
    else dropped++;
  }
  if (v.length > 0 && out.length === 0) return badVal('数组内没有有效对象条目');
  return okVal(out, dropped);
}

function validateElecRoom(v) {
  if (!isPlainObj(v)) return badVal('房间信息必须是对象');
  const out = {};
  let n = 0;
  for (const [k, val] of Object.entries(v)) {
    if (!/^[a-zA-Z0-9_]{1,20}$/.test(k)) continue;
    if (typeof val === 'string' && val.length <= 100) { out[k] = val; n++; }
    else if (typeof val === 'number' && Number.isFinite(val)) { out[k] = val; n++; }
  }
  if (n === 0 && Object.keys(v).length > 0) return badVal('房间信息字段无效');
  return okVal(out);
}

function makeStringValidator(maxLen, { allowEmpty = false, check } = {}) {
  return (v) => {
    if (typeof v !== 'string') return badVal('必须是字符串');
    if ((!allowEmpty && v.trim().length === 0) || v.length > maxLen || v.includes('\u0000')) {
      return badVal('字符串为空或超长');
    }
    if (check && !check(v)) return badVal('字符串内容不合法');
    return okVal(v);
  };
}

function makeIntValidator(min, max) {
  return (v) => {
    if (typeof v === 'string' && v.trim() === '') return badVal('整数不能为空');
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isInteger(n) || n < min || n > max) return badVal(`必须是 ${min}~${max} 的整数`);
    return okVal(n);
  };
}

function makeNumValidator(min, max) {
  return (v) => {
    if (typeof v === 'string' && v.trim() === '') return badVal('数字不能为空');
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n) || n < min || n > max) return badVal('数字超出合法范围');
    return okVal(n);
  };
}

function validateToggle(v) {
  if (v === true || v === 1 || v === '1' || v === 'true') return okVal('1');
  if (v === false || v === 0 || v === '0' || v === 'false') return okVal('0');
  return badVal('开关值必须是布尔或 1/0');
}

/* ---------------------------------------------------------- 白名单注册表 */

/**
 * kind: 'json'（原值 JSON.parse）| 'string'（原字符串）| 'int'/'number'（数字字符串）
 *       | 'toggle'（'1'/'0' 开关字符串）。
 * category: 'normal' | 'identity'（需 includeIdentity）| 'contact'（需 includeContact）。
 */
function defineRegistry() {
  const list = [];
  const add = (short, label, kind, validate, merge, topics, category = 'normal') => {
    const key = 'xxmu_' + short;
    list.push({ key, short, label, kind, validate, merge, topics, category });
  };

  // 待办与提醒（旧版漏掉 remind_todo / remind_todo_lead，这里补齐）
  add('mytodo', '我的待办', 'json', validateTodos, 'todo', [TOPICS.TODO_CHANGED, TOPICS.REMINDERS_CHANGED]);
  add('remind_on', '作业提醒开关', 'toggle', validateToggle, 'replace', [TOPICS.REMINDERS_CHANGED]);
  add('remind_mins', '作业提醒提前分钟', 'int', makeIntValidator(0, 120), 'replace', [TOPICS.REMINDERS_CHANGED]);
  add('remind_mode', '提醒方式', 'string', makeStringValidator(30), 'replace', [TOPICS.REMINDERS_CHANGED]);
  add('remind_hw', '作业提醒独立开关', 'toggle', validateToggle, 'replace', [TOPICS.REMINDERS_CHANGED]);
  add('remind_hw_lead', '作业提前量(小时)', 'int', makeIntValidator(0, 720), 'replace', [TOPICS.REMINDERS_CHANGED]);
  add('remind_exam_lead', '考试提前量(小时)', 'int', makeIntValidator(0, 720), 'replace', [TOPICS.REMINDERS_CHANGED]);
  add('remind_todo', '待办提醒开关', 'toggle', validateToggle, 'replace', [TOPICS.REMINDERS_CHANGED, TOPICS.TODO_CHANGED]);
  add('remind_todo_lead', '待办提醒提前天数', 'int', makeIntValidator(0, 30), 'replace', [TOPICS.REMINDERS_CHANGED]);

  // 专注与改课指令
  add('focus', '专注设置与记录', 'json', validateFocus, 'focus', [TOPICS.FOCUS_CHANGED]);
  add('kb_ops', '课表修改指令', 'json', validateKbOps, 'replace', [TOPICS.SCHEDULE_CHANGED]);

  // 学期与课表本地参数
  add('start', '开学日', 'string', makeStringValidator(10, { check: isValidDateStr }), 'replace', [TOPICS.SCHEDULE_CHANGED]);
  add('weeks', '学期总周数', 'int', makeIntValidator(1, 60), 'replace', [TOPICS.SCHEDULE_CHANGED]);
  add('term', '当前学期标识', 'string', makeStringValidator(60), 'replace', [TOPICS.SCHEDULE_CHANGED]);
  add('user', '教务学号', 'string', makeStringValidator(40), 'replace', [TOPICS.SCHEDULE_CHANGED], 'identity');

  // 成绩
  add('grades', '成绩', 'json', validateGrades, 'grades', [TOPICS.GRADES_CHANGED]);
  add('grades_revealed', '成绩揭晓记录', 'json', (v) => {
    if (!Array.isArray(v)) return badVal('成绩揭晓记录必须是数组');
    return okVal(v.filter((x) => typeof x === 'string' && x.length <= 200));
  }, 'replace', [TOPICS.GRADES_CHANGED]);
  add('gpa_target', '目标绩点', 'number', makeNumValidator(0, 4), 'replace', [TOPICS.GRADES_CHANGED]);
  add('gpa_remain', '剩余学分', 'number', makeNumValidator(0, 1000), 'replace', [TOPICS.GRADES_CHANGED]);

  // 外观与通用偏好
  add('skin', '皮肤', 'string', makeStringValidator(60), 'replace', [TOPICS.SKIN_CHANGED]);
  add('theme', '明暗主题', 'string', makeStringValidator(40), 'replace', [TOPICS.THEME_CHANGED]);
  add('sort', '作业排序偏好', 'string', makeStringValidator(60), 'replace', [TOPICS.HOMEWORK_CHANGED]);
  add('filter', '作业筛选偏好', 'string', makeStringValidator(120), 'replace', [TOPICS.HOMEWORK_CHANGED]);
  add('done_view', '已完成作业显示偏好', 'string', makeStringValidator(40), 'replace', [TOPICS.HOMEWORK_CHANGED]);
  add('launch_tab', '启动页偏好', 'string', makeStringValidator(40), 'replace', []);
  add('tut_done', '教程完成标记', 'toggle', validateToggle, 'replace', []);
  add('onboard_done', '引导完成标记', 'toggle', validateToggle, 'replace', []);
  add('eg_v2', '交互引导标记', 'string', makeStringValidator(20), 'replace', []);
  add('eg_mute', '提示静音偏好', 'toggle', validateToggle, 'replace', []);

  // 饮水机（设备清单与保护时长；token/live/uid 绝不进表，手机号单独脱敏）
  add('water_devs', '饮水机设备清单', 'json', validateObjArray, 'replace', []);
  add('water_guard', '最长放水保护', 'number', makeNumValidator(0, 100000), 'replace', []);
  add('water_phone', '饮水手机号', 'string', makeStringValidator(40), 'replace', [], 'contact');

  // 校园个人内容与偏好
  add('wiki_mine', '我发布的 WIKI', 'json', validateObjArray, 'replace', []);
  add('guide_mine', '我写的攻略', 'json', validateObjArray, 'replace', []);
  add('kfree_campus', '空教室校区偏好', 'string', makeStringValidator(80), 'replace', []);
  add('kfree_build', '空教室教学楼偏好', 'string', makeStringValidator(80), 'replace', []);
  add('kd_phone', '快充手机号', 'string', makeStringValidator(40), 'replace', [], 'contact');
  add('kd_plat', '快充平台偏好', 'string', makeStringValidator(40), 'replace', []);
  add('ykt_region', '雨课堂地区偏好', 'string', makeStringValidator(40), 'replace', []);
  add('zhs_mode', '知到模式偏好', 'string', makeStringValidator(40), 'replace', []);
  add('elec_room', '记住的宿舍房间', 'json', validateElecRoom, 'replace', [], 'contact');
  add('src_filter', '推送来源筛选', 'string', makeStringValidator(500), 'replace', []);

  // 防御性断言：任何注册键都绝不允许命中硬黑名单
  for (const e of list) {
    if (isForbiddenKey(e.key)) throw new Error('白名单与硬黑名单冲突: ' + e.key);
  }
  return list;
}

const REGISTRY = defineRegistry();
const BY_CANONICAL = new Map(REGISTRY.map((e) => [e.key, e]));
const BY_SHORT = new Map(REGISTRY.map((e) => [e.short, e]));

/* ---------------------------------------------------------- IO 辅助 */

function getReadFn(io) {
  if (io && typeof io.readRaw === 'function') return (k) => io.readRaw(k);
  if (io && typeof io.read === 'function') return (k) => io.read(k);
  return null;
}

function getWriteFn(io) {
  if (io && typeof io.writeRaw === 'function') return (k, v) => io.writeRaw(k, v);
  if (io && typeof io.write === 'function') return (k, v) => io.write(k, v);
  return null;
}

function hasRemove(io) {
  return !!(io && (typeof io.remove === 'function' || typeof io.removeRaw === 'function'));
}

function callRemove(io, key) {
  if (io && typeof io.remove === 'function') return io.remove(key);
  return io.removeRaw(key);
}

/** 统一读成 {missing, raw, objectReturned}，绝不吞 read 异常（由调用方 catch 记账）。 */
function readRawState(readFn, key) {
  const r = readFn(key);
  if (isPlainObj(r) && 'status' in r && 'raw' in r) {
    // 兼容 createStorage().read 的返回包装
    const raw = r.status === 'missing' ? null : r.raw;
    return { missing: raw === null || raw === undefined || raw === '', raw: raw == null ? '' : String(raw) };
  }
  if (r === null || r === undefined || r === '') return { missing: true, raw: '' };
  if (typeof r === 'string') return { missing: false, raw: r };
  // 兼容误传「对象级 read」的适配器：此处只负责读，按 JSON 编码规范化比较
  return { missing: false, raw: JSON.stringify(r) };
}

/** 把备份里的结构化值编码为 SharedPreferences 字符串原值。 */
function encodeStorageValue(v) {
  return typeof v === 'string' ? v : JSON.stringify(v);
}

function writeResultFailed(ret) {
  return ret === false || (isPlainObj(ret) && ret.ok === false);
}

/* ---------------------------------------------------------- 解析与合并 */

function decodeBackupField(entry, rawVal, format) {
  // 格式 1 的 JSON 字段是「字符串里再套 JSON」；格式 2 是结构化值。
  // 为兼容手写/混合格式，对 json 类型字段遇到字符串时也安全尝试 JSON.parse（失败则拒绝该字段）。
  let v = rawVal;
  if (entry.kind === 'json') {
    if (typeof v === 'string') {
      try { v = JSON.parse(v); } catch { return badVal('该字段 JSON 解析失败'); }
    }
  } else if (entry.kind === 'int' || entry.kind === 'number') {
    // 数值与数字字符串统一交给 validate 校验
  } else if (entry.kind === 'toggle') {
    // 原样校验
  } else if (entry.kind === 'string') {
    if (typeof v !== 'string' && format === 1) v = String(v == null ? '' : v);
  }
  return entry.validate(v);
}

function decodeLocalForMerge(entry, state) {
  if (state.missing) return { missing: true, corrupt: false, value: undefined };
  try {
    if (entry.kind === 'json') {
      const parsed = JSON.parse(state.raw);
      return { missing: false, corrupt: false, value: parsed };
    }
    if (entry.kind === 'int' || entry.kind === 'number') {
      const n = Number(state.raw);
      return { missing: false, corrupt: !Number.isFinite(n), value: Number.isFinite(n) ? n : undefined };
    }
    return { missing: false, corrupt: false, value: state.raw };
  } catch {
    return { missing: false, corrupt: true, value: undefined };
  }
}

function todoMatchId(item) {
  if (isPlainObj(item) && typeof item.id === 'string' && item.id) return item.id;
  return deterministicTodoId(isPlainObj(item) ? item : {});
}

function mergeTodoLists(localArr, incomingArr, policy) {
  const local = localArr.map((x) => cloneJson(x));
  const indexById = new Map();
  local.forEach((item, idx) => {
    const id = todoMatchId(item);
    if (!indexById.has(id)) indexById.set(id, idx);
  });
  for (const item of incomingArr) {
    const id = todoMatchId(item);
    if (indexById.has(id)) {
      if (policy === 'overwrite') local[indexById.get(id)] = cloneJson(item);
    } else {
      indexById.set(id, local.length);
      local.push(cloneJson(item));
    }
  }
  return local;
}

function mergeFocus(localVal, incoming, policy) {
  const localObj = isPlainObj(localVal) ? localVal : {};
  const localSettings = isPlainObj(localObj.settings) ? localObj.settings : {};
  const localLog = isPlainObj(localObj.log) ? localObj.log : {};
  const settings = policy === 'overwrite'
    ? { ...localSettings, ...incoming.settings }
    : { ...incoming.settings, ...localSettings };
  // 按日期键取并集：本机优先或备份覆盖，绝不累加分钟数 -> 幂等
  const log = policy === 'overwrite'
    ? { ...localLog, ...incoming.log }
    : { ...incoming.log, ...localLog };
  return { settings: sanitizeFocusSettings(settings), log: { ...log } };
}

function gradeMatchKey(g, idx) {
  if (!isPlainObj(g)) return '__idx_' + idx;
  const term = String(g.term || g.semester || '').trim();
  const name = String(g.name || g.course || '').trim();
  if (!name) return '__idx_' + idx;
  return term + '|' + name;
}

function gradesListOf(v) {
  if (Array.isArray(v)) return v;
  if (isPlainObj(v) && Array.isArray(v.list)) return v.list;
  return [];
}

function mergeGrades(localVal, incomingVal, policy) {
  const localArr = gradesListOf(localVal).map((x) => cloneJson(x));
  const incomingArr = gradesListOf(incomingVal);
  const indexByKey = new Map();
  localArr.forEach((g, idx) => {
    const k = gradeMatchKey(g, idx);
    if (!indexByKey.has(k)) indexByKey.set(k, idx);
  });
  for (let i = 0; i < incomingArr.length; i++) {
    const item = incomingArr[i];
    const k = gradeMatchKey(item, 'in_' + i);
    if (indexByKey.has(k)) {
      if (policy === 'overwrite') localArr[indexByKey.get(k)] = cloneJson(item);
    } else {
      indexByKey.set(k, localArr.length);
      localArr.push(cloneJson(item));
    }
  }
  // 容器形态跟随本机已有形态，其次跟随备份形态
  if (isPlainObj(localVal) && Array.isArray(localVal.list)) return { ...localVal, list: localArr };
  if (isPlainObj(incomingVal) && Array.isArray(incomingVal.list)) return { ...incomingVal, list: localArr };
  return localArr;
}

function buildPlannedValue(entry, localDecoded, incoming, policy) {
  if (entry.merge === 'todo') {
    const localArr = Array.isArray(localDecoded.value) ? localDecoded.value : [];
    return mergeTodoLists(localArr, incoming, policy);
  }
  if (entry.merge === 'focus') return mergeFocus(localDecoded.value, incoming, policy);
  if (entry.merge === 'grades') return mergeGrades(localDecoded.value, incoming, policy);
  // replace：设置类按备份覆盖；kb_ops 默认替换
  return cloneJson(incoming);
}

function itemDiff(entry, localDecoded, incoming, planned, policy) {
  if (entry.merge === 'todo') {
    const localArr = Array.isArray(localDecoded.value) ? localDecoded.value : [];
    const byId = new Map(localArr.map((x) => [todoMatchId(x), x]));
    let added = 0, updated = 0, unchanged = 0;
    for (const item of incoming) {
      const id = todoMatchId(item);
      if (!byId.has(id)) added++;
      else if (policy === 'overwrite' && !deepEqual(byId.get(id), item)) updated++;
      else unchanged++;
    }
    return { added, updated, unchanged };
  }
  if (entry.merge === 'focus') {
    const localLog = isPlainObj(localDecoded.value) && isPlainObj(localDecoded.value.log) ? localDecoded.value.log : {};
    let added = 0, updated = 0, unchanged = 0;
    for (const [d, m] of Object.entries(incoming.log)) {
      if (!hasOwn(localLog, d)) added++;
      else if (policy === 'overwrite' && localLog[d] !== m) updated++;
      else unchanged++;
    }
    return { added, updated, unchanged };
  }
  if (entry.merge === 'grades') {
    const localList = gradesListOf(localDecoded.value);
    const byKey = new Map(localList.map((g, i) => [gradeMatchKey(g, i), g]));
    let added = 0, updated = 0, unchanged = 0;
    for (let i = 0; i < incoming.length; i++) {
      const k = gradeMatchKey(incoming[i], 'in_' + i);
      if (!byKey.has(k)) added++;
      else if (policy === 'overwrite' && !deepEqual(byKey.get(k), incoming[i])) updated++;
      else unchanged++;
    }
    return { added, updated, unchanged };
  }
  if (localDecoded.missing) return { added: 1, updated: 0, unchanged: 0 };
  if (deepEqual(localDecoded.value, planned)) return { added: 0, updated: 0, unchanged: 1 };
  return { added: 0, updated: 1, unchanged: 0 };
}

/* ---------------------------------------------------------- 事件通知 */

function emitForKeys(bus, keys, source) {
  if (!bus || typeof bus.emit !== 'function' || !keys || !keys.length) return;
  const byTopic = new Map();
  for (const k of keys) {
    const e = BY_CANONICAL.get(k);
    if (!e) continue;
    for (const t of e.topics) {
      if (!byTopic.has(t)) byTopic.set(t, []);
      byTopic.get(t).push(k);
    }
  }
  for (const [topic, topicKeys] of byTopic) {
    try { bus.emit(topic, { source, keys: topicKeys }); } catch { /* 监听器异常不影响存储结果 */ }
  }
}

function safeIsWhitelistedForbidden(key) {
  return isForbiddenKey(key) || !BY_CANONICAL.has(key);
}

function canonicalKeyFor(inputKey) {
  const k = String(inputKey);
  if (BY_CANONICAL.has(k)) return k;
  if (!k.startsWith('xxmu_') && BY_CANONICAL.has('xxmu_' + k)) return 'xxmu_' + k;
  return null;
}

function countSummaryOfData(data) {
  const c = { keys: Object.keys(data).length, todos: 0, focusDays: 0, grades: 0, water: 0, kbOps: 0, wiki: 0 };
  if (Array.isArray(data.xxmu_mytodo)) c.todos = data.xxmu_mytodo.length;
  if (isPlainObj(data.xxmu_focus) && isPlainObj(data.xxmu_focus.log)) c.focusDays = Object.keys(data.xxmu_focus.log).length;
  if (data.xxmu_grades) c.grades = gradesListOf(data.xxmu_grades).length;
  if (Array.isArray(data.xxmu_water_devs)) c.water = data.xxmu_water_devs.length;
  if (Array.isArray(data.xxmu_kb_ops)) c.kbOps = data.xxmu_kb_ops.length;
  else if (isPlainObj(data.xxmu_kb_ops) && Array.isArray(data.xxmu_kb_ops.ops)) c.kbOps = data.xxmu_kb_ops.ops.length;
  if (Array.isArray(data.xxmu_wiki_mine)) c.wiki = data.xxmu_wiki_mine.length;
  return c;
}

/* ---------------------------------------------------------- 管理器工厂 */

export function createBackupManager({ bus = null, clock = null } = {}) {
  /**
   * 导出白名单数据为 format:2 备份文本。
   * @param {object} io 字符串级 IO 适配器（见文件头契约）
   * @param {object} opts includeIdentity/includeContact/ver/maxBytes
   */
  function buildExport(io, { includeIdentity = false, includeContact = false, ver = '2.24.0', maxBytes = 8 * 1024 * 1024 } = {}) {
    const readFn = getReadFn(io);
    const redactedFields = [];
    const redactedDetails = [];
    const skipped = [];
    const notes = [];
    const data = {};
    let nestedRedacted = false;
    const stripStats = { touched: false };

    if (!readFn) {
      return {
        ok: false, reason: 'io_unavailable', text: '', byteLength: 0,
        counts: countSummaryOfData({}), redacted: false, redactedFields, skipped: [{ key: '*', why: '存储接口缺少 read/readRaw，未导出任何数据' }],
      };
    }

    for (const entry of REGISTRY) {
      // 硬黑名单双保险：永不读取、永不导出
      if (safeIsWhitelistedForbidden(entry.key)) continue;
      if (entry.category === 'identity' && !includeIdentity) {
        redactedFields.push(entry.key);
        redactedDetails.push({ key: entry.key, label: entry.label, why: '含学号等身份信息，未开启 includeIdentity，默认省略' });
        continue;
      }
      if (entry.category === 'contact' && !includeContact) {
        redactedFields.push(entry.key);
        redactedDetails.push({ key: entry.key, label: entry.label, why: '含手机号/房间等联系或位置信息，未开启 includeContact，默认省略' });
        continue;
      }

      let state;
      try {
        state = readRawState(readFn, entry.key);
      } catch {
        skipped.push({ key: entry.key, why: '本机该项读取/解析失败，未纳入本次备份' });
        continue;
      }
      if (state.missing) continue;

      try {
        let value;
        if (entry.kind === 'json') value = JSON.parse(state.raw);
        else if (entry.kind === 'int' || entry.kind === 'number') value = Number(state.raw);
        else value = state.raw;

        const v = entry.validate(value);
        if (!v.ok) {
          skipped.push({ key: entry.key, why: '本机该项读取/解析失败，未纳入本次备份' });
          continue;
        }
        stripStats.touched = false;
        value = stripNestedSensitive(v.value, { includeIdentity, includeContact }, stripStats);
        if (stripStats.touched) nestedRedacted = true;
        data[entry.key] = value;
      } catch {
        skipped.push({ key: entry.key, why: '本机该项读取/解析失败，未纳入本次备份' });
      }
    }

    const redacted = redactedFields.length > 0 || nestedRedacted;
    if (redactedFields.length) {
      notes.push('默认已省略敏感项（学号/手机号/房间等），如需一并导出请显式开启对应选项。');
    }
    notes.push('不含登录态、票据、激活码、自动重放链接、网页快照与远端课表缓存；换机后教务/平台需重新登录。');

    const counts = countSummaryOfData(data);
    const envelope = {
      app: APP_ID,
      format: BACKUP_FORMAT,
      ver: String(ver || ''),
      at: nowIso(clock),
      counts,
      redacted,
      redactedFields: [...redactedFields],
      skipped: skipped.map((s) => ({ key: s.key, why: s.why })),
      data,
    };
    const text = JSON.stringify(envelope, null, 2);
    const byteLength = encoder.encode(text).length;

    if (Number.isFinite(maxBytes) && byteLength > maxBytes) {
      let largestKey = '';
      let largestBytes = 0;
      for (const [k, v] of Object.entries(data)) {
        const sz = encoder.encode(JSON.stringify(v)).length;
        if (sz > largestBytes) { largestBytes = sz; largestKey = k; }
      }
      const label = largestKey && BY_CANONICAL.has(largestKey) ? BY_CANONICAL.get(largestKey).label : '';
      return {
        ok: false,
        reason: 'too_large',
        byteLength,
        maxBytes,
        largestField: largestKey || null,
        largestFieldBytes: largestBytes,
        suggestion: largestKey
          ? `字段 ${largestKey}（${label}）占用最大（约 ${Math.ceil(largestBytes / 1024)} KB），建议先精简该项数据或调大导出上限；备份未做截断。`
          : '备份体积超过上限，建议调高 maxBytes；备份未做截断。',
        counts,
        redacted,
        redactedFields: [...redactedFields],
        skipped,
        notes,
      };
    }

    return {
      ok: true,
      text,
      byteLength,
      counts,
      redacted,
      redactedFields: [...redactedFields],
      redactedDetails,
      skipped,
      notes,
    };
  }

  /**
   * 预检备份：安全解析、版本迁移、严格导入白名单、逐字段 schema 校验与本机 diff。
   * 全程不写任何存储键。
   */
  function previewImport(textOrObj, io, { mergePolicy = 'keep_local' } = {}) {
    const policy = mergePolicy === 'overwrite' ? 'overwrite' : 'keep_local';
    const base = {
      ok: false,
      format: null,
      errors: [],
      fields: [],
      diff: { added: 0, updated: 0, unchanged: 0, skippedCount: 0 },
      warnings: [],
      summary: '',
      ignoredKeys: [],
      partial: { droppedItems: 0, fields: [] },
      validData: {},
      mergePolicy: policy,
    };

    let obj = textOrObj;
    if (typeof textOrObj === 'string') {
      try { obj = JSON.parse(textOrObj); } catch (e) {
        base.errors.push('备份文件不是有效的 JSON');
        base.summary = '无法读取备份：JSON 格式损坏';
        return base;
      }
    } else if (textOrObj !== null && typeof textOrObj === 'object') {
      // 对直接传入的对象也走一次 JSON 往返，剥离函数/原型引用/undefined 并挡住循环引用
      try { obj = JSON.parse(JSON.stringify(textOrObj)); } catch {
        base.errors.push('备份对象无法序列化为纯 JSON 数据');
        return base;
      }
    }

    if (!isPlainObj(obj) || !isPlainObj(obj.data)) {
      base.errors.push('备份内容结构不完整（缺少 data 对象）');
      return base;
    }

    if (obj.app !== undefined && obj.app !== APP_ID) {
      base.errors.push('这不是河医大助手导出的备份文件');
      base.summary = '恢复已取消：备份来源不匹配';
      return base;
    }

    // 兼容旧版 export.js 实际写出的 `backup: 1` 字段
    const rawFormat = obj.format !== undefined ? obj.format : (obj.backup !== undefined ? obj.backup : 1);
    base.format = rawFormat;
    if (rawFormat !== 1 && rawFormat !== 2) {
      base.unsupported = true;
      base.message = '备份格式版本过新或不支持';
      base.errors.push(base.message);
      base.summary = base.message;
      return base;
    }

    const readFn = getReadFn(io);
    if (!readFn) {
      base.errors.push('存储接口缺少 read/readRaw，无法计算本机差异');
      return base;
    }

    const ignored = [];
    const ignoredSet = new Set();
    let ignoredExtra = 0;
    const pushIgnored = (k) => {
      const label = safeKeyLabel(k);
      if (!ignoredSet.has(label)) {
        ignoredSet.add(label);
        if (ignored.length < 50) ignored.push(label);
        else ignoredExtra++;
      }
    };

    const seenCanonical = new Set();
    const candidateFields = []; // 命中白名单的字段
    for (const k of Object.keys(obj.data)) {
      if (isForbiddenKey(k)) { pushIgnored(k); continue; }
      const canon = canonicalKeyFor(k);
      if (!canon || isForbiddenKey(canon)) { pushIgnored(k); continue; }
      if (seenCanonical.has(canon)) { pushIgnored(k); continue; }
      seenCanonical.add(canon);
      candidateFields.push({ entry: BY_CANONICAL.get(canon), value: obj.data[k] });
    }
    base.ignoredKeys = ignored;
    if (ignoredExtra > 0 || ignored.length > 0) {
      base.warnings.push(`已忽略 ${ignored.length + ignoredExtra} 个非白名单或敏感键，它们不会被写入本机。`);
    }

    const plannedList = [];
    const incomingPairs = [];
    let invalidFieldCount = 0;

    for (const { entry, value } of candidateFields) {
      const res = decodeBackupField(entry, value, rawFormat);
      if (!res.ok) {
        invalidFieldCount++;
        base.errors.push(`${entry.label}（${entry.key}）校验未通过：${res.error}，已跳过该字段`);
        continue;
      }
      if (res.dropped > 0) {
        base.partial.droppedItems += res.dropped;
        base.partial.fields.push({ key: entry.key, label: entry.label, dropped: res.dropped });
        const keptText = Array.isArray(res.value) ? `，保留 ${res.value.length} 条有效条目` : '，已保留其余有效内容';
        base.warnings.push(`${entry.label}：跳过 ${res.dropped} 条损坏或非法条目${keptText}。`);
      }

      let localState;
      try {
        localState = readRawState(readFn, entry.key);
      } catch {
        base.warnings.push(`${entry.label}本机当前值读取异常，差异统计按本机为空估算（恢复快照仍会尝试读取）。`);
        localState = { missing: true, raw: '' };
      }
      const localDecoded = decodeLocalForMerge(entry, localState);
      if (localDecoded.corrupt) {
        base.warnings.push(`本机原有的${entry.label}格式损坏，合并时按空数据处理；恢复前的原始内容仍会存入安全快照，可随时撤销。`);
      }

      const plannedValue = buildPlannedValue(entry, localDecoded, res.value, policy);
      const d = itemDiff(entry, localDecoded, res.value, plannedValue, policy);
      base.diff.added += d.added;
      base.diff.updated += d.updated;
      base.diff.unchanged += d.unchanged;

      base.fields.push({
        key: entry.key,
        label: entry.label,
        added: d.added,
        updated: d.updated,
        unchanged: d.unchanged,
        localCount: Array.isArray(localDecoded.value) ? localDecoded.value.length : undefined,
        incomingCount: Array.isArray(res.value) ? res.value.length : undefined,
      });
      base.diff.fields = base.diff.fields || [];
      base.diff.fields.push(base.fields[base.fields.length - 1]);
      plannedList.push({ entry, value: plannedValue });
      incomingPairs.push({ key: entry.key, value: res.value });
      base.validData[entry.key] = cloneJson(plannedValue);
    }

    base.diff.skippedCount = invalidFieldCount;

    // 全部候选白名单字段都无效 -> 整体拒绝（ok:false）
    if (candidateFields.length > 0 && plannedList.length === 0) {
      base.summary = `没有可恢复的有效字段：${candidateFields.length} 个候选字段全部校验失败`;
      return base;
    }

    base.ok = true;
    const sParts = [];
    const todoField = base.fields.find((f) => f.key === 'xxmu_mytodo');
    if (todoField && todoField.added > 0) sParts.push(`新增 ${todoField.added} 条待办`);
    if (sParts.length === 0 && base.diff.added > 0) sParts.push(`新增 ${base.diff.added} 项数据`);
    if (base.diff.updated > 0) sParts.push(`更新 ${base.diff.updated} 项设置或记录`);
    if (base.diff.unchanged > 0) sParts.push(`${base.diff.unchanged} 项保持不变`);
    if (invalidFieldCount > 0) sParts.push(`跳过 ${invalidFieldCount} 个损坏字段`);
    if (base.partial.droppedItems > 0) sParts.push(`跳过 ${base.partial.droppedItems} 条损坏条目`);
    if (plannedList.length === 0) {
      base.summary = '备份中没有需要恢复的白名单字段' + (ignored.length ? `（已忽略 ${ignored.length + ignoredExtra} 个非白名单键）` : '');
    } else {
      base.summary = '本次将' + (sParts.length ? sParts.join('、') : '应用备份字段') + '，恢复前会自动保存当前数据副本';
    }

    // 非枚举内部数据：键顺序 + 校验后的「备份原始字段值」（未与本机合并），供 apply 基于快照原值重新合并
    const incomingByKey = {};
    for (const pair of incomingPairs) incomingByKey[pair.key] = pair.value;
    Object.defineProperty(base, '_fieldKeys', { value: plannedList.map((p) => p.entry.key), enumerable: false });
    Object.defineProperty(base, '_incoming', { value: incomingByKey, enumerable: false });
    return base;
  }

  /** 读取并校验当前可用的未消费安全快照。 */
  function readValidSnapshot(io) {
    const readFn = getReadFn(io);
    if (!readFn) return null;
    try {
      const state = readRawState(readFn, SNAPSHOT_KEY);
      if (state.missing) return null;
      const snap = JSON.parse(state.raw);
      if (!isPlainObj(snap) || snap.consumed === true || !isPlainObj(snap.values)) return null;
      const vals = {};
      for (const [k, v] of Object.entries(snap.values)) {
        if (BY_CANONICAL.has(k) && (v === null || typeof v === 'string')) vals[k] = v;
      }
      if (!Object.keys(vals).length) return null;
      return { at: snap.at, values: vals };
    } catch {
      return null;
    }
  }

  function rollbackToValues(io, readFn, writeFn, values) {
    const errors = [];
    const canRemove = hasRemove(io);
    for (const key of Object.keys(values)) {
      const expected = values[key];
      try {
        if (expected === null) {
          if (canRemove) callRemove(io, key);
          else writeFn(key, '');
        } else {
          writeFn(key, expected);
        }
      } catch (e) {
        // 继续回读确认真实落盘状态
      }
      try {
        const back = readRawState(readFn, key);
        const match = expected === null
          ? (back.missing || back.raw === '')
          : (!back.missing && back.raw === expected);
        if (!match) errors.push(key);
      } catch {
        errors.push(key);
      }
    }
    return errors;
  }

  /**
   * 事务型恢复：预检 -> 写安全快照并回读 -> 逐字段写入并回读 -> 失败立即整体回滚 -> 广播事件。
   */
  function applyImport(textOrObj, io, { mergePolicy = 'keep_local' } = {}) {
    const policy = mergePolicy === 'overwrite' ? 'overwrite' : 'keep_local';
    const preview = previewImport(textOrObj, io, { mergePolicy: policy });
    if (!preview.ok) {
      return {
        ok: false, applied: [], appliedCount: 0, rolledBack: false,
        undoAvailable: !!readValidSnapshot(io), errors: [...preview.errors],
      };
    }

    const fieldKeys = Array.isArray(preview._fieldKeys) ? preview._fieldKeys : Object.keys(preview.validData);
    if (!fieldKeys.length) {
      // 只有被忽略的敏感键或空 data：不产生任何写入、不触碰安全快照
      return {
        ok: true, applied: [], appliedCount: 0, rolledBack: false,
        undoAvailable: !!readValidSnapshot(io), errors: [], warnings: [...preview.warnings],
      };
    }

    const readFn = getReadFn(io);
    const writeFn = getWriteFn(io);
    if (!readFn || !writeFn) {
      return { ok: false, applied: [], appliedCount: 0, rolledBack: false, undoAvailable: false, errors: ['存储接口缺少 read/write 能力，未执行恢复'] };
    }

    const incomingMap = (preview._incoming && typeof preview._incoming === 'object')
      ? preview._incoming
      : preview.validData;
    // 按注册表顺序固定写入顺序（故障注入与 UI 进度展示可预测）
    const orderedKeys = REGISTRY.map((e) => e.key).filter((k) => fieldKeys.includes(k));
    const entries = orderedKeys.map((k) => BY_CANONICAL.get(k));

    // 步骤 2：先计算每个目标键的当前原值（null 表示原本不存在/空），落安全快照并回读验证
    const snapValues = {};
    for (const key of orderedKeys) {
      try {
        const st = readRawState(readFn, key);
        snapValues[key] = st.missing ? null : st.raw;
      } catch (e) {
        return {
          ok: false, applied: [], appliedCount: 0, rolledBack: false,
          undoAvailable: !!readValidSnapshot(io),
          errors: ['读取待恢复快照数据失败，已中止恢复：' + String((e && e.message) || '读取异常')],
        };
      }
    }

    const snapObj = { at: nowIso(clock), values: snapValues };
    let snapText;
    try { snapText = JSON.stringify(snapObj); } catch {
      return { ok: false, applied: [], appliedCount: 0, rolledBack: false, undoAvailable: false, errors: ['安全快照序列化失败，未执行恢复'] };
    }
    let snapOk = false;
    try {
      const ret = writeFn(SNAPSHOT_KEY, snapText);
      if (!writeResultFailed(ret)) {
        const back = readRawState(readFn, SNAPSHOT_KEY);
        if (!back.missing && back.raw === snapText) snapOk = true;
      }
    } catch { snapOk = false; }

    if (!snapOk) {
      return {
        ok: false, applied: [], appliedCount: 0, rolledBack: false, undoAvailable: false,
        errors: ['安全快照写入或回读校验失败，已中止恢复，未修改任何用户数据'],
      };
    }

    // 步骤 3/4：基于最新本机原值计算合并结果，逐字段写入并回读校验；任一失败立即回滚全部目标键
    const applied = [];
    const attempted = [];
    let failedField = null;
    let failReason = '';

    for (const entry of entries) {
      attempted.push(entry.key);
      const beforeState = { missing: snapValues[entry.key] === null, raw: snapValues[entry.key] === null ? '' : snapValues[entry.key] };
      const beforeDecoded = decodeLocalForMerge(entry, beforeState);
      const plannedValue = buildPlannedValue(entry, beforeDecoded, incomingMap[entry.key], policy);
      const rawToWrite = encodeStorageValue(plannedValue);

      let writeOk = false;
      try {
        const ret = writeFn(entry.key, rawToWrite);
        writeOk = !writeResultFailed(ret);
      } catch {
        writeOk = false;
      }

      let verifyOk = false;
      if (writeOk) {
        try {
          const back = readRawState(readFn, entry.key);
          verifyOk = !back.missing && back.raw === rawToWrite;
          if (!verifyOk && typeof plannedValue !== 'string') {
            // 非字符串字段兼容个别存储层空白格式化差异（但必须能 JSON.parse 且深度相等）
            try { verifyOk = !back.missing && deepEqual(JSON.parse(back.raw), plannedValue); } catch { verifyOk = false; }
          }
        } catch { verifyOk = false; }
      }

      if (!writeOk || !verifyOk) {
        failedField = entry.key;
        failReason = writeOk ? '写入后回读校验不一致' : '写入失败或抛异常';
        break;
      }
      applied.push(entry.key);
    }

    if (failedField !== null) {
      const rbErrors = rollbackToValues(io, readFn, writeFn, snapValues);
      const rolledBack = rbErrors.length === 0;
      // 回滚后同样通知界面重读，防止内存态停留在半恢复状态
      emitForKeys(bus, attempted, 'restore-rollback');
      return {
        ok: false,
        applied,
        appliedCount: applied.length,
        rolledBack,
        rollbackFailed: !rolledBack,
        failedField,
        undoAvailable: true, // 快照键保留（即便回滚完全成功，也留作核对/手动恢复凭证）
        errors: [`字段 ${failedField} 恢复失败（${failReason}）` + (rolledBack ? '，已回滚到恢复前状态' : '，且部分键回滚失败，安全快照已保留供手动恢复')],
        rollbackErrors: rbErrors,
      };
    }

    // 步骤 5：全部成功 -> 触发受影响主题事件（提醒重算、小组件刷新、页面刷新）
    emitForKeys(bus, applied, 'restore');
    return {
      ok: true,
      applied,
      appliedCount: applied.length,
      rolledBack: false,
      rollbackFailed: false,
      undoAvailable: true,
      errors: [],
      summary: preview.summary,
    };
  }

  /**
   * 撤销上一次成功（或部分写入后保留快照）的恢复：把快照内记录的所有目标键恢复到恢复前状态。
   * 原本不存在的键用 io.remove 删除（无 remove 时写空串），全部校验通过后标记快照已消费（保留记录供查看）。
   */
  function undoLastRestore(io) {
    const readFn = getReadFn(io);
    const writeFn = getWriteFn(io);
    if (!readFn || !writeFn) return { ok: false, rolledBackFields: 0, error: '没有可撤销的恢复记录' };

    let rawText = null;
    try {
      const st = readRawState(readFn, SNAPSHOT_KEY);
      if (!st.missing) rawText = st.raw;
    } catch { /* 视为无快照 */ }
    if (!rawText) return { ok: false, rolledBackFields: 0, error: '没有可撤销的恢复记录' };

    let snap = null;
    try { snap = JSON.parse(rawText); } catch {
      return { ok: false, rolledBackFields: 0, error: '没有可撤销的恢复记录' };
    }
    if (!isPlainObj(snap) || snap.consumed === true || !isPlainObj(snap.values)) {
      return { ok: false, rolledBackFields: 0, error: '没有可撤销的恢复记录' };
    }

    const values = {};
    for (const [k, v] of Object.entries(snap.values)) {
      if (BY_CANONICAL.has(k) && !isForbiddenKey(k) && (v === null || typeof v === 'string')) values[k] = v;
    }
    const keys = Object.keys(values);
    if (!keys.length) return { ok: false, rolledBackFields: 0, error: '没有可撤销的恢复记录' };

    const errors = rollbackToValues(io, readFn, writeFn, values);
    const restoredCount = keys.length - errors.length;
    emitForKeys(bus, keys, 'restore-undo');

    if (errors.length) {
      // 不标记 consumed，保留快照供再次重试或手动恢复
      return {
        ok: false,
        rolledBackFields: restoredCount,
        error: '部分字段撤销失败（' + errors.join('、') + '），安全快照仍保留',
      };
    }

    // 标记快照已消费，保留上次记录供查看；二次点击 undo 不会重复回退用户之后的新修改
    try {
      const nextText = JSON.stringify({ ...snap, values, consumed: true, consumedAt: nowIso(clock) });
      writeFn(SNAPSHOT_KEY, nextText);
    } catch { /* 撤销本身是幂等的，标记失败不影响已恢复的存储结果 */ }

    return { ok: true, rolledBackFields: keys.length, keys, error: undefined };
  }

  return { buildExport, previewImport, applyImport, undoLastRestore };
}

export { SNAPSHOT_KEY as BACKUP_SNAPSHOT_KEY };
