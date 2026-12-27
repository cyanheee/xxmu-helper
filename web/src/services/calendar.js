import {dateOfLesson} from '../domain/calendar.js';
import {periodsOf,continuousRuns} from '../domain/course-model.js';

export function stableHash(s) {
  let a = 2166136261, b = 5381;
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ s.charCodeAt(i);
  }
  return (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36);
}

export function localMs(value, hour = 0) {
  if (value instanceof Date || typeof value === 'number') return +value;
  const m = /^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?(?:[ T]+(\d{1,2}):(\d\d)(?::(\d\d))?)?$/.exec(String(value).trim());
  if (!m) return NaN;
  const [,y,mo,d,h = hour,min = 0,s = 0] = m;
  const date = new Date(+y,mo-1,+d,+h,+min,+s);
  return date.getMonth() === mo-1 && date.getDate() === +d && +h < 24 && +min < 60 && +s < 60 ? +date : NaN;
}

export function dueTime(x, kind) {
  const time=v=>/^\d{10,13}$/.test(String(v)) ? +v*(+v<1e11?1000:1) : localMs(v,8);
  if (kind === 'course' || kind === 'exam') {
    if(Number.isFinite(x.startMs))return x.startMs;
    const start=time(x.startAt || x.start_ts || x.start);
    if(Number.isFinite(start))return start;
  }
  return x.dueMs!=null ? +x.dueMs : time(x.dueAt || x.end_ts || x.end || x.due || x.startAt || x.start_ts || x.start);
}

export function eventKey(x){
  const id=[x.sourceStableKey,x.externalId,x.key,x.id].find(v=>v!=null && String(v).trim());
  return JSON.stringify([x.source,x.classid??x.meta?.classid,x.type,id??stableHash(JSON.stringify([x.courseKey,x.courseId,x.name,x.title,x.text,x.courseName,x.course,x.teacher,x.room]))]);
}

function period(value){
  const parts=String(value).split(/[~～–—-]/).map(s=>{
    const m=/^([01]?\d|2[0-3]):([0-5]\d)$/.exec(s.trim());
    return m ? +m[1]*60 + +m[2] : s.trim()==='24:00'?1440:NaN;
  });
  return parts.length===2 && parts.every(Number.isFinite) && parts[0]<1440 ? parts:null;
}

// 提醒展开每周，日历可把连续周压成一条重复事件。
export function courseSlots(c,{startDate,times=[]},reasons=[],repeat=false){
  if(Number.isFinite(c.startMs)){
    const start=new Date(c.startMs),end=new Date(c.endMs??c.startMs+60000);
    if(end<=start && end.toDateString()===start.toDateString())end.setDate(end.getDate()+1);
    if(end>start && (!repeat || Number.isFinite(c.endMs)))return [{start,end}];
    reasons.push('课程起止时间无效');return [];
  }
  const weeks=c.week!=null?[c.week]:c.weeks, periods=periodsOf(c),slots=[];
  if(!Array.isArray(weeks)||!weeks.length||!periods.length||!weeks.every(w=>dateOfLesson(startDate,w,c.day))){
    reasons.push('缺少开学日期、星期、周次或节次');return [];
  }
  for(const [a,b] of continuousRuns(periods)){
    const range=Array.from({length:b-a+1},(_,i)=>period((c.times||times)[a+i-1]));
    if(range.includes(null)){reasons.push('读不到作息时间');continue;}
    for(const [from,to] of repeat?continuousRuns(weeks):[...new Set(weeks)].map(w=>[w,w])){
      const day=localMs(dateOfLesson(startDate,from,c.day));
      const start=new Date(day),end=new Date(day);
      start.setHours(0,range[0][0]);end.setHours(0,range[range.length-1][1]);
      if(end<=start)end.setDate(end.getDate()+1);
      const weekday=['MO','TU','WE','TH','FR','SA','SU'][c.day-1];
      slots.push({start,end,rule:to>from?`RRULE:FREQ=WEEKLY;COUNT=${to-from+1};BYDAY=${weekday}`:''});
    }
  }
  return slots;
}

export function tasks(data){
  return [...(data.todosOrHomework||[]),...(data.items||[]),...(data.works||[]),
    ...(data.exams||[]).map(x=>({...x,type:'exam'})),...(data.todos||[]).map(x=>({...x,type:'todo'}))];
}
