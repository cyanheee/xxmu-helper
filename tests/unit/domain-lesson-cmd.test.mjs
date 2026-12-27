import {assert,test,env,cal,course} from '../shared-fixtures/domain-env.mjs';
import cases from '../shared-fixtures/lesson-ops-cases.json' with {type:'json'};
import {applyOps,previewOps,createLessonStore,previewMigrateV1} from '../../web/src/domain/lesson-cmd.js';
for (const c of cases.cases) test(c.name,()=>{
  const r=applyOps(c.inputCourses,c.ops,cases.calendar);
  assert.equal(r.ok,!c.rejected);
  assert.deepEqual(r.instances.map(x=>`${x.name}:${x.week}:${x.day}:${x.periodStart}-${x.periodEnd}`),c.expectedInstancesSummary);
});
const text='停 甲 | 第2周 | 周一 | 1节';
test('连调后预览停课使用已变更的日期',()=>{
  const s=createLessonStore(env());
  const move='调 甲 | 第2周 | 周一 | 1节 -> 第2周 | 周三 | 4节';
  const p=s.preview(move,[course],cal);
  assert.ok(s.commit(move,[course],cal,p.previewToken).ok);
  assert.deepEqual(s.preview('停 甲 | 周三',[course],cal).dates,['2026-09-09']);
  assert.equal(s.preview(text,[course],cal).appliedCount,0);
});
for (const bad of ['第99周','-1周','第1,99周','第周','0节','']) test(`整批拒收 ${bad}`,()=>{
  const r=previewOps(`${text}\n停 甲 | 周一 | ${bad}`,[course],cal);
  assert.equal(r.ok,false);
  assert.ok(r.error);
});
test('旧调课预览双日期',()=>{
  const p=previewMigrateV1([{type:'move',name:'甲',from:course,to:{...course,day:2}}],[course],cal);
  assert.deepEqual(p.dates,['2026-08-31','2026-09-01','2026-09-07','2026-09-08']);
});
test('预览失效、保存、撤销与事件',()=>{
  const e=env(), s=createLessonStore(e), events=[];
  e.bus.on('schedule:changed',x=>events.push(x));
  const t=s.preview(text,[course],cal).previewToken;
  assert.equal(s.commit(text+' ',[course],cal,t).ok,false);
  assert.ok(s.commit(text,[course],cal,t).ok);
  assert.equal(s.read().ops[0].owner,'A');
  assert.equal(s.commit(text,[course],cal,t).ok,false);
  assert.ok(s.undo(cal).ok);
  assert.equal(events.length,2);
});
test('坏格式保留',()=>{
  const e=env(); e.storage.writeRaw('kb_ops','{}');
  assert.ok(createLessonStore(e).preview(text,[course],cal).blockedByCorrupt);
  assert.equal(e.storage.readRaw('kb_ops'),'{}');
});
