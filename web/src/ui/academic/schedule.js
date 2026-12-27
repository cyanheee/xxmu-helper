import { TOPICS } from '../../core/bus.js';
import { clamp, localDateStr } from '../../core/util.js';
import { DEFAULT_START, MAX_WEEKS, strictDate, validateCalendar, saveCalendar, readCalendar, weekOfDate, dateOfLesson } from '../../domain/calendar.js';
import { validCourse, buildCourseInstances, computeDisplayLayout, periodsOf, continuousRuns } from '../../domain/course-model.js';
import { createLessonStore } from '../../domain/lesson-cmd.js';
import { parseScheduleHtml } from '../../domain/schedule-parse.js';
import { ui, now, stamp, safeUrl, failure } from './ui.js';

const days='日一二三四五六日';
const list=x=>Array.isArray(x)?x:[];
const range=(a,b)=>a===b?String(a):`${a}–${b}`;
const period=c=>`周${days[c.day]} 第${range(c.periodStart,c.periodEnd)}节`;
export function weekLabel(values) {
  const a=[...new Set(values)].sort((x,y)=>x-y);
  if (a.length>1 && a.every((n,i)=>n===a[0]+2*i)) return `${range(a[0],a.at(-1))}周（${a[0]%2?'单':'双'}周）`;
  return continuousRuns(a).map(([x,y])=>range(x,y)).join('、')+'周';
}
export function checkTerm(data) {
  const d=strictDate(data.startDate);
  if (d && d.getDay()!==1) {
    const day=d.getDay();
    d.setDate(d.getDate()+1-day+(day>4?7:0));
    return {ok:false,error:`开学日需填第 1 周周一（如 ${localDateStr(d)}），该日期是星期${days[day]}`};
  }
  return validateCalendar(data);
}
export function calendar(ctx) {
  const r=ctx.calState?.() ?? readCalendar(ctx.storage);
  const c=r?.value ?? r;
  return validateCalendar(c || {}).ok ? {...c,confirmed:c.confirmed===true && strictDate(c.startDate).getDay()===1}
    : {startDate:DEFAULT_START,totalWeeks:21,termId:'2026-2027-1',confirmed:false,error:r?.error || '学期设置损坏，请重新确认'};
}
export function snapshot(ctx,cal=calendar(ctx)) {
  try {
    const s=ctx.scheduleStore.getSchedule();
    const raw=list(s.data?.courses ?? s.courses);
    const courses=raw.filter(c=>validCourse(c,cal.totalWeeks));
    const effective=list(s.instances);
    const blocks=effective.filter(c=>c && Number.isInteger(c.periodStart) && Number.isInteger(c.periodEnd)
      && validCourse({...c,periods:null,weeks:[c.week]},cal.totalWeeks) && (c.weeks==null || validCourse(c,cal.totalWeeks)));
    const bad=raw.length-courses.length+effective.length-blocks.length;
    const warnings=list(s.warnings).filter(x=>typeof x==='string');
    if (bad) warnings.push(`已跳过 ${bad} 条课程，星期、节次或周次无效`);
    return {...s,courses,warnings,sources:list(s.sources).filter(Boolean),times:list(s.data?.times ?? s.times).map(t=>typeof t==='string'?t:''),
      blocks:Array.isArray(s.instances)?blocks:buildCourseInstances(courses)};
  } catch { return {courses:[],blocks:[],times:[],sources:[],warnings:['课表缓存读不出来，请重新同步']}; }
}
function hours(c,times) {
  const a=times[c.periodStart-1]?.split(/[~～–—-]/)[0], b=times[c.periodEnd-1]?.split(/[~～–—-]/)[1];
  return a && b ? `${a}–${b}` : '';
}

