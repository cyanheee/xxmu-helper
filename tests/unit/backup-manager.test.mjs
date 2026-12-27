import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BACKUP_FORMAT,
  APP_ID,
  createBackupManager,
  SNAPSHOT_KEY,
} from '../../web/src/backup/manager.js';
import { createEventBus, TOPICS } from '../../web/src/core/bus.js';

const encoder = new TextEncoder();

/**
 * 内存版 SharedPreferences 字符串 IO。
 * fault 支持：
 *   throwOnWrite: Set<number>       第 N 次 write 抛错
 *   falseOnWrite: Set<number>       第 N 次 write 返回 false
 *   noEffectOnWrite: Set<number>    第 N 次 write 返回成功但 Map 不变
 *   corruptOnWrite: Set<number>     第 N 次 write 写入被篡改的内容
 *   failAfterWrite: number          超过第 N 次写后所有后续写都抛错（含回滚写）
 */
function makeIo(initial = {}, fault = {}) {
  const map = new Map();
  for (const [k, v] of Object.entries(initial)) {
    map.set(k, typeof v === 'string' ? v : JSON.stringify(v));
  }
  const calls = { reads: [], writes: [], removes: [] };
  let writeCount = 0;
  const hit = (set, n) => set && set.has(n);

  return {
    map,
    calls,
    get writeCount() { return writeCount; },
    read(key) {
      calls.reads.push(key);
      return map.has(key) ? map.get(key) : null;
    },
    write(key, val) {
      writeCount++;
      calls.writes.push({ key, val });
      if (fault.failAfterWrite !== undefined && writeCount > fault.failAfterWrite) {
        throw new Error('injected persistent write failure #' + writeCount);
      }
      if (hit(fault.throwOnWrite, writeCount)) throw new Error('injected write throw #' + writeCount);
      if (hit(fault.falseOnWrite, writeCount)) return false;
      if (hit(fault.noEffectOnWrite, writeCount)) return true;
      const s = typeof val === 'string' ? val : String(val);
      if (hit(fault.corruptOnWrite, writeCount)) {
        map.set(key, s + '__CORRUPTED__');
        return true;
      }
      map.set(key, s);
      return true;
    },
    remove(key) {
      calls.removes.push(key);
      map.delete(key);
    },
  };
}

function businessSnapshot(map) {
  const out = {};
  for (const [k, v] of map.entries()) {
    if (k !== SNAPSHOT_KEY) out[k] = v;
  }
  return out;
}

function backupObj(data, extra = {}) {
  return { app: APP_ID, format: 2, ver: '2.24.0', data, ...extra };
}

function todo(id, text, done = false) {
  return { id, text, done, due: '', at: 1000 };
}

/* ================================================================ 常量与导出 */

test('常量导出符合约定：BACKUP_FORMAT=2、APP_ID=xxmu-helper', () => {
  assert.equal(BACKUP_FORMAT, 2);
  assert.equal(APP_ID, 'xxmu-helper');
});

test('默认导出不包含学号、手机号、token、票据、admin_key、fp、license、自动 URL、网页快照与闹钟队列', () => {
  const mgr = createBackupManager();
  const secrets = {
    xxmu_user: '2024123456',
    xxmu_water_phone: '13811112222',
    xxmu_kd_phone: '13933334444',
    xxmu_elec_room: JSON.stringify({ z: '1', r: '601', name: '东区6栋601' }),
    xxmu_water_token: 'WATER_TOKEN_SECRET_99',
    xxmu_ticket: 'TICKET_SECRET_88',
    xxmu_ticket_exp: '1899999999',
    xxmu_admin_key: 'ADMIN_KEY_' + 'SECRET_77',
    xxmu_fp: 'FINGERPRINT_SECRET_66',
    xxmu_license: 'LICENSE_SECRET_55',
    xxmu_license_id: 'LIC_ID_SECRET_54',
    xxmu_xq_auto: 'https://xq.example/auto?token=AUTO_URL_SECRET',
    xxmu_zhs_find: '<html>SNAPSHOT_SECRET</html>',
    xxmu_xq_last_raw: 'RAW_HTML_SECRET',
    xxmu_water_live: '{"running":true,"LIVE_SECRET":1}',
    xxmu_remind_list: '[{"alarm":1}]',
  };
  const io = makeIo({
    ...secrets,
    xxmu_theme: 'dark',
    xxmu_mytodo: [todo('a', '复习解剖学')],
  });
  const r = mgr.buildExport(io);
  assert.equal(r.ok, true);
  for (const k of Object.keys(secrets)) assert.equal(io.map.has(k), true, '测试预置本机敏感键 ' + k);
  assert.equal(r.text.includes('water_live'), false);
  for (const needle of ['2024123456', '13811112222', '13933334444', 'WATER_TOKEN_SECRET_99', 'TICKET_SECRET_88', 'ADMIN_KEY_SECRET_77', 'FINGERPRINT_SECRET_66', 'LICENSE_SECRET_55', 'AUTO_URL_SECRET', 'SNAPSHOT_SECRET', 'RAW_HTML_SECRET']) {
    assert.equal(r.text.includes(needle), false, '导出文本不应包含秘密子串 ' + needle);
  }
  const parsed = JSON.parse(r.text);
  for (const k of Object.keys(secrets)) {
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.data, k), false, `data 不应含 ${k}`);
  }
  assert.equal(r.redacted, true);
  for (const k of ['xxmu_user', 'xxmu_water_phone', 'xxmu_kd_phone', 'xxmu_elec_room']) {
    assert.ok(r.redactedFields.includes(k), `redactedFields 应包含 ${k}`);
  }
  assert.equal(parsed.redacted, true);
  assert.equal(parsed.data.xxmu_theme, 'dark');
  assert.deepEqual(parsed.data.xxmu_mytodo, [todo('a', '复习解剖学')]);
});

test('导出过程根本不读取黑名单键（io.read 调用记录不含敏感键）', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_ticket: 'SECRET', xxmu_theme: 'light', xxmu_admin_key: 'ADM' });
  mgr.buildExport(io);
  for (const k of io.calls.reads) {
    assert.ok(!/ticket|admin_key|token|water_live|xq_auto/.test(k), '不应读取黑名单键 ' + k);
  }
});

test('显式 includeIdentity:true 才导出学号，且不连带导出手机号', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_user: '2024998877', xxmu_water_phone: '13800000000' });
  const r = mgr.buildExport(io, { includeIdentity: true });
  assert.equal(r.ok, true);
  const parsed = JSON.parse(r.text);
  assert.equal(parsed.data.xxmu_user, '2024998877');
  assert.equal(parsed.data.xxmu_water_phone, undefined);
  assert.equal(r.redactedFields.includes('xxmu_user'), false);
  assert.equal(r.redactedFields.includes('xxmu_water_phone'), true);
});

