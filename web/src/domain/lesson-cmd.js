import { TOPICS } from '../core/bus.js';
import { stableHash } from '../core/util.js';
import { dateOfLesson, validIndex, weekOfDate, MAX_WEEKS, strictDate } from './calendar.js';
import { buildCourseInstances, mergeSameCourseBlocks, periodsOf, validList, MAX_PERIODS } from './course-model.js';
import { parseRange } from './schedule-parse.js';

const clean = s => typeof s === 'string' ? s.replace(/&(?:ensp|nbsp);/g,' ').replace(/\s+/g,' ').trim() : '';
const fail = error => { throw new Error(error); };
const minutes = s => {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(s.trim());
  return m ? +m[1]*60 + +m[2] : NaN;
};

function scan(fields, cal, allowRoom) {
  const out = {};
  for (const s of fields) {
    let key, value;
    if (/^周[一二三四五六日天]$/.test(s)) {
      key='day'; value=Math.min(7,' 一二三四五六日天'.indexOf(s[1]));
    } else if (/周$/.test(s)) {
      key='weeks'; value=parseRange(s.replace(/^第/,'').slice(0,-1),cal.totalWeeks);
    } else if (/节$/.test(s)) {
      key='periods'; value=parseRange(s.replace(/^第/,'').slice(0,-1),MAX_PERIODS);
    } else if (s.includes(':')) {
      const t = minutes(s);
      const i = (cal.times || []).findIndex(range => {
        const [a,b] = String(range).split(/[~～—-]/).map(minutes);
        return a<=t && t<=b;
      });
      key='periods'; value=[i+1];
    } else if (allowRoom && s && !/^[第周-]/.test(s)) { key='room'; value=s; }
    else fail('请核对周次、星期或节次');
    if (key in out) fail('范围重复，请只填一次');
    out[key]=value;
  }
  return out;
}

function parseLine(line, cal) {
  const [left,right,...extra] = line.slice(1).split('->');
  const [name,...args] = left.trim().split(/\s*\|\s*/);
  if (!name || extra.length || (right!==undefined) !== (line[0]==='调')) fail('请核对课名与调课箭头');
  switch (line[0]) {
    case '假':
      if (args.length>1) fail('假期只能附一个说明');
      return {op:'holiday',dates:name,name:args[0] || '假期'};
    case '+': case '＋': return {op:'add',name,...scan(args,cal,true)};
    case '停': return {op:'stop',name,...scan(args,cal,false)};
    case '调': return {op:'move',name,...scan(args,cal,false),to:scan(right.trim().split(/\s*\|\s*/),cal,true)};
    default: fail('无法识别指令，请使用加号、停、调或假');
  }
}

function checkRange(q, cal, partial=false) {
  if (!q || (q.weeks==null && q.day==null && q.periods==null)) fail('请写明要调整的范围');
  if ((!partial || q.weeks!=null) && !validList(q.weeks,cal.totalWeeks)) fail(`周次应在 1 至 ${cal.totalWeeks} 之间`);
  if ((!partial || q.day!=null) && !validIndex(q.day,7)) fail('星期无效');
  if ((!partial || q.periods!=null) && !validList(q.periods,MAX_PERIODS)) fail('节次无效，或钟点对不上作息');
}

function normalize(raw, cal) {
  if (!validIndex(cal.totalWeeks,MAX_WEEKS) || !strictDate(cal.startDate)) fail('请先确认开学日与学期周数');
  const op = raw.op ?? raw.type;
  const q = {...raw,...raw.from,op};
  if (op==='holiday') {
    if (q.day!=null || q.periods!=null) fail('单日假请写具体日期');
    const dates = q.date ?? q.dates;
    if (dates!=null) {
      const m = /^(\d{4}-\d\d-\d\d)(?:\s*[~～至到-]\s*(\d{4}-\d\d-\d\d))?$/.exec(dates);
      if (!m || m[2]<m[1] || ![m[1],m[2]||m[1]].every(d => validIndex(weekOfDate(d,cal.startDate),cal.totalWeeks))) fail('假期日期不在本学期内');
      q.dateStart=m[1]; q.dateEnd=m[2] || m[1];
    } else if (!validList(q.weeks,cal.totalWeeks)) fail('假期周次无效');
    return q;
  }
  if (!['add','stop','move'].includes(op)) fail('指令类型无效');
  q.name=clean(q.match?.name ?? q.name);
  if (!q.name && (op==='add' || !clean(q.courseRef))) fail('课名不能为空');
  if (op==='stop' && raw.type==='stop' && !raw.op && q.day===0) delete q.day;
  checkRange(q,cal,op==='stop');
  if (op==='move') {
    checkRange(q.to,cal);
    if (q.weeks.length!==q.to.weeks.length) fail('调入和调出周数不同，请分开填写');
  }
  return q;
}

function matches(c,q,date) {
  if (q.op==='holiday') return q.dateStart ? date>=q.dateStart && date<=q.dateEnd : q.weeks.includes(c.week);
  return (!q.name || clean(c.name)===q.name) && (!q.courseRef || c.courseKey===q.courseRef)
    && (!q.day || q.day===c.day) && (!q.weeks || q.weeks.includes(c.week))
    && ['room','teacher'].every(k => q.match?.[k]==null || clean(c[k])===clean(q.match[k]));
}

