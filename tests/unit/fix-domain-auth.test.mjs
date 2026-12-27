import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {assert,test,env,cal,course} from '../shared-fixtures/domain-env.mjs';
import ext from '../shared-fixtures/lesson-ops-extended.json' with {type:'json'};
import {assessCandidate,parseScheduleHtml as parse} from '../../web/src/domain/schedule-parse.js';
import {dateOfLesson,weekOfDate,saveCalendar,MAX_WEEKS} from '../../web/src/domain/calendar.js';
import {createScheduleStore} from '../../web/src/domain/schedule-store.js';
import {createLessonStore,applyOps} from '../../web/src/domain/lesson-cmd.js';
import {createHomeworkStore,normalizeHomeworkItem} from '../../web/src/domain/homework.js';
import {parseSnapshotTables} from '../../web/src/adapters/zhihuishu.js';
import {parseList} from '../../web/src/adapters/chaoxing.js';
import {createGradesStore,computeGpa,mergeGrades} from '../../web/src/domain/grades.js';
import {createFocusController} from '../../web/src/domain/focus.js';
import {createTodoStore} from '../../web/src/domain/todo.js';
import {createAuthFlow} from '../../web/src/ui/auth-flow.js';

const old=vm.runInNewContext(readFileSync(new URL('../../web/sync.js',import.meta.url),'utf8')+'\n;XXMU',{window:{}});
const block=(detail,name='甲')=>`<div\n style="padding-bottom:5px;clear:both"><font style='font-weight:bolder'>${name}</font><br>${detail}</div>`;
const cell=(body,key='13')=>`<td><div class='div1'\n id="k${key}">${body}</div></td>`;
function compare(html) {
  return [JSON.parse(JSON.stringify(old.normalize(old.parseKb(html)).courses)),parse(html)];
}
test('新旧差分：同格混合单双周、默认单节与两位节次',()=>{
  const [legacy,p]=compare(cell(block('师<br>1-5,7,9-16(双)[3-4]<br>室')+block('师<br>3<br>室','乙')));
  assert.ok(legacy[0].weeks.includes(9));
  assert.deepEqual(p.courses[0].weeks,[1,2,3,4,5,7,10,12,14,16]);
  assert.deepEqual(p.courses.map(c=>c.periods),[[3,4],[3]]);
  for (const key of ['13','110','3']) {
    const [before,after]=compare(cell(block('师<br>3<br>室'),key));
    assert.deepEqual(before.map(c=>c.periods),after.courses.map(c=>c.periods));
    assert.equal(after.courses.length,key==='3'?0:1);
  }
});
for (const [detail,teacher,weeks,room,oldCount] of [
  ['<br>1-2<br>室','',[1,2],'室',1],['1-2<br>室','',[1,2],'室',0],['1-2<br>12','',[12],'',0],
  ['师<br>师2<br>1-2<br>室','师师2',[1,2],'室',1],['师<br>1-2<br>A<br>B','师',[1,2],'AB',1],
  ...['1-16周(双)','1-16(双)周'].map(w=>[`师<br>${w}[3-4]<br>室`,'师',[2,4,6,8,10,12,14,16],'室',1]),
]) test('新旧差分：'+detail,()=>{
  const [before,p]=compare(cell(block(detail)));
  assert.equal(before.length,oldCount);
  assert.ok(assessCandidate(p).canReplace);
  const c=p.courses[0];
  assert.deepEqual([c.teacher,c.weeks,c.room],[teacher,weeks,room]);
  if (detail.includes('[3-4]')) assert.deepEqual(c.periods,[3,4]);
});
test('新旧差分：缺外层闭合、同格掉块与异常缩表均不可覆盖',()=>{
  const b=block('师<br>1<br>室'),html=cell(b);
  const [before,broken]=compare(html.replace('</div></td>','</td>'));
  assert.equal(before.length,0);
  assert.equal(assessCandidate(broken).canReplace,false);
  for (const prev of [parse(cell(b+b)),parse(cell(b)+cell(b,'23')+cell(b,'33'))]) assert.equal(assessCandidate(parse(html),prev).needsConfirm,true);
});
test('任意开学星期统一周一基准，保存强制周一并建议最近日期',()=>{
  for (let i=1;i<=7;i++) {
    const startDate=dateOfLesson(cal.startDate,1,i);
    for(let d=1;d<=7;d++) assert.equal(weekOfDate(dateOfLesson(startDate,2,d),startDate),2);
    const r=saveCalendar(env().storage,{...cal,startDate,totalWeeks:MAX_WEEKS});
    assert.equal(r.ok,i===1);
    if (i>1) assert.equal(r.suggestedMonday,i<=4?cal.startDate:'2026-09-07');
  }
  assert.equal(saveCalendar(env().storage,{...cal,totalWeeks:MAX_WEEKS+1}).ok,false);
});
for (const c of ext.cases) test(c.name,()=>{
  const r=applyOps(c.inputCourses,c.ops,ext.calendar);
  assert.equal(r.ok,!c.rejected);
  assert.deepEqual(r.instances.map(x=>`${x.name}:${x.week}:${x.day}:${x.periodStart}-${x.periodEnd}`),c.expectedInstancesSummary);
});
test('引用别名、重叠槽去重与静态批次拒绝',()=>{
  const input=[{...course,courseRef:'A'},{...course,courseKey:'B'}];
  const move={op:'move',courseId:'A',weeks:[1],periods:[1],to:{weeks:[2],periods:[1]}};
  const r=applyOps(input,[move],cal);
  assert.equal(r.instances.length,4);
  assert.deepEqual(r.instances.filter(x=>x.week===1).map(x=>x.periodStart),[1,2]);
  for(const bad of [{day:-1},{periods:[0]},{weeks:[1.5]},{to:{weeks:[1]}},{to:{weeks:[2],periods:[15]}}]) {
    const res=applyOps(input,[move,{...move,...bad}],cal);
    assert.equal(res.ok,false);
    assert.deepEqual(res.instances,applyOps(input,[],cal).instances);
  }
  for(const date of ['2026-09-31','2026-09-01~','2026-9-1']) assert.equal(applyOps(input,[move,{op:'holiday',date}],cal).ok,false);
});
test('文本假期实际存盘与共享 JSON 相同；损坏原文备份拒写',()=>{
  const e=env(),s=createLessonStore(e),text='假 2026-08-31';
  assert.ok(s.commit(text,[course],cal,s.preview(text,[course],cal).previewToken).ok);
  assert.deepEqual(e.storage.read('kb_ops').value,ext.storageExample);
  e.storage.writeRaw('kb_ops','{坏');
  assert.equal(s.commit(text,[course],cal,'').blockedByCorrupt,true);
  for(const key of ['kb_ops','kb_ops__corrupt']) assert.equal(e.storage.readRaw(key),'{坏');
});
test('混合数组逐项重放，旧停课确认后才生效且绑定当前人和学期',()=>{
  const e=env(),store=createScheduleStore(e),s=createLessonStore(e);
  assert.ok(store.commitSync({courses:[course]},e.ctx).ok);
  e.storage.write('kb_ops',[{v:2,type:'stop',name:'甲',weeks:[2]}, {type:'stop',name:'甲',periods:[2]},
    {name:'甲',from:{weeks:[1],periods:[1]},to:{weeks:[3],periods:[4],day:1}}]);
  assert.deepEqual(store.getSchedule().instances.map(c=>c.week),[1,3]);
  const input=s.read().ops;
  assert.ok(input[1].needsConfirm);
  assert.ok(s.commit(input,[course],cal,s.preview(input,[course],cal).previewToken).ok);
  assert.deepEqual(store.getSchedule().instances.map(c=>c.week),[3]);
  const migrated=s.read().ops.at(-1);
  assert.deepEqual([migrated.owner,migrated.termId],['A',cal.termId]);
  assert.equal(applyOps([course],[migrated],{...cal,owner:'B'}).appliedCount,0);
});
test('原子文件补偿、孤儿版本及未认领外部来源',()=>{
  const e=env(),store=createScheduleStore(e);
  e.host.saveScheduleAtomic=e.host.saveCachedSchedule;
  const first=store.commitSync({courses:[course]},e.ctx),original=e.host.cachedSchedule();
  assert.ok(first.data._rev);
  assert.equal(e.snaps.getRecord(`schedule:${JSON.stringify(['A',cal.termId])}`).lastGood.meta.revId,first.data._rev);
  e.snaps.commitSuccess=()=>({ok:false});
  assert.ok(store.commitSync({courses:[{...course,name:'乙'}]},e.ctx).rolledBack);
  assert.equal(e.host.cachedSchedule(),original);
  e.host.saveScheduleAtomic(JSON.stringify({...first.data,_rev:'孤儿',committedAt:2e12,courses:[{...course,name:'乙'}]}));
  e.host.externalSchedule=()=>JSON.stringify({courses:[course],committedAt:3e12});
  assert.equal(store.getSchedule().data._rev,first.data._rev);
  assert.ok(store.selectSource('external').ok);
  assert.equal(store.getSchedule().id,'external');
});
test('真实适配器直通、秒和毫秒、班级及考试分片保留',()=>{
  const e=env(),s=createHomeworkStore(e);
  const z=parseSnapshotTables({rows:[['课程','作业','截止时间'],['甲','练习','2026-09-01 12:00']]});
  assert.ok(s.commitSource('z',z.works,z).ok);
  assert.equal(s.getAggregated().items[0].dueAt,+new Date(2026,8,1,12));
  const works=(classid,name)=>parseList(`<li><a workid="1">${name}</a> 2026-09-02 12:00</li>`,{classid,courseId:'A',name:'甲'});
  const exam={courseId:'A',classid:'1',type:'exam',name:'考试',start:1800000000,externalId:''};
  const n=normalizeHomeworkItem(exam,'c');
  assert.equal(n.startAt,1800000000000);
  assert.equal(n.key,normalizeHomeworkItem({...exam,start:n.startAt},'c').key);
  assert.ok(s.commitSource('c',[...works('1','旧'),...works('2','保留'),exam]).ok);
  for(const coverage of [0.5,{done:1,total:2},1]) {
    assert.ok(s.commitSource('c',works('1','新'),{coverage}).ok);
    assert.deepEqual(s.getAggregated().items.filter(x=>x.source==='c').map(x=>x.title).sort(),['保留','新','考试']);
  }
  assert.ok(s.importLegacySnapshot('c',{works:[{name:'导入',due:1800000000}],exams:[],synced_at:1700000000}).ok);
  assert.equal(e.snaps.getRecord('homework:"":source:c').lastGood.committedAt,1700000000000);
  assert.equal(s.getAggregated().items.length,5);
});
test('跨班同作业编号独立，明确覆盖的空分片只清本班',()=>{
  const s=createHomeworkStore(env());
  const items=['1','2'].map(classid=>({name:'练习',courseId:'A',classid,type:'work',externalId:'1'}));
  assert.ok(s.commitSource('c',items).ok);
  assert.equal(s.getAggregated().items.length,2);
  assert.ok(s.commitSource('c',[],{coveredShards:[items[0]],coverage:0.5}).ok);
  assert.deepEqual(s.getAggregated().items.map(x=>x.classid),['2']);
});
test('同名异码成绩幂等与加权绩点',()=>{
  const rows=['A','B'].map((code,i)=>({code,termKey:cal.termId,name:'甲',credit:2,score:70+i*20}));
  const first=mergeGrades([],rows);
  assert.equal(first.list.length,2);
  assert.equal(computeGpa(first.list).gpa,3);
  assert.deepEqual(mergeGrades(first.list,rows).changes,[]);
});
test('真实换号、拒绝、切回与明确复制，旧仓库引用同样隔离',()=>{
  const e=env(),a='20990000001',b='20990000002';
  e.account.setUser(a);
  const auth=createAuthFlow({...e,httpJson:async()=>({ok:false})});
  const todo=createTodoStore(e),grades=createGradesStore(e),focus=createFocusController(e);
  e.storage.write('mytodo',[{text:'旧待办'}]);
  assert.equal(todo.list().todos.length,1);
  grades.merge([{name:'甲',score:90,credit:2}]);
  focus.start();
  const counts=()=>[todo.list().todos.length,grades.load().list.length,focus.tick().status];
  const original=counts();
  assert.deepEqual(original.slice(0,2),[1,1]);
  assert.notEqual(original[2],'idle');
  assert.ok(auth.reRegister({newId:b}).ok);
  assert.deepEqual(counts(),[0,0,'idle']);
  auth.resolvePersonalDataReview({adopt:false});
  assert.equal(createTodoStore(e).list().todos.length,0);
  auth.reRegister({newId:a});
  assert.deepEqual(counts(),original);
  auth.reRegister({newId:b});
  assert.ok(auth.resolvePersonalDataReview({adopt:true}).ok);
  assert.deepEqual(counts(),original);
});