test('显式 includeContact:true 才导出手机号与房间；两者都开启且无嵌套敏感字段时 redacted=false', () => {
  const mgr = createBackupManager();
  const io = makeIo({
    xxmu_user: '20240001',
    xxmu_water_phone: '13800000001',
    xxmu_kd_phone: '13800000002',
    xxmu_elec_room: { z: '1', r: '302' },
  });
  const rc = mgr.buildExport(io, { includeContact: true });
  const pc = JSON.parse(rc.text);
  assert.equal(pc.data.xxmu_water_phone, '13800000001');
  assert.equal(pc.data.xxmu_kd_phone, '13800000002');
  assert.deepEqual(pc.data.xxmu_elec_room, { z: '1', r: '302' });
  assert.equal(pc.data.xxmu_user, undefined);
  assert.equal(rc.redacted, true);

  const rAll = mgr.buildExport(io, { includeIdentity: true, includeContact: true });
  assert.equal(rAll.redacted, false);
  assert.deepEqual(rAll.redactedFields, []);
});

test('data 字段存结构化 JSON 值而非二次字符串编码；数字周数与提醒设置类型正确', () => {
  const mgr = createBackupManager();
  const io = makeIo({
    xxmu_weeks: '22',
    xxmu_start: '2026-08-31',
    xxmu_mytodo: [todo('t1', '背英语单词')],
    xxmu_grades: { list: [{ name: '系统解剖学', term: '2026-1', score: '88', credit: '3' }] },
  });
  const r = mgr.buildExport(io);
  const parsed = JSON.parse(r.text);
  assert.equal(parsed.format, 2);
  assert.equal(parsed.app, 'xxmu-helper');
  assert.equal(typeof parsed.data.xxmu_mytodo, 'object');
  assert.ok(Array.isArray(parsed.data.xxmu_mytodo));
  assert.equal(parsed.data.xxmu_weeks, 22);
  assert.equal(parsed.data.xxmu_start, '2026-08-31');
  assert.equal(parsed.data.xxmu_grades.list[0].name, '系统解剖学');
  assert.equal(r.byteLength, encoder.encode(r.text).length);
});

test('导出包含旧版漏掉的改课指令 kb_ops 与全部提醒提前量/开关（含 remind_todo / remind_todo_lead）', () => {
  const mgr = createBackupManager();
  const ops = [{ type: 'add', name: '选修课', day: 3, weeks: [1, 2], periods: [9, 10] }];
  const io = makeIo({
    xxmu_kb_ops: ops,
    xxmu_remind_todo: '1',
    xxmu_remind_todo_lead: '2',
    xxmu_remind_on: '1',
    xxmu_remind_mins: '20',
    xxmu_remind_hw: '1',
    xxmu_remind_hw_lead: '24',
    xxmu_remind_exam_lead: '12',
  });
  const r = mgr.buildExport(io);
  assert.equal(r.ok, true);
  const d = JSON.parse(r.text).data;
  assert.deepEqual(d.xxmu_kb_ops, ops);
  assert.equal(d.xxmu_remind_todo, '1');
  assert.equal(d.xxmu_remind_todo_lead, 2);
  assert.equal(d.xxmu_remind_mins, 20);
  assert.equal(d.xxmu_remind_hw_lead, 24);
  assert.equal(d.xxmu_remind_exam_lead, 12);
});

test('focus 导出只保留 {settings, log} 并剥离运行中计时状态与非法日期/超界分钟', () => {
  const mgr = createBackupManager();
  const io = makeIo({
    xxmu_focus: {
      settings: { mode: 'pomo', focusMin: 30, restMin: 5, noise: 'pink', running: true, endTime: 123456789 },
      log: { '2026-12-01': 45, '2026-02-30': 20, '2026-12-03': 1500, 'bad': 10 },
      running: true,
      endTime: 999999999,
      phase: 'focus',
    },
  });
  const r = mgr.buildExport(io);
  const f = JSON.parse(r.text).data.xxmu_focus;
  assert.deepEqual(Object.keys(f).sort(), ['log', 'settings']);
  assert.equal('running' in f, false);
  assert.equal('endTime' in f, false);
  assert.equal('running' in f.settings, false);
  assert.equal('endTime' in f.settings, false);
  assert.equal(f.settings.focusMin, 30);
  assert.deepEqual(f.log, { '2026-12-01': 45 });
});

test('本机某键 JSON 损坏时记入 skipped（含固定原因文案），坏串不进备份也不影响其他键', () => {
  const mgr = createBackupManager();
  const io = makeIo({
    xxmu_mytodo: '{broken_json',
    xxmu_grades: '[{"name":"x"',
    xxmu_theme: 'light',
  });
  const r = mgr.buildExport(io);
  assert.equal(r.ok, true);
  const keys = r.skipped.map((s) => s.key);
  assert.ok(keys.includes('xxmu_mytodo'));
  assert.ok(keys.includes('xxmu_grades'));
  for (const s of r.skipped) assert.equal(s.why, '本机该项读取/解析失败，未纳入本次备份');
  assert.equal(r.text.includes('broken_json'), false);
  const d = JSON.parse(r.text).data;
  assert.equal(d.xxmu_mytodo, undefined);
  assert.equal(d.xxmu_theme, 'light');
});

test('本机读取抛异常记入 skipped，不吞成空数据也不中断整份导出', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_theme: 'dark', xxmu_focus: { settings: {}, log: {} } });
  const origRead = io.read;
  io.read = (key) => {
    if (key === 'xxmu_focus') throw new Error('SharedPreferences 损坏');
    return origRead(key);
  };
  const r = mgr.buildExport(io);
  assert.equal(r.ok, true);
  assert.ok(r.skipped.some((s) => s.key === 'xxmu_focus' && s.why === '本机该项读取/解析失败，未纳入本次备份'));
  assert.equal(JSON.parse(r.text).data.xxmu_theme, 'dark');
});

test('设备清单里嵌套的 token 与手机号默认被剥离并标记 redacted', () => {
  const mgr = createBackupManager();
  const io = makeIo({
    xxmu_water_devs: [{ id: 'd1', name: '一号楼水机', token: 'NESTED_DEVICE_TOKEN', phone: '13799998888' }],
  });
  const r = mgr.buildExport(io);
  const devs = JSON.parse(r.text).data.xxmu_water_devs;
  assert.equal(devs[0].id, 'd1');
  assert.equal(devs[0].name, '一号楼水机');
  assert.equal('token' in devs[0], false);
  assert.equal('phone' in devs[0], false);
  assert.equal(r.text.includes('NESTED_DEVICE_TOKEN'), false);
  assert.equal(r.redacted, true);
});

