import {assert,test,env} from '../shared-fixtures/domain-env.mjs';
import {createGradesStore,mergeGrades,computeGpa,targetGpa} from '../../web/src/domain/grades.js';
const a={name:'甲',term:'',credit:2,score:90}, b={name:'乙',credit:1,score:60};
test('同分复核可恢复可信度',()=>assert.equal(computeGpa(mergeGrades([{...a,trusted:false}],[a]).list).gpa,4));
test('旧包装空学期连续导入两次条数和绩点不变',()=>{
  const e=env(),s=createGradesStore(e); e.storage.write('grades',{list:[a]});
  const batch=[{...a,term:'未分学期'},b];
  assert.equal(s.merge(batch).list.length,2);
  const first=s.load();
  assert.equal(first.stat.gpa,3);
  assert.equal(s.merge(batch).changes.length,0);
  assert.deepEqual(s.load(),first);
});
for(const prop of ['term','attempt','batch','courseCode']) test(`保留不同 ${prop}`,()=>assert.equal(mergeGrades([a],[{...a,[prop]:'2'}]).list.length,2));
test('同课程代码改名仍匹配',()=>assert.equal(mergeGrades([{...a,courseCode:'1'}],[{...b,courseCode:'1'}]).changes[0].before.score,90));
for(const patch of [{score:101},{score:'缺考'},{score:70,priority:0},{score:80,trusted:false}]) test(`拒绝 ${JSON.stringify(patch)}`,()=>{
  const r=mergeGrades([a],[{...a,...patch}]);
  assert.equal(r.list[0].score,90);
  assert.equal(r.conflicts.length,1);
});
test('等级独立统计，选择映射后计入',()=>{
  const rows=[a,{...b,score:'良好'}];
  assert.equal(computeGpa(rows).levels.良好,1);
  assert.equal(computeGpa(rows).gpa,4);
  assert.equal(computeGpa(rows,{良好:60}).gpa,3);
});
test('目标不可达',()=>assert.deepEqual(targetGpa(computeGpa([b]),4,1),{required:7,possible:false,averageScore:120}));
test('损坏成绩不写',()=>{
  const e=env(); e.storage.writeRaw('grades','{');
  assert.ok(createGradesStore(e).merge([a]).blockedByCorrupt);
  assert.equal(e.storage.readRaw('grades'),'{');
});
