import {assert,test,env} from '../shared-fixtures/domain-env.mjs';
import {createHomeworkStore,normalizeHomework} from '../../web/src/domain/homework.js';
const a={externalId:'1',courseName:'甲',title:'期中',type:'exam',dueAt:1000000};
test('无 ID 唯一旧记录缺截止保留提醒',()=>{
  const s=createHomeworkStore(env()), row={...a,externalId:null};
  s.commitSource('A',[row]); s.commitSource('A',[{...row,dueAt:null}]);
  assert.equal(s.getAggregated().items[0].dueAt,a.dueAt);
});
test('空结果须确认才会清空',()=>{
  const s=createHomeworkStore(env()); s.commitSource('A',[a]);
  assert.equal(s.commitSource('A',[]).ok,false);
  assert.equal(s.getAggregated().items.length,1);
  assert.ok(s.commitSource('A',[],{authoritativeEmpty:true}).ok);
  assert.equal(s.getAggregated().items.length,0);
});
test('同来源不同 ID 独立',()=>{
  const s=createHomeworkStore(env()); s.commitSource('A',[a,{...a,externalId:'2'}]);
  assert.deepEqual(s.getAggregated().items.map(x=>x.key),['A|1|exam','A|2|exam']);
});
for(const [patch,linked] of [[{dueAt:1600000},true],[{dueAt:1600001},false],[{courseName:'乙'},false],[{dueAt:null},false],[{title:'期末'},false],[{courseName:' 甲 '},true]])
  test(`跨源关联 ${JSON.stringify(patch)}`,()=>{
    const s=createHomeworkStore(env()); s.commitSource('A',[a]); s.commitSource('B',[{...a,...patch}]);
    const rows=s.getAggregated().items;
    assert.equal(rows.length,2);
    assert.equal(!!rows[0].groupId,linked);
    assert.equal(rows[0].groupId,rows[1].groupId);
  });
for(const [status,kind] of [['已过期','overdue'],['已提交','done'],['未交','pending'],['','unknown']]) test(`状态 ${kind}`,()=>{
  const row=normalizeHomework({...a,status},'A');
  assert.equal(row.statusKind,kind);
  assert.equal(row.done,kind==='done');
});
test('缺失截止保留，延期留痕，旧观察无法回滚',()=>{
  const s=createHomeworkStore(env()); s.commitSource('A',[a]); s.commitSource('A',[{...a,dueAt:null}]);
  assert.equal(s.getAggregated().items[0].dueAt,a.dueAt);
  s.commitSource('A',[{...a,dueAt:2000000,updatedAt:2}]); s.commitSource('A',[{...a,updatedAt:1}]);
  const row=s.getAggregated().items[0];
  assert.equal(row.dueAt,2000000); assert.equal(row.previousDueAt,a.dueAt);
});
test('手工修正与远端差异可撤销',()=>{
  const s=createHomeworkStore(env()); s.commitSource('A',[a]); s.setOverride('A|1|exam',{statusKind:'done'});
  s.commitSource('A',[{...a,status:'未交'}]);
  assert.equal(s.getAggregated().conflicts[0].remote,'pending');
  assert.ok(s.getAggregated().items[0].done);
  s.setOverride('A|1|exam',null);
  assert.equal(s.getAggregated().items[0].done,false);
});
test('降级及网络失败后重建仓库仍能读到旧提醒',()=>{
  const e=env(),s=createHomeworkStore(e); s.commitSource('A',[a]); s.commitSource('A',[],{coverage:0.5});
  assert.ok(s.getAggregated().items[0].stale);
  s.recordFailure('A',{kind:'network'});
  const r=createHomeworkStore(e).getAggregated();
  assert.equal(r.attempts[0].lastAttempt.kind,'network'); assert.equal(r.items[0].dueAt,a.dueAt);
});
test('损坏快照提供读取错误',()=>{
  const e=env(),s=createHomeworkStore(e); s.commitSource('A',[a]);
  e.prefs.set([...e.prefs.keys()].find(k=>k.startsWith('xxmu_snap:')),'{');
  assert.match(s.getAggregated().readError,/损坏/);
});