test('UTF-8 中文按字节数触发 too_large（而非 JS 字符数），并报告最大字段建议、不输出截断文本', () => {
  const mgr = createBackupManager();
  // 2000 个汉字：JS length 约 2100，UTF-8 约 6000+ 字节
  const chineseText = '医'.repeat(2000);
  const io = makeIo({ xxmu_wiki_mine: [{ title: chineseText, body: chineseText }] });
  const probe = mgr.buildExport(io);
  assert.equal(probe.ok, true);
  assert.ok(probe.byteLength > probe.text.length * 2);

  // 选 maxBytes 大于字符数但小于 UTF-8 字节数：按字符数判断会漏掉
  const maxBytes = probe.text.length + Math.floor((probe.byteLength - probe.text.length) / 2);
  assert.ok(maxBytes > probe.text.length && maxBytes < probe.byteLength);

  const r = mgr.buildExport(io, { maxBytes });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'too_large');
  assert.equal(r.byteLength, probe.byteLength);
  assert.equal(r.largestField, 'xxmu_wiki_mine');
  assert.equal(typeof r.suggestion, 'string');
  assert.ok(r.suggestion.includes('xxmu_wiki_mine'));
  assert.equal(r.text, undefined);

  // 上限大于字节数则正常导出
  assert.equal(mgr.buildExport(io, { maxBytes: probe.byteLength }).ok, true);
});

test('备份明确不导出远端课表缓存 schedule_cache / homework_cache 等陌生缓存键', () => {
  const mgr = createBackupManager();
  const io = makeIo({
    schedule_cache: JSON.stringify({ user: '20240001', html: '<div>SECRET</div>' }),
    homework_cache: 'HOMEWORK_CACHE_SECRET',
    xxmu_kb_ops: [{ type: 'stop', name: '大学英语' }],
  });
  const r = mgr.buildExport(io);
  assert.equal(r.text.includes('SECRET'), false);
  assert.equal(r.text.includes('HOMEWORK_CACHE_SECRET'), false);
  assert.deepEqual(JSON.parse(r.text).data.xxmu_kb_ops, [{ type: 'stop', name: '大学英语' }]);
});

/* ================================================================ 预检与安全白名单 */

test('恶意备份中的 admin_key / xxmu_ticket / ticket_exp / fp / token / 未知键全部忽略且从不写入本机', () => {
  const mgr = createBackupManager();
  const localSecret = { xxmu_admin_key: 'LOCAL_RE' + 'AL_ADMIN', xxmu_ticket: 'LOCAL_REA' + 'L_TICKET', xxmu_fp: 'LOCAL_FP' };
  const evilData = {
    admin_key: 'ATTACKER_ADMIN',
    xxmu_admin_key: 'ATTACKER_X' + 'XMU_ADMIN',
    ticket: 'ATTACKER_TICKET',
    xxmu_ticket: 'ATTACKER_XXMU_TICKET',
    ticket_exp: '1',
    xxmu_ticket_exp: '2',
    fp: 'BAD_FP',
    xxmu_fp: 'BAD_FP2',
    license: 'BAD_LIC',
    xxmu_license: 'BAD_LIC2',
    license_anything: 'BAD_LIC3',
    water_token: 'BAD_WT',
    xxmu_water_token: 'BAD_WT2',
    Cookie: 'COOKIE=1',
    xxmu_cookie: 'xx=2',
    xxmu_xq_auto: 'https://evil.example/?t=1',
    xq_auto: 'https://evil.example/?t=2',
    zhs_find: '<script>alert(1)</script>',
    xxmu_zhs_find: '<script>alert(2)</script>',
    xxmu_xq_last_raw: 'RAW',
    water_live: '{"x":1}',
    xxmu_water_live: '{"x":2}',
    remind_list: '[1]',
    xxmu_remind_list: '[2]',
    __xxmu_pre_restore_snapshot: '{"fake":true}',
    unknown_random_key: 'UNKNOWN_SECRET_VALUE',
    mytodo: [todo('good', '合法导入的待办')],
  };
  const io = makeIo(localSecret);
  const before = businessSnapshot(io.map);

  const pv = mgr.previewImport(backupObj(evilData), io);
  assert.equal(pv.ok, true);
  assert.ok(Array.isArray(pv.ignoredKeys) && pv.ignoredKeys.length >= 15);
  assert.ok(pv.ignoredKeys.includes('xxmu_admin_key'));
  assert.ok(pv.ignoredKeys.includes('xxmu_ticket'));
  assert.ok(pv.ignoredKeys.includes('unknown_random_key'));

  const res = mgr.applyImport(backupObj(evilData), io);
  assert.equal(res.ok, true);
  for (const [k, v] of Object.entries(before)) assert.equal(io.map.get(k), v, k + ' 本机原值不应被覆盖');
  for (const k of Object.keys(evilData)) {
    const full = k.startsWith('xxmu_') || k.startsWith('__') ? k : 'xxmu_' + k;
    if (k === 'mytodo' || k === 'unknown_random_key' || k === SNAPSHOT_KEY) continue;
    assert.equal(io.map.has(k) && !(k in before), false, '未加前缀的恶意键不应写入：' + k);
    if (!(full in before)) assert.equal(io.map.has(full), false, '白名单外目标键不应被创建：' + full);
  }
  assert.equal(io.map.get('xxmu_admin_key'), 'LOCAL_REAL_ADMIN');
  assert.equal(io.map.get('xxmu_ticket'), 'LOCAL_REAL_TICKET');
  assert.deepEqual(JSON.parse(io.map.get('xxmu_mytodo'))[0].id, 'good');
  assert.equal(io.map.get(SNAPSHOT_KEY) !== '{"fake":true}', true);
});

test('恶意文件把秘密塞进“键名”时，ignoredKeys 与报告不回显可疑键名内容', () => {
  const mgr = createBackupManager();
  const weirdKey = 'token="SUPER_SECRET_IN_KEY_NAME"';
  const io = makeIo({});
  const pv = mgr.previewImport(backupObj({ [weirdKey]: 'v', ticket: 'SECRET_VALUE_1' }), io);
  const reportText = JSON.stringify({ ignored: pv.ignoredKeys, errors: pv.errors, warnings: pv.warnings, summary: pv.summary });
  assert.equal(reportText.includes('SUPER_SECRET_IN_KEY_NAME'), false);
  assert.equal(reportText.includes('SECRET_VALUE_1'), false);
  assert.ok(pv.ignoredKeys.includes('ticket'));
});

test('备份里只含恶意/非白名单键时 apply 返回 ok:true 且 0 写入业务键、不动快照', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_theme: 'dark' });
  const res = mgr.applyImport(backupObj({ admin_key: 'x', ticket: 'y', stranger: 1 }), io);
  assert.equal(res.ok, true);
  assert.deepEqual(res.applied, []);
  assert.deepEqual(businessSnapshot(io.map), { xxmu_theme: 'dark' });
  assert.equal(io.map.has(SNAPSHOT_KEY), false);
});

