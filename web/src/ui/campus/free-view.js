import {judgeRoomStatus} from '../../adapters/free.js';
import {weekOfDate} from '../../domain/calendar.js';
import {ui,reason} from './shared.js';

export function roomStatus(room,day,sections){
  return judgeRoomStatus(Object.fromEntries(sections.map(n=>[n,room.g?.[n]?.[day-1]])),sections);
}
export function periodAt(times,now){
  const minute=now.getHours()*60+now.getMinutes();
  const i=times.findIndex(t=>{
    const m=String(t).match(/(\d+):(\d+).*?(\d+):(\d+)/);
    return m && minute>=60*m[1]+Number(m[2]) && minute<=60*m[3]+Number(m[4]);
  });
  return i<0?1:i+1;
}
export function initFreeView(ctx){
  const {free,scheduleStore}=ctx;
  const {sheet,select,node,line,button,on,life,field,listen,close}=ui(ctx);
  function open(){
    return sheet('空教室查询',(body,h)=>{
      const now=new Date(ctx.clock.nowMs()), cal=ctx.calState(), schedule=scheduleStore.getSchedule();
      const times=schedule.data?.times||schedule.times||[];
      const campus=select(body,'校区'), building=select(body,'教学楼');
      const range=(n,unit)=>Array.from({length:n},(_,i)=>[i+1,`第 ${i+1} ${unit}`]);
      const week=select(body,'周次',range(cal.totalWeeks,'周'),Math.max(1,Math.min(cal.totalWeeks,weekOfDate(now,cal.startDate,cal.totalWeeks)||1)));
      const day=select(body,'星期',[...'一二三四五六日'].map((v,i)=>[i+1,'周'+v]),now.getDay()||7);
      const periods=range(Math.max(14,times.length),'节'); periods.splice(11,0,['傍晚','傍晚']);
      const start=select(body,'开始节次',periods,periodAt(times,now)), end=select(body,'结束节次',periods,start.value);
      const seats=field(body,'至少容纳人数',0,'number');seats.min=0;
      button(body,'查询空教室',()=>building.value?query():options(campus,''),'btn');
      button(body,'按课表估算（仅本人未占用）',estimate);
      const out=node(body);out.setAttribute('aria-live','polite');
      let request=0,lists=0,snapshot;
      function sections(){return periods.slice(start.selectedIndex,end.selectedIndex+1).map(([n])=>n);}
      function estimate(){
        ++request;snapshot=null;out.replaceChildren();
        line(out,'仅从本人课表出现过的教室中排除自己有课的时段，无法判断其他班级占用。','campus-warn');
        if(!sections().length||sections().includes('傍晚')) return line(out,'请选择有效数字节次');
        const rooms=new Set((scheduleStore.getSchedule().instances||[]).map(x=>x.room).filter(Boolean));
        for(const x of scheduleStore.getEffectiveWeek(+week.value)) if(x.day===+day.value && x.periods.some(n=>sections().includes(n)))rooms.delete(x.room);
        line(out,[...rooms].join('、')||'本机没有可供估算的教室','campus-text');
      }
      function paint(){
        out.replaceChildren();
        if(!sections().length) return line(out,'结束节次不能早于开始节次');
        if(!snapshot) return line(out,'请重新查询或按课表估算');
        const rows=snapshot.rooms.filter(r=>r.seats>=+seats.value);
        if(!rows.length)line(out,'没有符合人数条件的教室');
        for(const room of rows){
          const status=roomStatus(room,+day.value,sections());
          const [label,cls]={free:['空','campus-free'],occupied:['有课占用','campus-text'],unknown:['该时段部分数据缺失，建议核对','campus-warn']}[status];
          line(out,`${room.room} · ${room.seats} 座 · ${label}`,cls);
        }
      }
      async function query(){
        if(!building.value)return;
        const id=++request;snapshot=null;out.textContent='正在加载教室占用情况…';
        const result=await free.load({campus:campus.value,building:building.value,week:+week.value});
        if(id!==request||result.stale||!h.isCurrent())return;
        if(!result.ok){out.textContent=reason(result);return;}
        snapshot=result;paint();
      }
      async function options(target,key){
        const id=++lists; ++request;snapshot=null; building.replaceChildren();
        out.textContent='正在加载列表…';
        const r=await free.list(key);
        if(id!==lists||!h.isCurrent())return;
        if(!r.ok||!r.list.length){out.textContent=r.ok?'暂无选项':reason(r);return;}
        target.replaceChildren();
        for(const x of r.list) node(target,'option',x.name).value=x.code;
        if(target===campus) return options(building,campus.value);
        await query();
      }
      campus.onchange=()=>options(building,campus.value);
      week.onchange=building.onchange=query;
      start.onchange=()=>{end.value=start.value;paint();};
      day.onchange=end.onchange=seats.onchange=paint;
      return options(campus,'');
    });
  }
  return {...life(()=>{
    for(const id of ['btnFree','nowFree','rowFree'])on(id,open);
    listen('account:changed',close);
  }),open};
}