const belongs = (x,cal) => (!x.term || x.term===cal.termId) && (!x.termId || x.termId===cal.termId) && (!x.owner || x.owner===cal.owner);
export function applyOps(courses, ops, cal) {
  const initial = buildCourseInstances(courses.filter(c => c && belongs(c,cal)).map(c => ({...c,term:cal.termId})));
  let instances=initial, appliedCount=0;
  const changes=[], warnings=[], dates=new Set();
  const date = c => dateOfLesson(cal.startDate,c.week,c.day);
  try {
    const batch = (ops.v===2 ? ops.ops : ops).filter(o => belongs(o,cal)).map(o => normalize(o,cal));
    for (const q of batch) {
      const next=[], removed=[], added=[];
      if (q.op==='add') {
        added.push(...buildCourseInstances([{...q,term:cal.termId}]));
        next.push(...instances);
      } else for (const c of instances) {
        if (!matches(c,q,date(c))) { next.push(c); continue; }
        const periods=periodsOf(c), hit=periods.filter(p => !q.periods || q.periods.includes(p));
        if (!hit.length) { next.push(c); continue; }
        removed.push({...c,periods:hit});
        const keep=periods.filter(p => !hit.includes(p));
        if (keep.length) next.push({...c,periods:keep});
        if (q.op==='move') {
          const t=q.to;
          const target = q.periods.length===t.periods.length ? hit.map(p => t.periods[q.periods.indexOf(p)]) : t.periods;
          added.push({...c,week:t.weeks[q.weeks.indexOf(c.week)],day:t.day,periods:target,room:t.room || c.room});
        }
      }
      if (!removed.length && !added.length) { warnings.push(`${q.name || '假期'}：没有匹配的课程`); continue; }
      for (const c of removed.concat(added)) dates.add(date(c));
      changes.push({op:q.op,removed:mergeSameCourseBlocks(removed),added:mergeSameCourseBlocks(added)});
      instances=mergeSameCourseBlocks(next.concat(added));
      appliedCount++;
    }
    return {ok:true,instances,appliedCount,warnings,changes,dates:[...dates].sort(),ops:batch};
  } catch (e) {
    return {ok:false,instances:initial,appliedCount:0,warnings:[e.message],error:e.message,changes:[],dates:[]};
  }
}

export function previewOps(input,courses,cal) {
  try {
    const ops = typeof input==='string' ? input.split(/\r?\n/).map(s=>s.trim())
      .filter(s=>s && !/^(#|\/\/|河医大助手课表指令 v[12]$)/.test(s)).map(s=>parseLine(s,cal))
      : Array.isArray(input) ? input : [input];
    if (!ops.length || ops.some(o=>!o || !belongs(o,cal))) fail('请确认指令及其所属账号、学期');
    const result=applyOps(courses,ops,cal);
    if (result.ok) result.previewToken=stableHash(JSON.stringify([input,courses,cal]));
    return result;
  } catch (e) { return {ok:false,error:e.message,warnings:[e.message]}; }
}
export const previewMigrateV1 = previewOps;

export function readOps(storage) {
  const r=storage.read('kb_ops',{v:2,ops:[]},v => {
    const ops=Array.isArray(v) ? v : v?.v===2 && v.ops;
    return Array.isArray(ops) && ops.every(o=>o && ['stop','move','add','holiday'].includes(o.op || o.type));
  });
  return {...r,v:Array.isArray(r.value)?1:2,ops:Array.isArray(r.value)?r.value:r.value.ops};
}

export function createLessonStore({storage,bus}) {
  const read=()=>readOps(storage);
  function save(ops) {
    const w=storage.write('kb_ops',{v:2,ops});
    if (w.ok) bus.emit(TOPICS.SCHEDULE_CHANGED,{ops});
    return w;
  }
  function preview(input,courses,cal) {
    const r=read();
    if (r.status==='corrupt') return {ok:false,blockedByCorrupt:true};
    // 以原始课表为输入，先回放当前账号本学期已确认的指令。
    let effective=courses;
    if (r.v===2 && r.ops.length) {
      const prior=applyOps(courses,r.ops,cal);
      if (!prior.ok) return prior;
      effective=prior.instances.map(c=>({...c,weeks:[c.week]}));
    }
    const p=previewOps(input,effective,cal);
    if (p.ok) p.previewToken=stableHash(p.previewToken+r.raw);
    return p;
  }
  function commit(input,courses,cal,token) {
    const p=preview(input,courses,cal);
    if (!p.ok) return p;
    if (!cal.owner || !cal.termId || token!==p.previewToken) return {ok:false,error:'请确认账号与学期，并重新预览'};
    const old=read();
    if (old.v===1 && JSON.stringify(input)!==JSON.stringify(old.ops)) return {ok:false,error:'请先预览并确认旧指令归属'};
    const scoped=p.ops.map(o=>({...o,owner:cal.owner,term:cal.termId}));
    return save(old.v===1 ? scoped : old.ops.concat(scoped));
  }
  function undo(cal,all=false) {
    const r=read();
    if (r.status==='corrupt' || r.v===1) return {ok:false,error:'请先检查旧指令'};
    const matched=r.ops.filter(o=>belongs(o,cal));
    if (!matched.length) return {ok:false,error:'没有可撤销的指令'};
    return save(r.ops.filter(o=>all ? !belongs(o,cal) : o!==matched[matched.length-1]));
  }
  return {read,preview,commit,undo,clear:cal=>undo(cal,true)};
}