test('导入支持不带 xxmu_ 前缀的白名单短键名，并统一映射到完整存储键；重复别名不重复导入', () => {
  const mgr = createBackupManager();
  const io = makeIo({});
  const data = { kb_ops: [{ type: 'add', name: '音乐' }], remind_todo: '1', mytodo: [todo('x', '短键待办')] };
  const pv = mgr.previewImport(backupObj(data), io);
  assert.equal(pv.ok, true);
  const res = mgr.applyImport(backupObj(data), io);
  assert.equal(res.ok, true);
  assert.deepEqual(JSON.parse(io.map.get('xxmu_kb_ops')), data.kb_ops);
  assert.equal(io.map.get('xxmu_remind_todo'), '1');
  assert.equal(JSON.parse(io.map.get('xxmu_mytodo')).length, 1);
});

test('app 非 xxmu-helper 时拒绝恢复且不写任何键', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_theme: 'dark' });
  const pv = mgr.previewImport(backupObj({ xxmu_theme: 'light' }, { app: 'evil-clone-app' }), io);
  assert.equal(pv.ok, false);
  const res = mgr.applyImport(backupObj({ xxmu_theme: 'light' }, { app: 'other-app' }), io);
  assert.equal(res.ok, false);
  assert.equal(io.map.get('xxmu_theme'), 'dark');
});

test('app 字段省略时仍按 xxmu-helper 备份正常处理', () => {
  const mgr = createBackupManager();
  const io = makeIo({});
  const r = mgr.applyImport({ format: 2, data: { xxmu_theme: 'blue' } }, io);
  assert.equal(r.ok, true);
  assert.equal(io.map.get('xxmu_theme'), 'blue');
});

test('未知 format:99 返回 unsupported 与指定文案，apply 不写任何键也不建快照', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_theme: 'dark' });
  const pv = mgr.previewImport(backupObj({ xxmu_theme: 'light' }, { format: 99 }), io);
  assert.equal(pv.ok, false);
  assert.equal(pv.unsupported, true);
  assert.equal(pv.message, '备份格式版本过新或不支持');
  const res = mgr.applyImport(backupObj({ xxmu_theme: 'light' }, { format: 99 }), io);
  assert.equal(res.ok, false);
  assert.equal(io.map.size, 1);
  assert.equal(io.map.get('xxmu_theme'), 'dark');
});

test('format:0 与 format:3 同样作为不支持格式拒绝', () => {
  const mgr = createBackupManager();
  for (const f of [0, 3, -1, '2', null]) {
    const io = makeIo({ xxmu_theme: 'dark' });
    const pv = mgr.previewImport(backupObj({ xxmu_theme: 'light' }, { format: f }), io);
    assert.equal(pv.ok, false, 'format=' + f);
    assert.equal(pv.unsupported, true);
  }
});

test('非 JSON 文本、缺 data、data 非对象、循环引用对象均安全拒绝且不抛异常', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_theme: 'dark' });
  const cyclic = { format: 2, data: {} };
  cyclic.self = cyclic;
  for (const bad of ['{not-json', '[1,2,3]', 'null', '123', { format: 2 }, { format: 2, data: [] }, cyclic]) {
    const pv = mgr.previewImport(bad, io);
    assert.equal(pv.ok, false);
  }
  assert.equal(io.map.get('xxmu_theme'), 'dark');
});

test('旧格式 format:1（data 内为 JSON 字符串值）正确逐字段解析迁移并恢复', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_mytodo: [todo('old-local', '本机旧待办')] });
  const f1 = {
    app: APP_ID,
    format: 1,
    data: {
      xxmu_mytodo: JSON.stringify([todo('from-f1', '旧版备份待办', true)]),
      xxmu_start: '2026-09-07',
      xxmu_weeks: '20',
      xxmu_focus: JSON.stringify({ settings: { focusMin: 35 }, log: { '2026-12-01': 30 } }),
      xxmu_kb_ops: JSON.stringify([{ type: 'add', name: '西医综合' }]),
    },
  };
  const pv = mgr.previewImport(JSON.stringify(f1), io);
  assert.equal(pv.ok, true);
  assert.equal(pv.format, 1);
  const res = mgr.applyImport(JSON.stringify(f1), io);
  assert.equal(res.ok, true);
  const todos = JSON.parse(io.map.get('xxmu_mytodo'));
  assert.equal(todos.length, 2);
  assert.ok(todos.some((t) => t.id === 'from-f1' && t.done === true));
  assert.equal(io.map.get('xxmu_start'), '2026-09-07');
  assert.equal(io.map.get('xxmu_weeks'), '20');
  assert.equal(JSON.parse(io.map.get('xxmu_focus')).log['2026-12-01'], 30);
});

test('兼容旧版 web/export.js 实际写出的 backup:1 字段（无 format 字段）', () => {
  const mgr = createBackupManager();
  const legacy = {
    app: 'xxmu-helper', backup: 1, ver: '2.5.0',
    data: {
      xxmu_mytodo: JSON.stringify([todo('leg1', '旧导出器待办')]),
      xxmu_theme: 'sepia',
      xxmu_weeks: '18',
      // 旧版导出过的学号属于白名单可恢复项；黑名单 xxmu_water_live 必须拦截
      xxmu_user: '2024111222',
      xxmu_water_live: '{"LIVE":"SHOULD_NOT_RESTORE"}',
      xxmu_ticket: 'OLD_EXPORT_TICKET',
    },
  };
  const io = makeIo({});
  const r = mgr.applyImport(JSON.stringify(legacy), io);
  assert.equal(r.ok, true);
  assert.equal(io.map.get('xxmu_user'), '2024111222');
  assert.equal(io.map.get('xxmu_water_live'), undefined);
  assert.equal(io.map.get('xxmu_ticket'), undefined);
  assert.equal(io.map.get('xxmu_theme'), 'sepia');
  assert.equal(JSON.parse(io.map.get('xxmu_mytodo'))[0].text, '旧导出器待办');
});

test('format:1 某字段 JSON 字符串损坏时只跳过该字段，其他合法字段正常恢复', () => {
  const mgr = createBackupManager();
  const io = makeIo({});
  const f1 = {
    app: APP_ID, format: 1,
    data: {
      xxmu_mytodo: '{corrupt_todo_string',
      xxmu_theme: 'dark',
    },
  };
  const pv = mgr.previewImport(f1, io);
  assert.equal(pv.ok, true);
  assert.equal(pv.diff.skippedCount, 1);
  const res = mgr.applyImport(f1, io);
  assert.equal(res.ok, true);
  assert.equal(io.map.get('xxmu_theme'), 'dark');
  assert.equal(io.map.has('xxmu_mytodo'), false);
});

test('待办数组混入多种非法项（非对象/空标题/非布尔 done）时按实际条数跳过并保留合法项', () => {
  const mgr = createBackupManager();
  const io = makeIo();
  const data = {
    xxmu_mytodo: [
      todo('ok1', '第一条正常待办'),
      { id: 'bad1', text: '', done: false },
      'not-an-object',
      { id: 'bad2', text: '缺布尔 done', done: 'yes' },
      todo('ok2', '第二条正常待办', true),
    ],
  };
  const pv = mgr.previewImport(backupObj(data), io);
  assert.equal(pv.ok, true);
  assert.equal(pv.partial.droppedItems, 3);
});

