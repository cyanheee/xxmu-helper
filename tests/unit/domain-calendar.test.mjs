import {assert,test,env,cal} from '../shared-fixtures/domain-env.mjs';
import {validateCalendar,readCalendar,saveCalendar,weekOfDate,dateOfLesson} from '../../web/src/domain/calendar.js';
for (const [d,w] of [['2026-08-23',-1],['2026-08-30',0],['2026-08-31',1],['2026-09-06',1],['2026-09-07',2],['2026-02-29',null]])
  test(`自然周 ${d}`,()=>assert.equal(weekOfDate(d,cal.startDate,21),w));
test('建议修正学年',()=>assert.equal(validateCalendar({...cal,startDate:'2025-09-01'}).suggestedTermId,'2025-2026-1'));
test('第二学期跨年',()=>assert.ok(validateCalendar({...cal,startDate:'2027-02-01',termId:'2026-2027-2'}).ok));
test('小数周拒写',()=>assert.equal(saveCalendar(env().storage,{...cal,totalWeeks:1.5}).ok,false));
test('确认绑定日期',()=>{
  const {storage}=env();
  assert.equal(readCalendar(storage).value.confirmed,false);
  saveCalendar(storage,{...cal,confirmed:true});
  assert.equal(readCalendar(storage).value.confirmed,true);
  storage.writeRaw('start','2026-09-07');
  assert.equal(readCalendar(storage).value.confirmed,false);
});
test('非周一开学',()=>assert.equal(dateOfLesson('2026-09-01',1,1),'2026-09-07'));
