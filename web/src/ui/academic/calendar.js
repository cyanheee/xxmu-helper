import { TOPICS } from '../../core/bus.js';
import { periodsOf } from '../../domain/course-model.js';
import { buildIcs } from '../../services/ics.js';
import { tasks } from './homework.js';
import { calendar,snapshot } from './schedule.js';
import { ui,now } from './ui.js';

const switches={course:'on',hw:'hw',exam:'exam',todo:'todo'};
const titles={course:'课程',hw:'作业截止',exam:'考试开考',todo:'待办到期'};
export function reminderSettings(storage) {
  const read=k=>storage.readRaw('remind_'+k);
  const prefs={courseLeadMinutes:+(read('mins')??10),hwLeadMinutes:60*(read('hw_lead')??2),
    examLeadMinutes:60*(read('exam_lead')??1),todoLeadDays:+(read('todo_lead')??1),mode:read('mode')||'normal'};
  for (const [k,v] of Object.entries(switches)) prefs[k]=(read(v)??(k==='exam'?read('hw'):null))==='1';
  prefs.enabled=Object.keys(switches).some(k=>prefs[k]);
  return prefs;
}
export function initReminderPanel(ctx) {
  const {bridge,storage,reminderSvc:svc}=ctx;
  const {box,row,node,field,label,btn,click,toast,call,text,open,page,off}=ui(ctx);
  let status;
  function refresh() {
    const p=reminderSettings(storage),plan=svc.lastPlanResult;
    const permission=k=>bridge.has(k)?bridge.call(k).value:undefined;
    const note=permission('canNotify')===false?'待授权通知':permission('exactAlarmOk')===false?'待授权精确闹钟':'';
    const desc=k=>!p[k]?'未开启':note||(k==='todo'?`${p.todoLeadDays?'提前 1 天':'当天'} · 早上 8 点`:`提前 ${p[k+'LeadMinutes']} 分钟`);
    text('remindStat',desc('course'));text('remindHwStat',`作业 ${desc('hw')} · 考试 ${desc('exam')}`);text('remindTodoStat',desc('todo'));
    if (status) status.textContent=[note,plan?`已排 ${plan.scheduled} 条${plan.failed?' · 失败 '+plan.failed+' 条':''}${plan.capped?' · 超限 '+plan.capped+' 条':''}`:'尚未排程',plan?.error].filter(Boolean).join(' · ');
  }
  function show() {
    const h=open('提醒设置'),p=reminderSettings(storage),body=box();
    status=node('strong');refresh();body.append(status);
    function update(key,value) {
      // 旧版考试随作业开关，首次单独调整作业时保留原考试状态。
      if (key==='hw' && storage.readRaw('remind_exam')==null && !storage.writeRaw('remind_exam',+p.exam)) {
        toast('考试提醒状态未能保存，请重试');h.close();return show();
      }
      if (!storage.writeRaw('remind_'+key,value)) {toast('提醒设置未能保存，请重试');h.close();return show();}
      const next=reminderSettings(storage);
      svc.updateSettings(next);
      const plan=svc.apply();refresh();
      toast((Object.keys(titles).filter(k=>next[k]).map(k=>titles[k]).join('、')||'全部关闭')+' · '+(plan.ok?`已排 ${plan.scheduled} 条`:status.textContent));
    }
    for (const [k,key] of Object.entries(switches)) {
      const on=field(titles[k]+'提醒','checkbox',p[k]);
      on.onchange=()=>update(key,+on.checked);
      if (k==='todo') {
        const early=field('提前 1 天（关闭则当天早上 8 点）','checkbox',p.todoLeadDays);
        early.onchange=()=>update('todo_lead',+early.checked);
        body.append(row(label(on),label(early)));continue;
      }
      const course=k==='course',amount=field(titles[k]+'提前'+(course?'分钟':'小时'),'number',p[k+'LeadMinutes']/(course?1:60));
      amount.min=0;amount.max=course?120:720;
      amount.onchange=()=>{
        if (!amount.value||!amount.checkValidity()) {toast(`请填 0 至 ${amount.max} 的整数`);amount.value=storage.readRaw('remind_'+(course?'mins':key+'_lead'))??p[k+'LeadMinutes']/(course?1:60);return;}
        update(course?'mins':key+'_lead',amount.value);
      };
      body.append(row(label(on),label(amount)));
    }
    function capability(title,key,...args) {
      return btn(title,async()=>{
        if (!bridge.has(key)) return toast('当前版本不支持，请到系统设置中查看应用权限');
        try {await call(key,...args);refresh();} catch {toast('操作未完成，请检查系统通知权限');}
      });
    }
    body.append(row(capability('授权通知','requestNotifyPermission'),capability('精确闹钟设置','openExactAlarmSettings')),
      capability('试一下提醒（示例预览）','previewReminder',p.mode,'示例课程','示例教室',p.courseLeadMinutes));
    h.setBody(body);
  }
  return {...page(()=>{
    for (const id of ['remindSet','remindRow','remindHwRow','remindTodoRow']) click(id,show);
    svc.updateSettings(reminderSettings(storage));
    off.push(ctx.bus.on(TOPICS.REMINDERS_CHANGED,event=>{
      if (event?.keys?.some(k=>k.startsWith('remind_'))) svc.updateSettings(reminderSettings(storage));
    }));
  },refresh,[TOPICS.REMINDERS_CHANGED]),open:show};
}