test('待办部分损坏项的精确计数：混入 2 条非法项 -> 保留 3 条合法项并报告跳过 2 条', () => {
  const mgr = createBackupManager();
  const io = makeIo();
  const data = {
    xxmu_mytodo: [
      todo('ok1', '正常1'),
      { id: 'bad1', text: '   ', done: false },
      { id: 'bad2', text: '非布尔done', done: 1 },
      todo('ok2', '正常2', true),
      todo('ok3', '正常3'),
    ],
  };
  const pv = mgr.previewImport(backupObj(data), io);
  assert.equal(pv.ok, true);
  assert.equal(pv.partial.droppedItems, 2);
  assert.equal(pv.partial.fields[0].key, 'xxmu_mytodo');
  assert.ok(pv.summary.includes('跳过 2 条损坏条目'), pv.summary);
  assert.ok(pv.warnings.some((w) => w.includes('2') && w.includes('待办')));

  const res = mgr.applyImport(backupObj(data), io);
  assert.equal(res.ok, true);
  const stored = JSON.parse(io.map.get('xxmu_mytodo'));
  assert.deepEqual(stored.map((x) => x.id), ['ok1', 'ok2', 'ok3']);
});

test('全部字段都未通过 schema 校验时 preview 与 apply 均返回 ok:false 且不写任何业务键', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_mytodo: [todo('keep', '本机好数据')] });
  const before = io.map.get('xxmu_mytodo');
  const badData = {
    xxmu_mytodo: 'not-an-array',
    xxmu_weeks: 99,
    xxmu_start: '2026-02-30',
  };
  const pv = mgr.previewImport(backupObj(badData), io);
  assert.equal(pv.ok, false);
  assert.ok(pv.errors.length >= 3);
  const res = mgr.applyImport(backupObj(badData), io);
  assert.equal(res.ok, false);
  assert.equal(io.map.get('xxmu_mytodo'), before);
  assert.equal(io.map.has(SNAPSHOT_KEY), false);
});

test('schema 边界校验：start 真实日期、weeks 1~60 整数、focus.log 日期与 0~1440 分钟', () => {
  const mgr = createBackupManager();
  const io = makeIo();
  // 非法值
  for (const w of [0, 61, -1, 1.5, 'abc', null]) {
    const pv = mgr.previewImport(backupObj({ xxmu_weeks: w }), io);
    assert.equal(pv.ok, false, 'weeks=' + JSON.stringify(w) + ' 应被拒绝');
  }
  for (const s of ['2026-02-30', '2026-13-01', '2026-1-1', 'not-date', '']) {
    const pv = mgr.previewImport(backupObj({ xxmu_start: s }), io);
    assert.equal(pv.ok, false, 'start=' + s + ' 应被拒绝');
  }
  for (const log of [
    { '2026/12/01': 30 },
    { '2026-12-01': -1 },
    { '2026-12-01': 1441 },
    { '2026-12-01': '30' },
    { '2026-12-01': Infinity },
  ]) {
    const pv = mgr.previewImport(backupObj({ xxmu_focus: { settings: {}, log } }), io);
    assert.equal(pv.ok, false, 'focus log 应被拒绝: ' + JSON.stringify(log));
  }

  // 合法值
  const good = mgr.previewImport(backupObj({
    xxmu_weeks: '60',
    xxmu_start: '2024-02-29', // 闰年
    xxmu_focus: { settings: { focusMin: 25 }, log: { '2026-12-01': 0, '2026-12-02': 1440 } },
  }), io);
  assert.equal(good.ok, true);
});

test('kb_ops 支持数组与 {v:2, ops:[...]}，非法项部分跳过，纯非法拒绝', () => {
  const mgr = createBackupManager();
  const io = makeIo();
  const wrapped = { v: 2, ops: [{ type: 'move', name: '内科', to: { day: 2, weeks: [1], periods: [3] } }, { noType: 1 }] };
  const pv = mgr.previewImport(backupObj({ xxmu_kb_ops: wrapped }), io);
  assert.equal(pv.ok, true);
  assert.equal(pv.partial.droppedItems, 1);
  const r = mgr.applyImport(backupObj({ xxmu_kb_ops: wrapped }), io);
  assert.equal(r.ok, true);
  assert.equal(JSON.parse(io.map.get('xxmu_kb_ops')).ops.length, 1);

  assert.equal(mgr.previewImport(backupObj({ xxmu_kb_ops: { ops: 'bad' } }), io).ok, false);
  assert.equal(mgr.previewImport(backupObj({ xxmu_kb_ops: 'raw-str' }), io).ok, false);
});

test('grades 结构校验与部分坏项跳过：非数组/{list} 拒绝，坏课程项单独剔除', () => {
  const mgr = createBackupManager();
  const io = makeIo();
  assert.equal(mgr.previewImport(backupObj({ xxmu_grades: 'bad' }), io).ok, false);
  assert.equal(mgr.previewImport(backupObj({ xxmu_grades: { list: 'bad' } }), io).ok, false);
  const pv = mgr.previewImport(backupObj({
    xxmu_grades: { list: [{ name: '生理学', credit: '3', score: '90' }, { name: '', score: '60' }, { name: '病理学', score: {} }] },
  }), io);
  assert.equal(pv.ok, true);
  assert.equal(pv.partial.droppedItems, 2);
});

test('previewImport 的 diff 正确统计 added/updated/unchanged/skippedCount，summary 可读且包含安全副本提示', () => {
  const mgr = createBackupManager();
  const io = makeIo({
    xxmu_theme: 'dark',
    xxmu_mytodo: [todo('same', '一样', false)],
  });
  const pv = mgr.previewImport(backupObj({
    xxmu_theme: 'light',
    xxmu_start: '2026-08-31',
    xxmu_mytodo: [todo('same', '一样', false), todo('new1', '新待办')],
    xxmu_grades: 'invalid-grades-shape',
  }), io);
  assert.equal(pv.ok, true);
  assert.equal(pv.diff.added, 2); // 1 条新待办 + 1 项新增 start 设置
  assert.equal(pv.diff.updated, 1); // theme dark -> light
  assert.equal(pv.diff.unchanged, 1); // 未变化的待办 id=same
  assert.equal(pv.diff.skippedCount, 1); // 损坏的 grades 字段
  assert.ok(pv.summary.includes('跳过 1 个损坏字段'));
  assert.ok(pv.summary.includes('恢复前会自动保存当前数据副本'));
  const gradeField = pv.fields.find((f) => f.key === 'xxmu_grades');
  assert.equal(gradeField, undefined); // 被跳过的字段不出现在可写入列表
});

/* ================================================================ 事务恢复、回滚、幂等与撤销 */

