import {assert,test,course} from '../shared-fixtures/domain-env.mjs';
import {parseScheduleHtml as parse,decodeKbBytes,assessCandidate,parseWeeks} from '../../web/src/domain/schedule-parse.js';
const block=w=>`<div style="clear:both;padding-bottom:5px"><font style="font-weight:bolder">甲</font><br/>乙<br>${w}<br>丙</div>`;
const cell=(day,body='')=>`<td><div id = 'k${day}1' data-x="x"\n class="extra div1">${body}</div></td>`;
for(const [raw,expected] of [['1-8周(单)[1,2]',[1,3,5,7]],['1-8周（双）',[2,4,6,8]],['1，3、5[1-2]',[1,3,5]],['1-5,7,9-16(双)',[1,2,3,4,5,7,10,12,14,16]],['单周',[1,3,5,7,9,11,13,15]],['双周',[2,4,6,8,10,12,14,16]],['1,99',[]],['3-1',[]],['-1',[]]])
  test(raw,()=>assert.deepEqual(parseWeeks(raw,1,16).weeks,expected));
test('多课及作息',()=>{
  const r=parse(`<tr><td>08:00-08:45</td>${cell(3,block('1[2,4]')+block('2'))}</tr>`);
  assert.deepEqual(r.times,['08:00~08:45']);
  assert.equal(r.stats.courseCount,2);
  assert.deepEqual(r.courses.map(c=>[c.day,c.periodStart,c.teacher,c.room]),[[3,2,'乙','丙'],[3,4,'乙','丙'],[3,1,'乙','丙']]);
  assert.ok(assessCandidate(r).canReplace);
});
test('混合坏周次不可覆盖',()=>{
  const p=parse(cell(1,block('坏')+block('3')));
  assert.equal(p.invalidCourses.length,1);
  assert.equal(p.stats.badWeeks[0].courseName,'甲');
  assert.equal(assessCandidate(p,{courses:[course]}).canReplace,false);
});
test('登录页拒绝',()=>assert.equal(assessCandidate(parse('<form/>')).canReplace,false));
test('残缺空表拒绝',()=>assert.equal(assessCandidate(parse(`<table>${cell(1)}</table>`)).canReplace,false));
test('完整空表',()=>assert.ok(assessCandidate(parse(`<table><tr>${Array.from({length:7},(_,i)=>cell(i+1)).join('')}</tr></table>`)).canReplace));
test('GBK 字节映射',()=>assert.equal(decodeKbBytes('\xd6\xd0'),'中'));
test('UTF8 优先',()=>assert.equal(decodeKbBytes(new TextEncoder().encode('课程')),'课程'));
