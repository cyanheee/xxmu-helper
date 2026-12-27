import {assert,test,course} from '../shared-fixtures/domain-env.mjs';
import {continuousRuns,buildCourseInstances as build,computeDisplayLayout,mergeSameCourseBlocks} from '../../web/src/domain/course-model.js';
test('去重排序连续段',()=>assert.deepEqual(continuousRuns([4,1,1,2]),[[1,2],[4,4]]));
test('不填空节',()=>assert.deepEqual(build([{...course,periods:[1,3,5],weeks:[1]}]).map(c=>[c.periodStart,c.periodEnd]),[[1,1],[3,3],[5,5]]));
test('单周实例稳定',()=>assert.deepEqual(build([course]),build([{...course,weeks:[2,1]}])));
test('跨周 id 区分',()=>assert.equal(new Set(build([course]).map(c=>c.id)).size,2));
test('相邻同课合并',()=>assert.equal(build([course,{...course,periods:[3]}])[0].periodEnd,3));
for(const field of ['teacher','room','term','courseKey']) test(`区分 ${field}`,()=>assert.equal(build([course,{...course,[field]:'乙'}]).length,4));
test('碰撞复用列且不移动节次',()=>{
  const src=build([[1,2],[2,3],[3,4],[6]].map((periods,i)=>({...course,name:String(i),weeks:[1],periods})));
  const rows=computeDisplayLayout(src);
  assert.deepEqual(rows.map(c=>[c.layoutCol,c.layoutSpan]),[[0,2],[1,2],[0,2],[0,1]]);
  assert.deepEqual(rows.map(c=>c.periodStart),[1,2,3,6]);
  assert.deepEqual(mergeSameCourseBlocks(src),src);
  assert.equal(src[0].layoutCol,undefined);
});