test('事务恢复成功后生成快照键，且写入值与字符串原值约定一致（文本不加引号）', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_theme: 'dark' });
  const res = mgr.applyImport(backupObj({ xxmu_theme: 'light', xxmu_start: '2026-08-31', xxmu_mytodo: [todo('1', '新')]}), io);
  assert.equal(res.ok, true);
  assert.equal(res.rolledBack, false);
  assert.equal(res.undoAvailable, true);
  assert.equal(io.map.get('xxmu_theme'), 'light');
  assert.equal(io.map.get('xxmu_start'), '2026-08-31');
  assert.equal(JSON.parse(io.map.get('xxmu_mytodo'))[0].text, '新');

  const snap = JSON.parse(io.map.get(SNAPSHOT_KEY));
  assert.equal(typeof snap.at, 'string');
  assert.equal(snap.values.xxmu_theme, 'dark');
  assert.equal(snap.values.xxmu_start, null);
});

test('中途第 2 个业务字段写入抛错：第 1 个已写字段自动回滚，所有业务键保持恢复前原值', () => {
  const mgr = createBackupManager();
  const initial = {
    xxmu_mytodo: [todo('local1', '本机原有待办', false)],
    xxmu_remind_on: '0',
    xxmu_theme: 'dark',
  };
  // 注册表顺序：xxmu_mytodo 第 1 个业务写（总 write #2），xxmu_remind_on 第 2 个业务写（总 write #3）
  const io = makeIo(initial, { throwOnWrite: new Set([3]) });
  const before = businessSnapshot(io.map);

  const res = mgr.applyImport(backupObj({
    xxmu_mytodo: [todo('remote1', '备份里的待办')],
    xxmu_remind_on: '1',
  }), io);

  assert.equal(res.ok, false);
  assert.equal(res.rolledBack, true);
  assert.equal(res.rollbackFailed, false);
  assert.equal(res.failedField, 'xxmu_remind_on');
  assert.deepEqual(businessSnapshot(io.map), before);
  // 回读校验回滚后原值确实一致
  assert.equal(io.map.get('xxmu_remind_on'), '0');
  assert.deepEqual(JSON.parse(io.map.get('xxmu_mytodo')), initial.xxmu_mytodo);
});

test('中途第 2 个字段写后不生效（回读不一致）同样判定失败并完整回滚', () => {
  const mgr = createBackupManager();
  const initial = {
    xxmu_mytodo: [todo('l1', '本机待办')],
    xxmu_remind_todo: '0',
  };
  const io = makeIo(initial, { noEffectOnWrite: new Set([3]) });
  const before = businessSnapshot(io.map);
  const res = mgr.applyImport(backupObj({ xxmu_mytodo: [todo('b1', '备份待办')], xxmu_remind_todo: '1' }), io);
  assert.equal(res.ok, false);
  assert.equal(res.rolledBack, true);
  assert.equal(res.failedField, 'xxmu_remind_todo');
  assert.deepEqual(businessSnapshot(io.map), before);
});

test('write 返回 false（不抛异常）也视为写失败并触发回滚', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_mytodo: [todo('l', '本机')], xxmu_theme: 'dark' }, { falseOnWrite: new Set([2]) });
  // write #1 是快照，write #2 是第一个业务字段 xxmu_mytodo 返回 false
  const res = mgr.applyImport(backupObj({ xxmu_mytodo: [todo('b', '备份')], xxmu_theme: 'light' }), io);
  assert.equal(res.ok, false);
  assert.equal(res.failedField, 'xxmu_mytodo');
  assert.equal(res.rolledBack, true);
  assert.deepEqual(JSON.parse(io.map.get('xxmu_mytodo')), [todo('l', '本机')]);
  assert.equal(io.map.get('xxmu_theme'), 'dark');
});

test('本机原本不存在某键时，写入失败后回滚把它恢复为“不存在”状态', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_theme: 'dark' }, { throwOnWrite: new Set([3]) });
  // mytodo 原本不存在，写入了它之后第 2 个字段 xxmu_theme 失败 -> mytodo 被 remove
  const res = mgr.applyImport(backupObj({ xxmu_mytodo: [todo('x', '备份新增')], xxmu_theme: 'light' }), io);
  assert.equal(res.ok, false);
  assert.equal(res.rolledBack, true);
  assert.equal(io.map.has('xxmu_mytodo'), false);
  assert.equal(io.map.get('xxmu_theme'), 'dark');
});

test('回滚本身失败时如实返回 rollbackFailed:true 且保留安全快照键，绝不谎报成功', () => {
  const mgr = createBackupManager();
  const initial = {
    xxmu_mytodo: [todo('l1', '本机好待办')],
    xxmu_remind_on: '0',
  };
  // write #1 快照成功，write #2 mytodo 成功；failAfterWrite=2 让后续所有写（含回滚写）全部抛错
  const io = makeIo(initial, { failAfterWrite: 2, throwOnWrite: new Set([3]) });
  const res = mgr.applyImport(backupObj({ xxmu_mytodo: [todo('b1', '备份待办')], xxmu_remind_on: '1' }), io);
  assert.equal(res.ok, false);
  assert.equal(res.rolledBack, false);
  assert.equal(res.rollbackFailed, true);
  assert.equal(io.map.has(SNAPSHOT_KEY), true);
  assert.ok(res.errors.some((e) => e.includes('安全快照') || e.includes('手动恢复')));
});

test('安全快照写入抛错时立即中止恢复，0 个业务键被修改', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_theme: 'dark', xxmu_mytodo: [todo('l', '本机')] }, { throwOnWrite: new Set([1]) });
  const before = businessSnapshot(io.map);
  const res = mgr.applyImport(backupObj({ xxmu_theme: 'light', xxmu_mytodo: [todo('b', '备份')] }), io);
  assert.equal(res.ok, false);
  assert.equal(res.rolledBack, false);
  assert.equal(res.appliedCount, 0);
  assert.deepEqual(businessSnapshot(io.map), before);
  assert.equal(io.map.has(SNAPSHOT_KEY), false);
});

test('安全快照写后未生效（回读校验失败）时同样中止恢复，不碰用户数据', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_theme: 'dark' }, { noEffectOnWrite: new Set([1]) });
  const res = mgr.applyImport(backupObj({ xxmu_theme: 'light' }), io);
  assert.equal(res.ok, false);
  assert.equal(io.map.get('xxmu_theme'), 'dark');
  assert.equal(io.map.has(SNAPSHOT_KEY), false);
});

