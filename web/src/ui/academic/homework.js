import { TOPICS } from '../../core/bus.js';
import { normalizeHomework } from '../../domain/homework.js';
import { localMs } from '../../services/calendar.js';
import { parseCapture,htmlToLines } from '../../adapters/xiqueer.js';
import { parseList } from '../../adapters/chaoxing.js';
import { calendar } from './schedule.js';
import { ui,now,stamp,ms,safeUrl,failure } from './ui.js';

const time=x=>/^\d{10,13}$/.test(x)?ms(x):localMs(x)||0;
function convert(x,type,source=x.source) {
  const item=normalizeHomework({...x,type,title:x.name||x.title,courseName:x.course||x.courseName,
    startAt:time(x.start_ts||x.start||x.startAt),dueAt:time(x.end_ts||x.end||x.dueAt),
    status:x.expired&&!x.done?'已过期':x.status,doneReliable:x.statusReliable??x.doneReliable},source);
  return {...item,url:safeUrl(x.answer_url||x.url),score:x.score,stale:x.stale};
}
export function tasks(ctx) {
  const live=ctx.hub?.live(),stored=ctx.hwStore?.getAggregated();
  const map=new Map();
  for (const [key,type] of [['works','work'],['exams','exam']]) for (const x of live?.[key]||[]) {
    if (!x?.name && !x?.title) continue;
    const item=convert(x,type); map.set(item.key,item);
  }
  for (const x of stored?.items||[]) map.set(x.key,{...map.get(x.key),...x});
  return {items:[...map.values()],error:stored?.readError};
}
export function classify(x,at) {
  const exam=x.type==='exam', started=exam && x.startAt && x.startAt<=at;
  const due=exam && !started && x.startAt || x.dueAt || x.startAt;
  const expired=x.statusKind==='overdue'||(due && due<=at && (!started || x.dueAt));
  const d=new Date(at),day=d.setHours(0,0,0,0),tomorrow=d.setDate(d.getDate()+1);
  const end=d.setDate(d.getDate()+(8-d.getDay())%7);
  const minutes=Math.ceil((due-at)/60000);
  const left=minutes>=1440?Math.floor(minutes/1440)+' 天 '+Math.floor(minutes%1440/60)+' 小时':minutes>=60?Math.floor(minutes/60)+' 小时 '+minutes%60+' 分钟':minutes+' 分钟';
  const title=x.done?'已完成':expired?'已过期':started?'已开考':!due?'时间待定':(exam?'距开考 ':'剩余 ')+left;
  return {...x,due,titleTime:title,group:x.done?'已完成':expired?'已过期':started?'已开考':!due?'时间待定':due<tomorrow?'今天':due<end?'本周':'以后',
    views:x.done?['已完成']:expired?['已过期']:['未完成',due>=day && due<tomorrow?'今日':'',due>=day && due<end?'本周':'']};
}
export function sourceState(s,at) {
  const c=s.coverage;
  const main=s.state==='auth'?'需重新登录':s.lastErrorKind?'本次刷新失败'+(s.lastGoodAt?'，保留上次数据':'')+'：'+failure({...s,kind:s.lastErrorKind}):
    !s.loggedIn?'未登录':s.state==='partial'?'部分覆盖':s.state==='idle'?'已登录，等待刷新':'正常';
  return [main,c?.total?`已读 ${c.done}/${c.total} 门`:'',ms(s.nextRetryAt)>at?'退避中，稍后自动重试':''].filter(Boolean).join(' · ');
}
export function initHomeworkPage(ctx) {
  const {$,node,box,row,field,label,btn,click,open,toast,page,text,off,call}=ui(ctx);
  const {hub}=ctx;
  let view='未完成',sort='截止时间',source='',kind='全部',timer,busy=false;
  const manual={'manual-xq':'喜鹊导入','manual-cx':'学习通导入'};
  function paste() {
    const h=open('手动导入'),input=field('粘贴喜鹊考试文本或学习通列表网页源码','textarea'),course=field('学习通课程名'),preview=box();
    input.oninput=course.oninput=()=>preview.replaceChildren();
    function parse(id,type) {
      preview.replaceChildren();
      let list=[];
      try {
        const raw=id==='manual-xq'?parseCapture(calendar(ctx).termId+'\n'+htmlToLines(input.value)):
          parseList(input.value,{name:course.value,courseId:'',url:''},type==='exam');
        list=raw.map(x=>convert(x,type,id)).filter(x=>x.title);
      } catch { /* 原文仍可编辑 */ }
      if (!list.length) return preview.append('没读到任务，请检查来源和粘贴内容');
      preview.append(`识别 ${list.length} 条，将合并到本机手动导入列表`,...list.map(x=>node('div',x.title+' · '+stamp(x.startAt||x.dueAt))),btn('确认导入',()=>{
        const old=ctx.hwStore.getAggregated().items.filter(x=>x.source===id);
        const r=ctx.hwStore.commitSource(id,[...old,...list],{ok:true});
        if (!r.ok) return toast(failure(r));
        h.close(); toast('已导入，重复任务已合并'); refresh();
      },true));
    }
    h.setBody(box(label(input),label(course),row(btn('喜鹊考试',()=>parse('manual-xq','exam')),btn('学习通作业',()=>parse('manual-cx','work')),btn('学习通考试',()=>parse('manual-cx','exam'))),preview));
  }
  async function run(fn) {
    if (busy) return;
    busy=true;
    try {
      const r=await fn(),list=Array.isArray(r)?r:r?.results||[r];
      toast(list.find(x=>x?.ok===false)?failure(list.find(x=>x?.ok===false)):list.some(x=>x?.partial)?'仅刷新了部分课程，请核对来源':list.length?'已刷新':'暂时没有需要自动刷新的来源');
    } finally { busy=false; refresh(); }
  }
  function sources() {
    open('学习来源','bindCard'); refresh();
  }
  function renderSources(status,names) {
    const host=$('srcCards'); if (!host) return;
    const diag=hub.autoDiag()[0],reasons={fresh:'数据仍有效',nologin:'未登录',manual:'仅手动刷新',backoff:'退避中'};
    host.replaceChildren(row(btn('自动刷新',()=>run(()=>hub.auto())),btn('粘贴导入',paste)),
      node('small',diag?'上次自动刷新 '+stamp(diag.at)+' '+diag.skipped.map(x=>names[x.id]+'：'+(reasons[x.reason]||'请重新登录')).join('；'):'尚未自动刷新'));
    for (const s of status) {
      const card=node('section','','card');
      card.append(node('strong',s.label),box(sourceState(s,now(ctx)),node('small','上次成功：'+stamp(s.lastGoodAt||s.synced_at))),
        row(btn('刷新此源',()=>run(()=>hub.refresh(s.id))),btn(s.loggedIn?'重新登录':'登录',()=>hub.openLogin(s.id)),btn('退出此源',async()=>{
          if (await ctx.pop.confirm({text:`退出${s.label}？其他来源不受影响。`})) { await hub.logout(s.id); refresh(); }
        })));
      host.append(card);
    }
  }
  function segment(id,opts,selected,set) {
    const host=$(id); if (!host) return;
    host.style.flexWrap='wrap';
    host.replaceChildren(...opts.map(([v,title])=>{
      const b=btn(title,()=>{set(v);refresh();}); b.classList.toggle('on',v===selected); b.style.whiteSpace='nowrap'; return b;
    }));
  }
  function refresh() {
    const host=$('hwlist'); if (!host) return;
    const status=hub.status(),names={...manual,...Object.fromEntries(status.map(s=>[s.id,s.label]))};
    const {items,error}=tasks(ctx),at=now(ctx),all=items.map(x=>classify(x,at));
    const pairs=a=>a.map(v=>[v,v]);
    segment('doneSeg',pairs(['未完成','今日','本周','已完成','已过期']),view,v=>view=v);
    segment('sortSeg',pairs(['全部','作业','考试']),kind,v=>kind=v);
    segment('sortChips',pairs(['截止时间','按课程']),sort,v=>sort=v);
    const ids=[...new Set(items.map(x=>x.source))]; if (!ids.includes(source)) source='';
    segment('srcChips',[['','全部来源'],...ids.map(id=>[id,names[id]||'其他来源'])],source,v=>source=v);
    const visible=all.filter(x=>x.views.includes(view)&&(!source||x.source===source)&&(kind==='全部'||(kind==='考试')===(x.type==='exam')));
    visible.sort((a,b)=>(a.due||Infinity)-(b.due||Infinity));
    const groups=new Map();
    for (const x of visible) {
      const key=sort==='按课程'?x.courseName||'其他课程':x.group;
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(x);
    }
    host.replaceChildren(); if (error) host.append(error);
    if (!visible.length) host.append(box('这里还没有任务',row(btn('管理学习来源',sources),btn('粘贴导入',paste))));
    for (const [key,list] of groups) {
      host.append(node('h3',`${key} · ${list.length}`));
      for (const x of list) {
        const card=node('article','','card'),left=node('strong',x.titleTime); left.dataset.role='hw-countdown';
        const exam=x.type==='exam';
        card.append(node('b',(exam?'考试 · ':'')+x.title),box(node('small',[x.courseName,names[x.source],x.stale?'上次数据':'',x.status].filter(Boolean).join(' · ')),
          row(left,x.due?stamp(x.due):'')));
        if (x.score!=null) card.append(node('span','成绩：'+x.score));
        if (safeUrl(x.url)) card.append(btn('打开课程首页',()=>call('openInApp',safeUrl(x.url))));
        host.append(card);
      }
    }
    const pending=all.filter(x=>x.views.includes('未完成')).length;
    text('todayMain',`今日 ${all.filter(x=>x.views.includes('今日')).length} 项`); text('todaySub',`待完成 ${pending} 项`);
    text('hwcount',visible.length); text('hwStat',`待完成 ${pending} 项`);
    text('hwSyncAt',stamp(Math.max(0,...status.map(s=>ms(s.lastGoodAt||s.synced_at)))));
    text('bindEntryStat',`已登录 ${status.filter(s=>s.loggedIn).length}/${status.length}`);
    renderSources(status,names);
    if (!timer) timer=setInterval(refresh,30000);
  }
  return {...page(()=>{
    if ($('cxCard')) $('cxCard').hidden=true;
    click('bindEntry',sources);click('bindEntrySettings',sources);click('refresh',()=>run(()=>hub.refreshAll()));
    const entry=btn('粘贴导入',paste); $('hwlist')?.before(entry);off.push(()=>entry.remove());
  },refresh,[TOPICS.HOMEWORK_CHANGED,TOPICS.SCHEDULE_CHANGED],()=>{clearInterval(timer);timer=null;}),open:sources};
}
