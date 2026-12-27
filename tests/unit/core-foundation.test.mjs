import test from 'node:test';
import assert from 'node:assert/strict';
import { createEventBus, TOPICS } from '../../web/src/core/bus.js';
import { createHostBridge } from '../../web/src/platform/host.js';
import { createStorage } from '../../web/src/platform/storage.js';
import { createSnapshotStore } from '../../web/src/state/snapshot.js';
import { createEpochGuard } from '../../web/src/state/epoch.js';
import { createManualClock } from '../../web/src/core/clock.js';

function makeHostMock() {
  const map = new Map();
  return {
    map,
    getPref(key) {
      if (arguments.length !== 1) throw new Error('Java getPref expects 1 arg');
      return map.get(key) ?? '';
    },
    setPref(key, val) { map.set(key, String(val)); },
    removePref(key) { map.delete(key); return true; },
  };
}

test('EventBus 支持多订阅者且不互相覆盖，异常隔离', () => {
  const bus = createEventBus();
  let a = 0, b = 0;
  bus.on(TOPICS.APP_RESUME, () => { a++; throw new Error('boom'); });
  bus.on(TOPICS.APP_RESUME, () => { b++; });
  bus.emit(TOPICS.APP_RESUME, {});
  assert.equal(a, 1);
  assert.equal(b, 1);
});

test('HostBridge getPref 单参数契约与 setPref 回读验证', () => {
  const mock = makeHostMock();
  const bridge = createHostBridge(mock);
  assert.equal(bridge.setPref('k1', 'hello'), true);
  assert.equal(bridge.getPref('k1', 'fb'), 'hello');
  assert.equal(bridge.getPref('empty', 'fb'), 'fb');
});

test('存储层：损坏 JSON 标记 corrupt 并默认拒写，覆盖前备份 __bak', () => {
  const mock = makeHostMock();
  const storage = createStorage({ bridge: createHostBridge(mock) });
  storage.write('todo', [{ id: 1 }]);
  storage.readRaw('todo');
  // 模拟外部损坏
  mock.map.set('xxmu_todo', '{broken');
  const r = storage.read('todo', []);
  assert.equal(r.status, 'corrupt');
  const w = storage.write('todo', [{ id: 2 }]);
  assert.equal(w.ok, false);
  assert.equal(mock.map.get('xxmu_todo'), '{broken', '坏数据未被静默覆盖');
  const w2 = storage.write('todo', [{ id: 2 }], { force: true });
  assert.equal(w2.ok, true);
  assert.equal(mock.map.get('xxmu_todo__corrupt'), '{broken', '坏原文已隔离备份');
});

test('SnapshotStore：失败只记 lastAttempt，lastGood 永不丢', () => {
  const mock = makeHostMock();
  const clock = createManualClock(1000000);
  const storage = createStorage({ bridge: createHostBridge(mock) });
  const snaps = createSnapshotStore({ storage, clock });
  snaps.commitSuccess('yuketang', [{ id: 'w1' }], { count: 1, term: '2026-2027-1' });
  clock.advance(60000);
  snaps.recordFailure('yuketang', { kind: 'timeout', error: '超时' });
  const rec = snaps.getRecord('yuketang');
  assert.deepEqual(rec.lastGood.data, [{ id: 'w1' }]);
  assert.equal(rec.lastAttempt.ok, false);
  assert.equal(rec.lastAttempt.kind, 'timeout');
});

test('EpochGuard：账号/学期变化后旧请求代次失效', () => {
  const g = createEpochGuard();
  const c1 = g.current();
  g.bump({ account: 'other' });
  assert.equal(g.isCurrent(c1), false);
  assert.equal(g.isCurrent(g.current()), true);
});