test('undoLastRestore 完整恢复覆盖过的键、删除本次新增导入的键，二次撤销提示无记录', () => {
  const mgr = createBackupManager();
  const origTodoRaw = JSON.stringify([todo('keep', '恢复前待办')]);
  const io = makeIo({
    xxmu_theme: 'dark',
    xxmu_mytodo: origTodoRaw,
  });
  const r1 = mgr.applyImport(backupObj({
    xxmu_theme: 'light',
    xxmu_remind_todo: '1', // 本机原本没有
    xxmu_kb_ops: [{ type: 'add', name: '新增课程' }], // 本机原本没有
    xxmu_mytodo: [todo('remote', '备份待办')],
  }), io);
  assert.equal(r1.ok, true);
  assert.equal(io.map.has('xxmu_remind_todo'), true);

  const ur = mgr.undoLastRestore(io);
  assert.equal(ur.ok, true);
  assert.equal(ur.rolledBackFields, 4);
  assert.equal(io.map.get('xxmu_theme'), 'dark');
  assert.equal(io.map.get('xxmu_mytodo'), origTodoRaw);
  assert.equal(io.map.has('xxmu_remind_todo'), false);
  assert.equal(io.map.has('xxmu_kb_ops'), false);
  assert.ok(io.calls.removes.includes('xxmu_remind_todo'));

  // 快照保留但标记 consumed，再次撤销拒绝执行
  assert.equal(io.map.has(SNAPSHOT_KEY), true);
  const ur2 = mgr.undoLastRestore(io);
  assert.deepEqual(ur2, { ok: false, rolledBackFields: 0, error: '没有可撤销的恢复记录' });
});

test('没有任何恢复记录时 undoLastRestore 返回指定错误文案', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_theme: 'dark' });
  const r = mgr.undoLastRestore(io);
  assert.equal(r.ok, false);
  assert.equal(r.error, '没有可撤销的恢复记录');
  assert.equal(r.rolledBackFields, 0);
});

test('io 未提供 remove 时，undoLastRestore 用写空串回退“原本不存在”的键且不报错', () => {
  const mgr = createBackupManager();
  const base = makeIo({ xxmu_theme: 'dark' });
  const io = { read: base.read, write: base.write }; // 无 remove
  mgr.applyImport(backupObj({ xxmu_theme: 'light', xxmu_remind_todo: '1' }), io);
  const r = mgr.undoLastRestore(io);
  assert.equal(r.ok, true);
  assert.equal(base.map.get('xxmu_theme'), 'dark');
  assert.equal(base.map.get('xxmu_remind_todo'), '');
});

test('待办默认 keep_local：同 id 保留本机、新 id 追加；连续导入两次结果完全一致（幂等）', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_mytodo: [todo('1', '本机版标题', false)] });
  const b = backupObj({ xxmu_mytodo: [todo('1', '备份版标题', true), todo('2', '备份新条目', false)] });

  mgr.applyImport(b, io);
  const afterFirst = io.map.get('xxmu_mytodo');
  const list1 = JSON.parse(afterFirst);
  assert.equal(list1.length, 2);
  assert.equal(list1.find((x) => x.id === '1').text, '本机版标题');

  mgr.applyImport(b, io);
  assert.equal(io.map.get('xxmu_mytodo'), afterFirst);
  assert.equal(JSON.parse(io.map.get('xxmu_mytodo')).length, 2);
});

test('待办 overwrite：同 id 用备份覆盖、新 id 追加，重复导入同样幂等', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_mytodo: [todo('1', '本机版标题', false), todo('local-only', '仅本机有')] });
  const b = backupObj({ xxmu_mytodo: [todo('1', '备份版标题', true)] });

  mgr.applyImport(b, io, { mergePolicy: 'overwrite' });
  const afterFirst = io.map.get('xxmu_mytodo');
  const list1 = JSON.parse(afterFirst);
  assert.equal(list1.length, 2);
  assert.equal(list1.find((x) => x.id === '1').text, '备份版标题');
  assert.equal(list1.find((x) => x.id === '1').done, true);

  mgr.applyImport(b, io, { mergePolicy: 'overwrite' });
  assert.equal(io.map.get('xxmu_mytodo'), afterFirst);
});

test('缺 id 待办按内容生成确定性 id，重复恢复同一文件不产生重复条目', () => {
  const mgr = createBackupManager();
  const io = makeIo();
  const b = backupObj({ xxmu_mytodo: [{ text: '无 id 待办', done: false }] });
  mgr.applyImport(b, io);
  mgr.applyImport(b, io);
  assert.equal(JSON.parse(io.map.get('xxmu_mytodo')).length, 1);
});

test('专注 log 按日期键幂等合并（keep_local 本机优先、不累加分钟数），重复恢复值不变', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_focus: { settings: { focusMin: 25 }, log: { '2026-12-01': 50 }, running: true, endTime: 123 } });
  const b = backupObj({ xxmu_focus: { settings: { focusMin: 40, restMin: 10 }, log: { '2026-12-01': 25, '2026-12-02': 15 } } });

  mgr.applyImport(b, io);
  const raw1 = io.map.get('xxmu_focus');
  const f1 = JSON.parse(raw1);
  assert.deepEqual(f1.log, { '2026-12-01': 50, '2026-12-02': 15 }); // 不累加成 75
  assert.equal('running' in f1, false);
  assert.equal('endTime' in f1, false);

  mgr.applyImport(b, io);
  assert.equal(io.map.get('xxmu_focus'), raw1);

  mgr.applyImport(b, io, { mergePolicy: 'overwrite' });
  const f2 = JSON.parse(io.map.get('xxmu_focus'));
  assert.equal(f2.log['2026-12-01'], 25);
  mgr.applyImport(b, io, { mergePolicy: 'overwrite' });
  assert.equal(JSON.parse(io.map.get('xxmu_focus')).log['2026-12-01'], 25);
});

test('成绩按 课程+学期 稳定键幂等合并（keep_local 与 overwrite 均不重复）', () => {
  const mgr = createBackupManager();
  const io = makeIo({
    xxmu_grades: { list: [{ name: '生理学', term: '2026-1', score: '80' }] },
  });
  const b = backupObj({
    xxmu_grades: { list: [{ name: '生理学', term: '2026-1', score: '95' }, { name: '生理学', term: '2026-2', score: '90' }] },
  });
  mgr.applyImport(b, io);
  const raw1 = io.map.get('xxmu_grades');
  let list = JSON.parse(raw1).list;
  assert.equal(list.length, 2); // 同学期生理学不重复，下学期生理学新增
  assert.equal(list[0].score, '80'); // keep_local 本机优先
  mgr.applyImport(b, io);
  assert.equal(io.map.get('xxmu_grades'), raw1);

  mgr.applyImport(b, io, { mergePolicy: 'overwrite' });
  list = JSON.parse(io.map.get('xxmu_grades')).list;
  assert.equal(list.length, 2);
  assert.equal(list[0].score, '95');
  mgr.applyImport(b, io, { mergePolicy: 'overwrite' });
  assert.equal(JSON.parse(io.map.get('xxmu_grades')).list.length, 2);
});