export function initSchedulePage(ctx) {
  const {$,text,toast,node,box,row,field,label,btn,click,open,call,copy,page,off}=ui(ctx);
  const {storage,bus,scheduleStore,account}=ctx;
  const epoch=ctx.epoch ?? account?.epoch;
  const lesson=ctx.lesson?.commit?ctx.lesson:createLessonStore(ctx);
  let week,asList=false,busy=false,message='',timer,formKey;
  const tools=row();
  const term=field('查询学期');
  function settings(start,weeks,id,hint,handle) {
    const next={startDate:start.value,totalWeeks:Number(weeks.value),termId:id.value.trim(),confirmed:true};
    const check=checkTerm(next);
    if (!check.ok) { hint.textContent=check.error; return; }
    const r=saveCalendar(storage,next);
    if (!r.ok) { hint.textContent=r.error; return; }
    if (epoch && epoch.current().term!==next.termId) epoch.bump({term:next.termId});
    week=undefined;
    formKey=null;
    scheduleStore.reload?.();
    bus.emit(TOPICS.SCHEDULE_CHANGED,{calendar:next});
    hint.textContent='开学日已确认，请核对重排后的提醒和桌面小组件。';
    handle?.close();
    toast(hint.textContent);
  }
  function edit() {
    const c=calendar(ctx),h=open('学期设置');
    const start=field('本机开学日（第 1 周周一）','date',c.startDate), weeks=field('总周数','number',c.totalWeeks), id=field('查询学期','text',c.termId);
    const hint=node('div','查询学期决定同步哪张课表。本机开学日用于计算周次，修改后请核对提醒和小组件。');
    h.setBody(box(label(id),label(start),label(weeks),hint,btn('确认开学日并保存',()=>settings(start,weeks,id,hint,h),true)));
  }
  function commands() {
    const h=open('改课指令'), old=lesson.read(), legacy=old.v===1;
    const input=field('每行一条指令','textarea',legacy?JSON.stringify(old.ops,null,2):'');
    input.readOnly=legacy;
    const out=box();
    let token,delay;
    const args=()=>[legacy?old.ops:input.value,snapshot(ctx).courses,{...calendar(ctx),owner:account.get().user}];
    const confirm=btn(legacy?'确认旧指令归属并迁移':'确认改课',()=>{
      if (!token) return;
      const r=lesson.commit(...args(),token);
      if (!r.ok) { out.textContent=failure(r); invalidate(); return; }
      h.close(); toast('已更新课表');
    },true);
    function invalidate() { clearTimeout(delay); token=null; confirm.disabled=true; }
    function preview() {
      invalidate();
      const p=lesson.preview(...args());
      out.replaceChildren();
      if (!p.ok) { out.textContent=failure(p); return; }
      out.append(p.dates.join('、'),...p.warnings.map(w=>node('div',w)));
      for (const change of p.changes) for (const key of ['removed','added']) for (const c of change[key])
        out.append(node('div',`${key==='removed'?'移除':'加入'} · ${c.name} 第${c.week}周 ${period(c)}`));
      token=p.previewToken;
      confirm.disabled=!p.appliedCount;
    }
    input.oninput=()=>{ invalidate(); out.textContent='正在预览…'; delay=setTimeout(preview,280); };
    h.onInvalidate(invalidate);
    async function undo(all) {
      if (all && !await ctx.pop.confirm({text:'撤销本学期所有改课？'})) return;
      if (!h.isCurrent()) return;
      const r=lesson.undo(args()[2],all);
      if (r.ok) h.close(); else out.textContent=failure(r);
    }
    h.setBody(box(node('div',legacy?`旧版整周停课可能影响多节课。请逐项核对是否属于当前账号 ${calendar(ctx).termId}。`:
      '按周次、星期和节次精确调整。例：停 解剖学 | 第2周 | 周一 | 1节\n调 解剖学 | 第2周 | 周一 | 1节 -> 第2周 | 周三 | 4节'),input,out,confirm,
      row(btn('撤销最近一条',()=>undo(false)),btn('全部撤销',()=>undo(true)))));
    invalidate(); if (legacy) preview();
  }
  async function sync() {
    if (busy) return;
    const c=calendar(ctx),scope=epoch.current();
    if (!scope.account || scope.account!==account.get().user || scope.term!==c.termId || c.error) return toast('请先登录教务并确认查询学期');
    busy=true; message='正在同步课表…'; text('kbtip',message);
    try {
      const [year,,part]=scope.term.split('-');
      const params=btoa(`xn=${year}&xq=${Number(part)-1}&xh=${scope.account}`);
      const host='https://qgjw.hamu.edu.cn';
      const res=await ctx.net.request(host+'/student/wsxk.xskcb_excel10319.jsp?params='+encodeURIComponent(params),
        {cookieUrl:host,referer:host+'/student/xkjg.wdkb.jsp?menucode=S20301'});
      if (!res.ok) message=failure(res)+'，保留旧表';
      else {
        const parsed=parseScheduleHtml(res.body,c.totalWeeks);
        const r=scheduleStore.commitSync(parsed,scope);
        const bad=list(parsed.stats?.badWeeks).map(x=>`${x.courseName}：${x.raw}（${x.reason}）`);
        message=r.ok?`同步成功，共 ${r.data.courses.length} 条课程`:[r.error || failure(r),...bad,r.error?.includes('已保存')?'请重新读取':'保留旧表'].join('；');
      }
    } catch { message='同步未完成，请检查网络和登录状态'; }
    finally { busy=false; if (!epoch.isCurrent(scope)) message='账号或学期已变更，请重新同步'; refresh(); toast(message); }
  }
  function detail(c,s) {
    const related=s.blocks.filter(x=>x.courseKey===c.courseKey && x.name===c.name && x.day===c.day && x.periodStart===c.periodStart && x.periodEnd===c.periodEnd);
    const raw=s.courses.find(x=>x.name===c.name && x.day===c.day && x.weeks.includes(c.week) && periodsOf(x).includes(c.periodStart) && (x.teacher||'')===(c.teacher||'') && (x.room||'')===(c.room||''));
    const url=safeUrl(c.url || c.courseUrl || raw?.url || raw?.courseUrl);
    const body=box(node('b',period(c)+' '+hours(c,s.times)),`教师：${c.teacher||'待定'}`,`教室：${c.room||'待定'}`,weekLabel(related.map(x=>x.week)),`来源：${s.sourceLabel||'本机课表'}`);
    if (url) body.append(btn('打开课程首页',()=>call('openInApp',url),true));
    open(c.name).setBody(body);
  }
  function refresh() {
    clearInterval(timer);
    const grid=$('grid'); if (!grid) return;
    const c=calendar(ctx),s=snapshot(ctx,c),date=new Date(now(ctx));
    const current=weekOfDate(date,c.startDate,c.totalWeeks);
    const before=current<1?`距开学 ${Math.round((strictDate(c.startDate)-strictDate(localDateStr(date)))/86400000)} 天`:'';
    const w=clamp(week??current,1,c.totalWeeks);
    const entries=computeDisplayLayout(s.blocks.filter(x=>x.week===w));
    const key=JSON.stringify(c);
    if (formKey!==key && $('setStart') && $('setWeeks')) {
      formKey=key; $('setStart').value=c.startDate;
      Object.assign($('setWeeks'),{value:c.totalWeeks,min:1,max:MAX_WEEKS}); term.value=c.termId;
    }
    text('termPick',c.termId); text('startday',c.startDate); text('totalweeks',c.totalWeeks);
    text('wkno',before && week==null?'—':w);
    text('wkdate',before && week==null?before:`${dateOfLesson(c.startDate,w,1)} 至 ${dateOfLesson(c.startDate,w,7).slice(5)}`);
    text('kbBarT',`${s.sourceLabel||'本机课表'} · ${c.termId} · ${c.confirmed?'开学日已确认':'开学日未确认'}`);
    const at=stamp(s.data?.committedAt || s.data?.synced_at);
    text('syncAt',at); text('srcTag',s.sourceLabel||'本机'); text('cnt',s.courses.length);
    text('kbBarS',[c.error,...s.warnings,`更新时间：${at}`].filter(Boolean).join('；'));
    text('kbtip',message);
    tools.replaceChildren(btn('学期设置',edit),btn(asList?'周视图':'列表视图',()=>{asList=!asList;refresh();}));
    for (const source of s.sources) if (source.id!==s.id) tools.append(btn(source.id==='internal'?'查看最新同步':'查看外部导入',()=>{
      const r=scheduleStore.selectSource(source.id); if (!r.ok) toast(r.error);
    }));
    grid.replaceChildren();
    grid.style.display=asList || !entries.length?'block':'grid';
    if (!entries.length) grid.append(box(s.blocks.length?'这一周没有课':'还没有课表，请先确认开学日并同步。',btn('同步教务课表',sync)));
    else if (!asList) {
      grid.style.gridTemplateColumns='34px repeat(7,minmax(0,1fr))';
      grid.style.gridTemplateRows='auto repeat('+Math.max(1,...entries.map(x=>x.periodEnd))+',minmax(52px,auto))';
      grid.append(node('small','节次'));
      for (let i=1;i<=7;i++) grid.append(node('small',days[i]+' '+dateOfLesson(c.startDate,w,i).slice(-2)));
      for (let p=1;p<=Math.max(...entries.map(x=>x.periodEnd));p++) {
        const n=node('small',p+' '+(s.times[p-1]?.split(/[~～–—-]/)[0]||'')); n.style.gridArea=`${p+1}/1`; grid.append(n);
      }
    }
    for (const x of entries) {
      const n=btn(`${x.name}\n${x.room||''}\n${period(x)} ${hours(x,s.times)}`,()=>detail(x,s));
      n.style.cssText='white-space:pre-line;overflow-wrap:anywhere;font-size:12px;padding:5px 2px;background:var(--paper);color:var(--ink);border-radius:8px;border:0;border-top:3px solid var(--accent);line-height:1.45;min-width:0;width:100%';
      if (asList) n.style.marginBottom='8px';
      else Object.assign(n.style,{gridArea:`${x.periodStart+1}/${x.day+1}/${x.periodEnd+2}/${x.day+2}`,width:100/x.layoutSpan+'%',marginLeft:100*x.layoutCol/x.layoutSpan+'%'});
      grid.append(n);
    }
    function tick() {
      const d=new Date(now(ctx));
      if (localDateStr(d)!==localDateStr(date)) return refresh();
      const time=d.toTimeString().slice(0,5);
      const next=s.blocks.filter(x=>x.week===current && x.day===(d.getDay()||7)).sort((a,b)=>a.periodStart-b.periodStart).find(x=>hours(x,s.times).split('–')[1]?.padStart(5,'0')>time);
      text('nowMain',before || (next?`${hours(next,s.times).split('–')[0].padStart(5,'0')<=time?'正在上课':'下一节'} · ${next.name} ${next.room} ${hours(next,s.times)}`:'今天暂无后续排课时间'));
    }
    tick(); timer=setInterval(tick,30000);
  }
  return page(()=>{
    for (const id of ['kbBar','kbBarSync','kbBarDiag']) if ($(id)) $(id).style.display='';
    $('grid')?.before(tools); off.push(()=>tools.remove());
    const wrap=label(term); $('setQuick')?.replaceChildren(wrap,btn('确认查询学期',edit));
    off.push(()=>wrap.remove());
    for (const [id,step] of [['prev',-1],['next',1]]) click(id,()=>{
      const c=calendar(ctx),w=weekOfDate(new Date(now(ctx)),c.startDate,c.totalWeeks);
      week=clamp(clamp(week??w,1,c.totalWeeks)+step,1,c.totalWeeks); refresh();
    });
    click('today',()=>{week=undefined; refresh();}); click('termPick',edit); click('kbCmdBtn',commands);
    click('setSave',()=>settings($('setStart'),$('setWeeks'),term,$('setTermHint')));
    click('kbBarDiag',()=>copy([$('kbBarT').textContent,$('kbBarS').textContent,message].join('\n')));
    for (const id of ['kbBarSync','btnSync']) click(id,sync);
    click('resync',()=>bus.emit(TOPICS.SCHEDULE_CHANGED,{reload:true}));
  },refresh,[TOPICS.SCHEDULE_CHANGED,TOPICS.ACCOUNT_CHANGED],()=>clearInterval(timer));
}
