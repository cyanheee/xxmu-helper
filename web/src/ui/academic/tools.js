import { TOPICS } from '../../core/bus.js';
import { localDateStr } from '../../core/util.js';
import { ui, now, failure } from './ui.js';

const md=s=>`${+s.slice(5,7)}月${+s.slice(8)}日`;
function offset(at,n) {
  const d=new Date(at);
  d.setDate(d.getDate()+n);
  return localDateStr(d);
}
export function dueLabel(s,at) {
  if (!s) return '不设日期';
  return s===offset(at,0)?'今天':s===offset(at,1)?'明天':md(s);
}
export function initTodoPanel(ctx) {
  const {$,node,box,row,btn,label,field,click,open,toast,text,page,off,save}=ui(ctx);
  const store=ctx.todoStore;
  const title=field('待办标题'),due=field('到期日期（可选）','date'),error=node('strong','','warn');
  const form=box(label(title),label(due),error);
  title.maxLength=60;
  function check(result) {
    error.textContent=result.ok?'':result.blockedByCorrupt?'本机待办损坏，暂时无法新增。已保留输入，请先备份原文再重建。':failure(result);
    return result.ok;
  }
  function refresh() {
    const container=$('myTodoList'); if (!container) return;
    const r=store.list();
    container.replaceChildren();
    if (!r.ok) {
      text('todoEntryCnt','需修复'); text('myTodoCount','');
      const notice=box(node('strong','待办记录损坏，原始内容已保留。','warn'),
        btn('导出原始文本',()=>save('待办原文.txt',r.raw)),btn('确认备份后重建',async()=>{
          if (!await ctx.pop.confirm({text:'已导出原文？重建后待办列表会清空。',danger:true})) return;
          if (check(store.recoverCorrupt(true))) toast('已重建，请重新提交待办');
        }));
      notice.style.borderLeft='4px solid var(--red)';
      container.append(notice); return;
    }
    const pending=r.todos.filter(t=>!t.done).length;
    text('myTodoCount',`${pending} 条待完成`); text('todoEntryCnt',pending);
    if (!r.todos.length) container.append('还没有待办');
    for (const t of r.todos.slice().sort((a,b)=>Number(!!a.done)-Number(!!b.done) || (a.due||'9999').localeCompare(b.due||'9999'))) {
      const mark=btn(t.done?'✓':'○',()=>check(store.toggle(t.id)));
      mark.style.minWidth='44px'; mark.setAttribute('aria-label',(t.done?'取消完成 ':'完成 ')+t.text);
      const name=node('b',t.text); name.style.flex='1';
      if (t.done) name.style.textDecoration='line-through';
      const date=field('修改日期','date',t.due),editor=box(label(date),btn('保存日期',()=>check(store.update(t.id,{due:date.value}))));
      editor.style.display='none';
      container.append(row(mark,name,btn(dueLabel(t.due,now(ctx)),()=>{editor.style.display=editor.style.display==='none'?'flex':'none';}),
        btn('删除',async()=>{if (await ctx.pop.confirm({text:`删除「${t.text}」？`})) check(store.remove(t.id));})),editor);
    }
    if (pending<r.todos.length) container.append(btn('清空已完成',async()=>{
      if (await ctx.pop.confirm({text:'清空所有已完成的待办？'})) check(store.clearDone());
    }));
  }
  function show() { open('我的待办','myTodoCard'); refresh(); }
  return {...page(()=>{
    $('myTodoAdd')?.before(form); off.push(()=>form.remove());
    click('todoEntry',show);
    click('myTodoAdd',()=>{
      if (check(store.add({text:title.value,due:due.value}))) title.value=due.value='';
    });
  },refresh,[TOPICS.TODO_CHANGED]),open:show};
}

export function focusTime(s) {
  const secs=s.phase==='countup'?Math.floor(s.elapsedMs/1000):Math.ceil(s.remainingMs/1000);
  return [Math.floor(secs/60),secs%60].map(x=>String(x).padStart(2,'0')).join(':');
}
export function history(log,at) {
  const days=Array.from({length:14},(_,i)=>offset(at,i-13));
  const mins=days.map(d=>log[d]||0),best=Math.max(...mins);
  const week=mins.slice(-(new Date(at).getDay()||7)).reduce((a,b)=>a+b,0);
  return {mins,best,week,hint:best?`最长一天 ${best} 分钟 · ${md(days[mins.indexOf(best)])}`:'最近 14 天还没有专注记录'};
}