test('设置类（开学日、周数、提醒开关与提前量、主题）与 kb_ops 按备份覆盖', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_start: '2026-01-01', xxmu_weeks: '10', xxmu_remind_todo_lead: '0', xxmu_kb_ops: [{ type: 'add', name: '旧课' }] });
  const r = mgr.applyImport(backupObj({
    xxmu_start: '2026-09-01',
    xxmu_weeks: '20',
    xxmu_remind_todo_lead: '3',
    xxmu_kb_ops: [{ type: 'add', name: '新课' }],
  }), io);
  assert.equal(r.ok, true);
  assert.equal(io.map.get('xxmu_start'), '2026-09-01');
  assert.equal(io.map.get('xxmu_weeks'), '20');
  assert.equal(io.map.get('xxmu_remind_todo_lead'), '3');
  assert.deepEqual(JSON.parse(io.map.get('xxmu_kb_ops')), [{ type: 'add', name: '新课' }]);
});

test('成功恢复后按受影响字段发出 TOPICS 事件（todo/schedule/grades/focus/reminders/theme），未受影响的不乱发', () => {
  const bus = createEventBus();
  const mgr = createBackupManager({ bus, clock: () => new Date('2026-12-28T00:00:00Z') });
  const io = makeIo({});
  const fired = [];
  for (const topic of [TOPICS.TODO_CHANGED, TOPICS.SCHEDULE_CHANGED, TOPICS.GRADES_CHANGED, TOPICS.FOCUS_CHANGED, TOPICS.REMINDERS_CHANGED, TOPICS.THEME_CHANGED, TOPICS.SKIN_CHANGED]) {
    bus.on(topic, (payload) => fired.push({ topic, payload }));
  }
  const res = mgr.applyImport(backupObj({
    xxmu_mytodo: [todo('1', '触发事件')],
    xxmu_kb_ops: [{ type: 'add', name: '课' }],
    xxmu_grades: [{ name: '课程', term: 't', score: '90' }],
    xxmu_focus: { settings: {}, log: { '2026-12-01': 10 } },
    xxmu_remind_todo: '1',
    xxmu_theme: 'dark',
  }), io);
  assert.equal(res.ok, true);
  const topics = new Set(fired.map((x) => x.topic));
  for (const t of [TOPICS.TODO_CHANGED, TOPICS.SCHEDULE_CHANGED, TOPICS.GRADES_CHANGED, TOPICS.FOCUS_CHANGED, TOPICS.REMINDERS_CHANGED, TOPICS.THEME_CHANGED]) {
    assert.ok(topics.has(t), '应发出 ' + t);
  }
  assert.equal(topics.has(TOPICS.SKIN_CHANGED), false);
  assert.ok(fired.every((x) => x.payload && x.payload.source === 'restore'));
});

test('clock 注入函数时快照时间戳使用注入时钟', () => {
  const mgr = createBackupManager({ clock: () => new Date('2027-01-02T03:04:05.000Z') });
  const io = makeIo({ xxmu_theme: 'dark' });
  mgr.applyImport(backupObj({ xxmu_theme: 'light' }), io);
  const snap = JSON.parse(io.map.get(SNAPSHOT_KEY));
  assert.equal(snap.at, '2027-01-02T03:04:05.000Z');
});

test('导出 -> 恢复往返 roundtrip：换机空存储导入备份后还原用户数据与设置', () => {
  const mgr = createBackupManager();
  const src = makeIo({
    xxmu_start: '2026-08-31',
    xxmu_weeks: '21',
    xxmu_kb_ops: [{ type: 'stop', name: '体育', weeks: [3] }],
    xxmu_remind_todo: '1',
    xxmu_remind_todo_lead: '2',
    xxmu_mytodo: [todo('r1', '解剖实验报告'), todo('r2', '组胚复习', true)],
    xxmu_focus: { settings: { mode: 'timer' }, log: { '2026-12-20': 40 } },
    xxmu_grades: { list: [{ name: '生理', term: '2026-1', score: '92' }] },
    xxmu_user: '20241111',
    xxmu_water_token: 'NEVER_EXPORT_ME',
  });
  const ex = mgr.buildExport(src, { includeIdentity: true });
  assert.equal(ex.ok, true);

  const dst = makeIo({ xxmu_theme: 'dark' });
  const pv = mgr.previewImport(ex.text, dst);
  assert.equal(pv.ok, true);
  assert.ok(pv.summary.includes('恢复前会自动保存当前数据副本'));
  const ap = mgr.applyImport(ex.text, dst);
  assert.equal(ap.ok, true);
  assert.equal(dst.map.get('xxmu_start'), '2026-08-31');
  assert.equal(dst.map.get('xxmu_weeks'), '21');
  assert.equal(dst.map.get('xxmu_remind_todo'), '1');
  assert.deepEqual(JSON.parse(dst.map.get('xxmu_kb_ops')), JSON.parse(src.map.get('xxmu_kb_ops')));
  assert.equal(JSON.parse(dst.map.get('xxmu_mytodo')).length, 2);
  assert.equal(dst.map.get('xxmu_user'), '20241111');
  assert.equal(dst.map.get('xxmu_water_token'), undefined); // 票据永不跨设备恢复
});

test('previewImport 为纯只读操作：不创建快照、不修改任何本机键', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_mytodo: [todo('a', '本机')] });
  const before = JSON.stringify([...io.map.entries()]);
  const pv = mgr.previewImport(backupObj({ xxmu_mytodo: [todo('b', '备份')] }), io);
  assert.equal(pv.ok, true);
  assert.equal(JSON.stringify([...io.map.entries()]), before);
  assert.equal(io.calls.writes.length, 0);
});

test('连续两次恢复后 undoLastRestore 只回退到上一次恢复前的状态（快照链语义正确）', () => {
  const mgr = createBackupManager();
  const io = makeIo({ xxmu_theme: 'light' });
  assert.equal(mgr.applyImport(backupObj({ xxmu_theme: 'dark', xxmu_remind_todo: '1' }), io).ok, true);
  assert.equal(mgr.applyImport(backupObj({ xxmu_theme: 'blue', xxmu_remind_todo: '0' }), io).ok, true);
  assert.equal(io.map.get('xxmu_theme'), 'blue');

  const u = mgr.undoLastRestore(io);
  assert.equal(u.ok, true);
  assert.equal(io.map.get('xxmu_theme'), 'dark'); // 第一次恢复后的值
  assert.equal(io.map.get('xxmu_remind_todo'), '1');
});

test('非字符串业务字段回读被篡改时按回读不一致处理并回滚到恢复前原值', () => {
  const mgr = createBackupManager();
  const initialTodoRaw = JSON.stringify([todo('orig', '本机原始')]);
  const io = makeIo({ xxmu_mytodo: initialTodoRaw, xxmu_kb_ops: [{ type: 'add', name: '原课' }] }, {
    corruptOnWrite: new Set([2]), // 快照后第 1 个业务字段 xxmu_mytodo 写入时被篡改
  });
  const res = mgr.applyImport(backupObj({ xxmu_mytodo: [todo('evil', '备份待办')] }), io);
  assert.equal(res.ok, false);
  assert.equal(res.rolledBack, true);
  assert.equal(res.failedField, 'xxmu_mytodo');
  assert.equal(io.map.get('xxmu_mytodo'), initialTodoRaw);
});
