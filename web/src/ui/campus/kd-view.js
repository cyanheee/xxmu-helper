import {buildIdentityCodeView} from '../../adapters/kd.js';
import {ui,parse,reason,check,dateText} from './shared.js';

const platforms={
  tb:['淘宝','cainiao','https://page.cainiao.com/cn-app-web/identity-code/index.html'],
  pdd:['拼多多','pdd','https://m.pinduoduo.net/mdkd/package?tab=ID_CODE'],
  jd:['京东','jd','https://convenient-h5.jd.com/identityCode'],
  dy:['抖音','douyin','https://www.douyin.com/']
};
export function recognize(text,timeMs){
  const code=text.match(/(?:取件码|提货码|凭|取货码|取件密码)[为是：:\s]*([\da-zA-Z-]{3,18})/)?.[1];
  if(!code)return null;
  return {code,station:text.match(/(?:已到|放在|至|到达|存放于)([^，。；,]{2,35})/)?.[1]||'',platform:text.match(/【([^】]+)】/)?.[1]||'',timeMs};
}
export function initKdView(ctx){
  const {kd,gateFlow,storage}=ctx;
  const {$,node,button,field,line,tick,card,sheet,ask,toast,on,listen,life,native,copy,cleanup}=ui(ctx);
  let identity,list,trace,smsStatus,key='tb',request=0,waiting;
  function showIdentity(){
    identity.replaceChildren();
    const nav=node(identity,'div','','campus-grid');
    for(const [id,[name]] of Object.entries(platforms))button(nav,name,()=>{key=id;showIdentity();},'pill'+(id===key?' accent':''));
    const [name,mode,url]=platforms[key];
    const raw=storage.read('kd_cache',{}).value?.[key] || (key==='tb' && storage.read('kd_pin_tb').value) || {};
    const view=buildIdentityCodeView(raw);
    const paint=p=>{
      if(view.image){const img=node(p,'img','','campus-photo'); img.src=view.image; img.alt=name+'身份码';}
      if(view.code)line(p,view.code,'campus-code');
    };
    paint(identity);
    if(view.image||view.code){
      line(identity,`${name} · ${dateText(raw.updated)}，请核对是否过期`);
      button(identity,'放大',()=>sheet(name+'身份码',paint),'pill');
      if(view.code)button(identity,'复制',()=>copy(view.code),'pill');
    }
    button(identity,view.action||'打开官方 App',()=>native('openKdApp',key),'btn');
    button(identity,'从官方页获取身份码',()=>{waiting=key;native('openKdFor',url,name+' · 身份码',mode,'__onKdDone');});
  }
  function capture(raw){
    const id=waiting; waiting=null;
    if(!id)return;
    try {
      const data=parse(parse(raw));
      if(!data.ok)return toast(data.why||'未获取身份码，请打开官方应用查看');
      const {code,barcode}=data,updated=ctx.clock.nowMs();
      if(code||barcode)check(storage.write('kd_cache',{...storage.read('kd_cache',{}).value,[id]:{code,barcode,updated}}));
      kd.pickups((data.parcels||[]).map(x=>({...x,platform:platforms[id][0],timeMs:x.timeMs||updated})));
      refresh();
    }catch {toast('身份码读取失败，请在官方应用核对');}
  }
  function pickups(){
    const {active,archived}=kd.pickups();list.replaceChildren();
    line(list,`待取 ${active.length} 件 · 保留最近 30 天`);
    for(const row of [...active,...archived]){
      const done=archived.includes(row);
      if(row===archived[0])node(list,'h3','已取件');
      line(list,row.code,done?'campus-text':'campus-code');
      line(list,[row.station||'站点待核对',row.platform,row.waybillTail&&'尾号 '+row.waybillTail,dateText(row.timeMs)].filter(Boolean).join(' · '));
      button(list,done?'撤销已取':'标记已取',()=>{check(done?kd.undo(row):kd.archive(row));pickups();},'pill');
    }
  }
  function showTrace(data){
    trace.replaceChildren(); if(!data)return;
    if(!data.ok)return line(trace,reason(data),'campus-warn');
    line(trace,`${data.courier||'运单'} · ${data.num} · ${dateText(data.at)}`);
    for(const x of data.items)line(trace,typeof x==='string'?x:`${x.time||''} ${x.context||x.desc||''}`,'campus-text');
  }
  function refresh(){showIdentity();pickups();}
  function smsResult(r){
    smsStatus.textContent=r?.ok?'已更新取件信息':reason(r);pickups();
  }
  async function read(){
    const first=await gateFlow.requestOptionalPermission('sms');
    if(first.stage==='rationale'){
      const agreed=await ask('读取取件短信',first.rationaleText);
      const result=await gateFlow.confirmOptionalPermission('sms',{agreed});
      if(!agreed)return;
      if(!result.granted && result.reason!=='no-native-requester')return toast('未获得授权，也可手动粘贴短信');
    }else if(!first.granted)return toast('未授权，可手动粘贴短信');
    const r=parse(await check(kd.readSms()).value);
    if(r.pending || r.needPerm) smsStatus.textContent=r.needPerm?'请在系统弹窗中确认权限':'正在本机识别…';
    else smsResult(kd.handleSms(r));
  }
  function setup(){
    const root=$('tab-kd');root.replaceChildren();
    cleanup.push(()=>{request++;waiting=null;root.replaceChildren();});
    on('topKd',()=>ctx.router.go('kd'));
    button(root,'‹ 返回',()=>ctx.router.back(),'crumb-back');
    identity=node(card(root,'身份码'));
    const box=card(root,'取件清单');
    list=node(box);smsStatus=line(box,'');
    button(box,'读取本机取件短信',read,'btn');
    const paste=field(box,'手动粘贴一条取件短信识别','','area');
    button(box,'识别并预览',()=>{
      const data=recognize(paste.value,ctx.clock.nowMs());
      if(!data)return toast('未找到取件码，请检查短信是否包含“取件码：…”');
      sheet('核对取件信息',(p,h)=>{
        const code=field(p,'取件码',data.code),station=field(p,'站点或柜号',data.station),platform=field(p,'快递公司',data.platform);
        button(p,'确认保存',()=>{
          if(!code.value.trim())return toast('请填写取件码');
          kd.pickups([{...data,code:code.value.trim(),station:station.value,platform:platform.value}]);
          paste.value='';pickups();h.close();
        },'btn');
      });
    });
    const panel=card(root,'查单号轨迹');
    const num=field(panel,'运单号'),phone=field(panel,'手机号',storage.readRaw('kd_phone')||'','tel');
    line(panel,'用于本机识别与在你主动授权时辅助查件，不会自动上传');
    button(panel,'保存手机号',()=>{
      if(phone.value && !/^1[3-9]\d{9}$/.test(phone.value))return toast('请核对手机号');
      check(storage.writeRaw('kd_phone',phone.value));toast('已保存到本机');
    },'pill');
    const allow=tick(panel,'本次允许提供手机号尾号/全号给快递查询服务核验');
    button(panel,'查询轨迹',async()=>{
      const id=++request,bill=num.value.trim(),mobile=phone.value.trim(),optIn=allow.checked;allow.checked=false;
      trace.textContent='查询中…';
      let r=optIn?null:await kd.query(bill);
      if(id!==request)return;
      if(optIn||(!r?.ok && /手机号|尾号/.test(reason(r)))){
        if(!/^1[3-9]\d{9}$/.test(mobile)){trace.textContent='需要手机号校验，请填完整手机号再查询';return;}
        if(!await ask('本次提供完整手机号？',`将把尾号 ${mobile.slice(-4)} 的完整手机号和单号发给快递100，用于本次运单核验。取消后不发送手机号。`)){
          trace.textContent='已取消手机号核验';return;
        }
        if(id!==request)return;
        r=await kd.query(bill,{allowPhone:true,phone:mobile});
      }
      if(id===request)showTrace(r);
    },'btn');
    button(panel,'清空轨迹',()=>{request++;kd.clear();showTrace();});
    trace=node(panel);showTrace(kd.init().trace);refresh();
    listen('native:sms-result',smsResult);listen('native:kd-done',capture);
  }
  return life(setup,refresh);
}
