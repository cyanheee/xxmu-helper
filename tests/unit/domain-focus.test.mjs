import {assert,test,env} from '../shared-fixtures/domain-env.mjs';
import {createFocusController as create} from '../../web/src/domain/focus.js';
const minute=60000;
test('暂停恢复保留毫秒',()=>{
  const e=env(),s=create(e); s.start(); e.advance(10*minute+3);
  assert.equal(s.pause().remainingMs,15*minute-3);
  e.advance(10*minute);
  assert.equal(create(e).resume().endAtMs,e.clock.nowMs()+15*minute-3);
});
test('轮询不写盘',()=>{
  const e=env(),s=create(e); s.start(); e.advance(500);
  assert.equal(s.tick().remainingMs,25*minute-500);
  assert.equal(e.writes.length,1);
});
test('隔日恢复按原终点记账且只记一次',()=>{
  const e=env(); create(e).start(); e.advance(24*60*minute);
  assert.equal(create(e).recoverFromStorage().phase,'rest');
  assert.deepEqual(create(e).recoverFromStorage().log,{'2026-08-31':25});
});
test('跨午夜结束记次日',()=>{
  const e=env(),s=create(e); e.advance(710*minute); s.start(); e.advance(25*minute);
  assert.deepEqual(s.tick().log,{'2026-09-01':25});
});
test('休息不计专注',()=>{
  const e=env(),s=create(e); s.start(); e.advance(25*minute); s.tick(); s.start(); e.advance(5*minute);
  assert.equal(s.tick().phase,'focus');
  assert.deepEqual(s.tick().log,{'2026-08-31':25});
});
test('正计时排除暂停时长并记账',()=>{
  const e=env(),s=create(e); s.setMode('countup'); s.start(); e.advance(minute); s.pause();
  e.advance(3*minute); s.resume(); e.advance(minute);
  assert.deepEqual(create(e).finishCountUp().log,{'2026-08-31':2});
  assert.equal(s.finishCountUp().ok,false);
});
test('设置保留其他控制器新日志',()=>{
  const e=env(),s=create(e); s.tick(); e.storage.write('focus',{log:{'2026-08-31':30}});
  assert.deepEqual(s.saveSettings({focusMin:15,restMin:3}).log,{'2026-08-31':30});
  assert.equal(s.start().remainingMs,15*minute);
});
for(const action of ['reset','setMode']) test(`${action} 放弃本轮`,()=>{
  const e=env(),s=create(e); s.start(); e.advance(2*minute);
  assert.ok(s[action]('countup').discarded);
  assert.deepEqual(s.tick().log,{});
});
for(const raw of ['{','{"log":{"坏":-1}}']) test(`损坏提示常驻 ${raw}`,()=>{
  const e=env(),s=create(e); e.storage.writeRaw('focus',raw);
  assert.equal(s.tick().status,'corrupt');
  assert.ok(s.saveSettings({focusMin:10}).blockedByCorrupt);
  assert.equal(s.start().status,'corrupt');
  assert.equal(e.storage.readRaw('focus'),raw);
});