// 与面板同生命周期的低音量环境噪音；只在用户开启并开始专注后播放。
function noisePlayer(doc) {
  let audio,playing;
  function stop() { audio?.close().catch(()=>{}); audio=playing=null; }
  function play(type) {
    if (playing===type) return;
    stop();
    if (!['white','pink','brown'].includes(type)) return;
    const Audio=doc.defaultView.AudioContext;
    if (!Audio) return false;
    audio=new Audio(); playing=type;
    const source=audio.createBufferSource(),buf=audio.createBuffer(1,audio.sampleRate*4,audio.sampleRate);
    const data=buf.getChannelData(0);
    let a=0,b=0,c=0;
    for (let i=0;i<data.length;i++) {
      const x=Math.random()*2-1;
      a=.998*a+.04*x; b=.96*b+.3*x; c=.57*c+x;
      data[i]=.045*(type==='white'?x:type==='pink'?(a+b+c)*.45:a);
    }
    source.buffer=buf; source.loop=true; source.connect(audio.destination); source.start();
  }
  return {play,stop};
}
export function initFocusPanel(ctx) {
  const {$,text,box,btn,field,label,click,open,toast,listen,page,off,node}=ui(ctx);
  const {focus,doc}=ctx,player=noisePlayer(doc);
  let handle,timer;
  const check=r=>{ if (!r.ok) toast(failure(r)); return r.ok; };
  const finish=btn('结束并记录',()=>check(focus.finishCountUp()),true);
  const settings=box();
  function stop() { clearInterval(timer); player.stop(); }
  function visible() { return handle?.isCurrent() && !doc.hidden; }
  function paint(s) {
    const value=s.ok?focusTime(s):'--:--';
    text('focusEntryState',value); text('focusTime',value);
  }
  function refresh() {
    clearInterval(timer);
    if (!$('focusCard')) return;
    const s=focus.getState(); paint(s);
    $('focusErr').style.display=s.ok?'none':'block';
    $('focusErr').style.color='var(--red)';
    if (!s.ok) {
      stop(); text('focusErr',s.status==='corrupt'?'存着的专注记录读不出来（本机记录损坏）':failure(s));
      for (const id of ['focusStat','focusPhase','focusHisto','focusHint']) text(id,'');
      return;
    }
    const running=s.status==='running',idle=s.status==='idle',up=s.phase==='countup';
    text('focusPhase',`${up?'正计时':s.phase==='rest'?'休息':'番茄钟'} · ${running?'进行中':idle?'待开始':'已暂停'}`);
    text('focusToggle',running?'暂停':idle?'开始':'继续');
    finish.style.display=up && !idle?'':'none';
    const stats=history(s.log,now(ctx));
    text('focusStat',`今日 ${stats.mins.at(-1)} 分钟 · 本周 ${stats.week} 分钟`); text('focusHint',stats.hint);
    $('focusHisto').replaceChildren(...stats.mins.map(v=>{
      const n=node('i'); n.style.cssText=`flex:1;background:var(--accent);height:${Math.max(3,100*v/(stats.best||1))}%;opacity:${v?1:.2}`; return n;
    }));
    for (const n of $('focusCard').querySelectorAll('[data-fmode]')) n.classList.toggle('on',(n.dataset.fmode==='timer')===up);
    for (const n of $('focusCard').querySelectorAll('[data-noise]')) n.classList.toggle('on',n.dataset.noise===(s.settings.noise||'off'));
    if (!visible() || !running) return stop();
    if (player.play(s.phase==='rest'?'off':s.settings.noise)===false) toast('此设备暂不支持环境音');
    timer=setInterval(()=>{
      if (!visible()) return stop();
      const next=focus.tick(); if (next.ok) paint(next); else refresh();
    },1000);
  }
  function show() {
    handle=open('专注计时','focusCard'); handle.onInvalidate(stop); refresh();
  }
  async function reset(mode) {
    if (focus.getState().run && !await ctx.pop.confirm({text:'当前计时尚未结束，确定放弃这段时间？'})) return;
    check(mode?focus.setMode(mode):focus.reset());
  }
  return {...page(()=>{
    $('focusReset')?.after(finish); $('focusSet')?.parentElement.after(settings); off.push(()=>{finish.remove();settings.remove();});
    click('focusEntry',show);
    click('focusToggle',()=>check(focus.getState().status==='running'?focus.pause():focus.start()));
    click('focusReset',()=>reset());
    click('focusSet',()=>{
      const s=focus.getState(); if (!check(s)) return;
      const f=field('专注分钟','number',s.settings.focusMin),r=field('休息分钟','number',s.settings.restMin);
      settings.replaceChildren(label(f),label(r),btn('保存',()=>{
        if (check(ctx.focus.saveSettings({focusMin:+f.value,restMin:+r.value}))) {
          settings.replaceChildren(); toast('已保存，下次计时生效');
        }
      },true));
    });
    for (const n of $('focusCard')?.querySelectorAll('[data-fmode]')||[]) listen(n,'click',()=>reset(n.dataset.fmode==='timer'?'countup':'pomo'));
    for (const n of $('focusCard')?.querySelectorAll('[data-noise]')||[]) listen(n,'click',()=>check(focus.saveSettings({noise:n.dataset.noise})));
    listen(doc,'visibilitychange',refresh);
  },refresh,[TOPICS.FOCUS_CHANGED],stop),open:show};
}