// 只替换服务生成的完整闹钟行，保留折行、转义、UID 与原始课表。
export function withLead(text,minutes) {
  return minutes?text.replaceAll('\r\nTRIGGER;RELATED=START:-PT1H\r\n',`\r\nTRIGGER;RELATED=START:-PT${minutes}M\r\n`):
    text.replace(/\r\nBEGIN:VALARM\r\n[\s\S]*?\r\nEND:VALARM\r\n/g,'\r\n');
}
export function initIcsPanel(ctx) {
  const {$,node,box,btn,label,field,open,save,page,off}=ui(ctx);
  function show() {
    const h=open('导出日历'),classes=field('导出课表','checkbox',true),dates=field('导出截止事项','checkbox',true);
    const lead=field('截止提醒提前分钟（0 为不提醒）','number',60),preview=box();
    lead.min=0;lead.max=43200;
    function render() {
      const cal=calendar(ctx),s=snapshot(ctx,cal),todo=ctx.todoStore.list(),work=tasks(ctx);
      const courses=classes.checked?s.blocks.map(c=>({...c,weeks:[c.week],periods:periodsOf(c)})):[];
      const todosOrHomework=dates.checked?[...(todo.todos||[]).map(t=>({...t,kind:'todo'})),...work.items.map(x=>({
        ...x,externalId:x.key,kind:x.type,dueMs:(x.type==='exam'&&x.startAt)||x.dueAt||NaN}))]:[];
      const args={courses,startDate:cal.startDate,times:s.times,nowMs:now(ctx)},only=buildIcs(args),r=buildIcs({...args,todosOrHomework});
      preview.replaceChildren(node('b',`课程 ${courses.reduce((n,c)=>n+c.periods.length,0)} 节 · 按周展开 ${only.count} 次 · 截止 ${r.count-only.count} 条 · 跳过 ${r.skipped} 条`));
      for (const reason of new Set(r.reasons)) preview.append(node('div',`有 ${r.reasons.filter(x=>x===reason).length} 条${reason}，没有放进日历`));
      if (classes.checked) preview.append(...s.warnings);
      if (dates.checked && !todo.ok) preview.append('待办记录损坏，已跳过');
      if (dates.checked && work.error) preview.append(work.error);
      if (classes.checked&&!cal.confirmed) return preview.append('请先在 课表 → 学期设置 确认开学日');
      if (!r.count) return preview.append('没有可导出的日程');
      if (!lead.value||!lead.checkValidity()) return preview.append('提前量请填 0 至 43200 的整数');
      preview.append(btn('确认导出日历',()=>save('河医大助手日历.ics',withLead(r.text,+lead.value)),true));
    }
    classes.onchange=dates.onchange=lead.oninput=render;
    h.setBody(box(label(classes),label(dates),label(lead),preview));render();
  }
  return {...page(()=>{
    const entry=btn('导出日历',show);$('rowExport')?.after(entry);off.push(()=>entry.remove());
  }),open:show};
}
