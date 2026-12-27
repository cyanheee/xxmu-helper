import {ui,reason,dateText} from './shared.js';

export const roomName=r=>r?.label || r?.rv || '未绑定房间';
export function initElecView(ctx){
  const api=ctx.elec;
  const {$,line,node,button,on,sheet,life,ask,toast,native,listen,close}=ui(ctx);
  function refresh(){
    const data=api.cached();
    $('elecEntryOdd').textContent=data?.odd??'--';
    $('elecEntryRoom').textContent=roomName(data?.room);
    $('elecEntrySub').textContent=data?'上次查询 · '+dateText(data.at):'查看电量与绑定房间 ›';
  }
  function openPanel(){
    sheet('宿舍空调与电费',(body,h)=>{
      let revision=0;
      function home(message=''){
        revision++; body.replaceChildren(); refresh();
        const data=api.cached();
        if(message) line(body,message,'campus-warn');
        line(body,roomName(data?.room),'campus-text');
        if(data){
          line(body,`剩余 ${data.odd} 度`,'campus-code'); line(body,'缓存于 '+dateText(data.at));
          for(const day of data.weekuselist||[]) line(body,`${day.date} · 用电 ${day.dayuse} 度`);
          button(body,'查询余额',async()=>{
            const rev=revision,r=await api.query();
            if(h.isCurrent()&&rev===revision) home(r.ok?'':reason(r));
          },'btn');
          button(body,'解绑当前旧房',async()=>{
            if(!await ask('确认解绑当前旧房？',roomName(data.room)+'，解绑后需重新绑定才能查询。',true)||!h.isCurrent())return;
            const r=await api.unbind(data.room.rv);
            if(h.isCurrent()) home(r.ok?'已解绑':reason(r));
          });
        }
        button(body,data && !/未绑定/.test(message)?'换房绑定':'去绑定房间',()=>choose([]),'btn');
        button(body,'缴费说明',()=>{
          revision++; body.replaceChildren();
          line(body,'打开完美校园，选择电费缴费，核对校区、宿舍与空调房间号，再确认金额。缴费后返回刷新余额。','campus-text');
          button(body,'打开完美校园',()=>native('openApp','com.newcapec.mobile.ncp'),'btn');
          button(body,'返回',()=>home());
        });
      }
      async function choose(path){
        const rev=++revision,level=path.length;
        body.replaceChildren();
        const back=button(body,'返回',()=>level?choose(path.slice(0,-1)):home(),'pill');
        const label=path.map(x=>x.name||x.id).join(' / ');
        line(body,label,'campus-text');
        const msg=line(body,'正在加载…');
        if(level===4){
          msg.textContent='确认房间后会查询一次余额。旧房不会自动解绑。';
          button(body,'确认绑定',async()=>{
            back.disabled=true; msg.textContent='绑定并验证中...';
            try {
              const [z,b,f,r]=path.map(x=>String(x.id));
              const result=await api.bind({z,b,f,r,label});
              if(!h.isCurrent()||revision!==rev)return;
              if(result.ok) home('绑定成功，已验证房间电量');
              else msg.textContent=reason(result)+'。已保留原房间记录。';
            } finally {back.disabled=false;}
          },'btn');
          return;
        }
        const result=await api.list(level,path.at(-1)?.id);
        if(!h.isCurrent()||revision!==rev)return;
        if(!result.ok){msg.textContent=reason(result);button(body,'重试',()=>choose(path));return;}
        msg.textContent=result.data.length?'选择'+['校区','楼栋','楼层（请核对空调）','房间'][level]:'没有可选项，请返回核对';
        const grid=node(body,'div','','campus-grid');
        for(const x of result.data) button(grid,x.name||x.id,()=>choose([...path,x]),'pill');
      }
      home();
    });
  }
  return {...life(()=>{
    on('elecCard',openPanel);
    on('elecRefresh',async e=>{
      e.stopPropagation(); if(!api.cached()) return openPanel();
      const r=await api.query(); refresh();
      if(!r.ok){toast(reason(r));if(r.meta?.unbound) openPanel();}
    });
    listen('account:changed',()=>{close();refresh();});refresh();
  },refresh),open:openPanel};
}
