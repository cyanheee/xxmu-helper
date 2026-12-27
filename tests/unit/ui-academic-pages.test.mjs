import test from 'node:test';
import assert from 'node:assert/strict';
import {checkTerm,weekLabel,snapshot} from '../../web/src/ui/academic/schedule.js';
import {sourceState,classify} from '../../web/src/ui/academic/homework.js';
import {dueLabel,focusTime,history} from '../../web/src/ui/academic/tools.js';
import {gradeRows} from '../../web/src/ui/academic/grades.js';
import {reminderSettings,withLead} from '../../web/src/ui/academic/calendar.js';
import {restoreMessage} from '../../web/src/ui/academic/backup.js';
import {safeUrl} from '../../web/src/ui/academic/ui.js';

const at=+new Date(2026,7,31,10);
test('学期校验、单双周、坏缓存与课程链接',()=>{
  const term={termId:'2026-2027-1',startDate:'2026-08-31',totalWeeks:22};
  assert.ok(checkTerm(term).ok);
  assert.equal(checkTerm({...term,totalWeeks:22.5}).ok,false);
  assert.equal(checkTerm({...term,startDate:'2026-02-30'}).ok,false);
  assert.match(checkTerm({...term,startDate:'2026-09-01'}).error,/2026-08-31/);
  assert.match(weekLabel([3,1,5]),/单周/);
  assert.equal(snapshot({scheduleStore:{getSchedule:()=>({courses:[null,{},42]})}},term).blocks.length,0);
  assert.equal(safeUrl('javascript:alert(1)'),undefined);
  assert.equal(safeUrl('https://example.org'),'https://example.org/');
});
test('开考与交卷时间重新分桶',()=>{
  const x={type:'exam',startAt:at,dueAt:at+1000,_left:100};
  assert.equal(classify(x,at-1).group,'今天');
  assert.equal(classify(x,at).group,'已开考');
  assert.equal(classify(x,at+1000).group,'已过期');
  assert.match(sourceState({loggedIn:true,state:'partial',coverage:{done:8,total:9},nextRetryAt:at/1000+1},at),/8\/9.*退避/);
});
test('待办跨月',()=>assert.equal(dueLabel('2026-09-01',at),'明天'));
test('专注剩余秒向上取整、历史峰值',()=>{
  assert.equal(focusTime({remainingMs:60500}),'01:01');
  assert.match(history({},at).hint,/没有/);
  assert.match(history({'2026-08-30':60},at).hint,/60 分钟 · 8月30日/);
});
test('成绩保留课号并报告坏行',()=>{
  const r=gradeRows([null,{}, {term:'2026-2027-1',name:'示例',code:'01',credit:2,score:90}]);
  assert.equal(r.skipped,2);assert.equal(r.list[0].courseCode,'01');
});
test('仅待办开启且当天提醒',()=>{
  const p=reminderSettings({readRaw:k=>({remind_todo:'1',remind_todo_lead:'0'})[k]});
  assert.ok(p.enabled&&!p.course&&p.todo);assert.equal(p.todoLeadDays,0);
});
test('截止闹钟提前量与关闭',()=>{
  const text='A\r\nBEGIN:VALARM\r\nTRIGGER;RELATED=START:-PT1H\r\nEND:VALARM\r\nB';
  assert.match(withLead(text,20),/PT20M/);assert.equal(withLead(text,0),'A\r\nB');
});
test('恢复优先报告回滚失败',()=>{
  assert.match(restoreMessage({rolledBack:true,rollbackFailed:true}),/回滚失败/);
  assert.match(restoreMessage({rolledBack:true}),/已自动回滚/);
});
