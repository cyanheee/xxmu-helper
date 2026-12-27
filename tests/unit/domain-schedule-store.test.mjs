import {assert,test,env,course} from '../shared-fixtures/domain-env.mjs';
import {createScheduleStore} from '../../web/src/domain/schedule-store.js';
const good={courses:[course]};
test('同学期新页面未带作息，保留已知值',()=>{
  const e=setup(),times=['08:00~08:45'];
  assert.ok(e.commit({...good,times}).ok);
  assert.deepEqual(e.commit({...good,times:[]}).data.times,times);
});
function setup() {
  const e=env(), store=createScheduleStore(e), events=[];
  e.bus.on('schedule:changed',x=>events.push(x));
  return {...e,...store,events,commit:(p=good)=>store.commitSync(p,e.ctx)};
}
test('回读后认证并通知',()=>{
  const e=setup();
  assert.ok(e.commit().ok);
  assert.equal(e.account.get().status,'verified');
  assert.equal(e.events.length,1);
  assert.equal(e.getSchedule().lastAttempt.ok,true);
  assert.equal(e.storage.readRaw('kb_ok'),String(e.clock.nowMs()));
});
test('原子桥优先且拒写不降级',()=>{
  const e=setup();
  e.host.saveScheduleAtomic=()=>false;
  assert.equal(e.commit().ok,false);
  assert.equal(e.host.cachedSchedule(),'');
  assert.equal(e.storage.readRaw('kb_ok'),null);
  assert.equal(e.events.length,0);
});
test('旧桥假成功',()=>{
  const e=setup(); e.host.saveCachedSchedule=()=>true;
  assert.equal(e.commit().ok,false);
  assert.equal(e.account.get().status,'pending');
});
test('切换账号后旧异步结果被拒',async()=>{
  const e=setup(), pending=Promise.resolve(good).then(e.commit);
  e.account.setUser('B');
  assert.equal((await pending).kind,'stale');
  assert.equal(e.writes.length,0);
});
test('相同账号代次过期',()=>{
  const e=setup(); e.account.epoch.bump();
  assert.equal(e.commit().kind,'stale');
});
test('拒绝错误学期',()=>assert.equal(setup().commit({...good,term:'2025-2026-1'}).kind,'stale'));
test('拒绝解析失败并保留文件与快照',()=>{
  const e=setup(); e.commit(); const json=e.host.cachedSchedule();
  assert.equal(e.commit({courses:[]}).ok,false);
  assert.equal(e.host.cachedSchedule(),json);
  e.host.cachedSchedule=()=>'';
  assert.equal(e.getEffectiveWeek(2).length,1);
  assert.equal(e.getSchedule().lastAttempt.ok,false);
});
for (const [owner,delta,id] of [['A',-1,'internal'],['B',1,'internal'],['A',1,'external']]) test(`来源 ${owner} ${delta}`,()=>{
  const e=setup(); e.commit();
  e.host.externalSchedule=()=>JSON.stringify({...good,owner,synced_at:e.clock.nowMs()/1000+delta});
  assert.equal(e.getSchedule().id,id);
  assert.ok(e.selectSource('internal').ok);
  assert.equal(e.getSchedule().id,'internal');
});
test('课表与改课仓库联动',()=>{
  const e=setup(); e.commit();
  e.storage.write('kb_ops',{v:2,ops:[{owner:'A',term:e.ctx.term,op:'stop',name:'甲',weeks:[1]}]});
  assert.equal(e.getEffectiveWeek(1).length,0);
  assert.equal(e.getEffectiveWeek(2).length,1);
});
