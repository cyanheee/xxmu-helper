import { TOPICS } from '../core/bus.js';
import { systemClock } from '../core/clock.js';
import { readCalendar } from './calendar.js';
import { assessCandidate } from './schedule-parse.js';
import { applyOps, readOps } from './lesson-cmd.js';
import { periodsOf } from './course-model.js';

const domain = ctx => `schedule:${JSON.stringify([ctx.account,ctx.term])}`;
const matches = (s,ctx) => s && [s.user,s.owner].every(v=>!v || v===ctx.account)
  && [s.term,s.termId].every(v=>!v || v===ctx.term);
const timestamp = s => Number(s.committedAt ?? s.synced_at*1000) || 0;

export function createScheduleStore({storage,bridge=storage.bridge,snaps,account,epoch=account.epoch,bus,clock=systemClock}) {
  let selected=null;
  function current(ctx) {
    return !!ctx?.term && !!ctx.account && epoch.isCurrent(ctx) && account.get().user===ctx.account;
  }
  function getSchedule() {
    const ctx=epoch.current(), calendar=readCalendar(storage);
    const sources=[], warnings=[];
    if (!current(ctx) || !calendar.ok || calendar.value.termId!==ctx.term) return {sources,warnings:['请先确认账号和学期']};
    const record=snaps.getRecord(domain(ctx));
    if (record.corruptRaw) warnings.push('课表快照损坏');
    function file(name) {
      if (!bridge.has(name)) return null;
      const r=bridge.call(name);
      if (r.ok && !r.value) return null;
      try {
        if (!r.ok || r.value.length>4000000) throw new Error();
        return JSON.parse(r.value);
      } catch { warnings.push('课表文件读取失败'); return null; }
    }
    const valid=s=>matches(s,ctx) && assessCandidate(s,null,calendar.value.totalWeeks).canReplace;
    const internal=[record.lastGood?.data,file('cachedSchedule')].filter(s=>valid(s) && (s.owner || s.user) && (s.term || s.termId))
      .sort((a,b)=>timestamp(b)-timestamp(a))[0];
    if (internal) sources.push({id:'internal',sourceLabel:'教务同步',data:internal});
    const external=file('externalSchedule');
    if (valid(external) && Number.isFinite(timestamp(external)) && (!internal || timestamp(external)>timestamp(internal))) sources.unshift({id:'external',sourceLabel:'外部导入',data:external});
    const active=sources.find(s=>selected?.scope===domain(ctx) && selected.id===s.id) || sources[0];
    const r=readOps(storage);
    if (r.status==='corrupt') warnings.push('改课记录损坏，请检查原文');
    if (r.v===1 && r.ops.length) warnings.push('请先预览旧改课记录并确认所属账号和学期');
    const cal={...calendar.value,owner:ctx.account};
    const effective=applyOps(active?.data.courses || [],r.v===2 ? r.ops : [],cal);
    return {...active,sources,instances:effective.instances,warnings:warnings.concat(effective.warnings),lastAttempt:record.lastAttempt};
  }

  function selectSource(id) {
    if (!getSchedule().sources.some(s=>s.id===id)) return {ok:false,error:'该来源已不可用'};
    selected={scope:domain(epoch.current()),id};
    bus.emit(TOPICS.SCHEDULE_CHANGED,{source:id});
    return {ok:true};
  }

  function persist(json) {
    if (bridge.has('saveScheduleAtomic')) return bridge.call('saveScheduleAtomic',json).value===true;
    const old=bridge.call('cachedSchedule');
    if (!old.ok) return false;
    const saved=bridge.call('saveCachedSchedule',json);
    if (saved.ok && saved.value!==false && bridge.call('cachedSchedule').value===json) return true;
    if (old.value) bridge.call('saveCachedSchedule',old.value);
    return false;
  }

  function commitSync(parsed,ctx) {
    const cal=readCalendar(storage);
    const stale={ok:false,kind:'stale',error:'账号或学期已变更'};
    if (!current(ctx) || !cal.ok || cal.value.termId!==ctx.term || !matches(parsed,ctx)) return stale;
    const key=domain(ctx);
    function failure(kind,error) {
      snaps.recordFailure(key,{kind,error});
      return {ok:false,kind,error};
    }
    const prev=getSchedule().sources.find(s=>s.id==='internal')?.data;
    const verdict=assessCandidate(parsed,prev,cal.value.totalWeeks);
    if (!verdict.canReplace) return failure('structure',verdict.reason);
    const committedAt=clock.nowMs();
    const data={...parsed,owner:ctx.account,user:ctx.account,term:ctx.term,committedAt,synced_at:Math.floor(committedAt/1000),
      courses:parsed.courses.map(c=>({...c,periods:periodsOf(c)})),times:parsed.times?.length ? parsed.times : prev?.times || []};
    const json=JSON.stringify(data);
    if (json.length>4000000 || !persist(json)) return failure('rejected','课表保存未通过校验');
    if (!current(ctx)) return stale;
    const w=snaps.commitSuccess(key,data,{owner:ctx.account,term:ctx.term,count:data.courses.length,committedAt});
    if (!w.ok) return failure('rejected','课表文件已保存，快照写入失败');
    const loginMarked=storage.writeRaw('kb_ok',String(committedAt));
    selected=null;
    account.markStatus('verified');
    bus.emit(TOPICS.SCHEDULE_CHANGED,{data,revision:w.record.revision});
    return {ok:true,data,loginMarked};
  }
  return {getSchedule,selectSource,commitSync,getEffectiveWeek:week=>(getSchedule().instances || []).filter(c=>c.week===week)};
}
