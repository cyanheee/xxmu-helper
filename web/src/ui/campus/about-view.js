import {renderPrivacyPolicyHtml,renderPrivacyPolicyText} from '../privacy-policy.js';
import {ui,check,client,dateText,parse} from './shared.js';

const sources={chaoxing:'学习通',xxt:'学习通',yuketang:'雨课堂',ykt:'雨课堂',zhihuishu:'智慧树',xiqueer:'喜鹊儿',jw:'教务',grades:'成绩',schedule:'课表'};
const reasons={nologin:'未登录',auth:'需要登录',manual:'仅手动刷新',backoff:'稍后重试',fresh:'缓存有效',timeout:'超时',network:'网络异常',structure:'数据格式变化',challenge:'需验证'};
const mask=id=>/^\d{6,20}$/.test(id)?id.slice(0,2)+'****'+id.slice(-3):'未登记';
export function diagnostic(version,id,records=[]){
  const rows=records.slice(-10);
  const text=['河医大助手 '+(/^\d+(\.\d+){1,3}$/.test(version)?version:'版本未知'),'学号：'+mask(id),rows.length?`自动刷新（最近 ${rows.length} 条）`:'自动刷新：还没有记录'];
  for(const r of rows){
    text.push(dateText(r.at));
    for(const x of r.results||[])text.push(`${sources[x.id]||'其他来源'}：${x.ok?'成功':reasons[x.kind]||'失败'}`);
    for(const x of r.skipped||[])text.push(`${sources[x.id]||'其他来源'}：跳过，${reasons[x.reason]||'暂不可用'}`);
  }
  return text.join('\n');
}
export function initAboutView(ctx){
  const {authFlow:auth,router,storage}=ctx;
  const {$,card,node,line,button,field,tick,on,listen,life,ask,native,copy,sheet,toast,cleanup}=ui(ctx);
  let pending,progress;
  function refresh(){
    const s=auth.getState(),version='v'+client(ctx).version;
    $('aboutVer').textContent=version;$('aboutJumpVer').textContent=version+' ›';
    $('aboutLic').textContent=({anonymous:'未登录',offline_local:'离线可用',verified:'已验证',denied:'已停用',expired:'已过期'})[s.status]||'待验证';
    $('aboutLicId').textContent=mask(s.id);$('aboutNet').textContent=dateText(s.lastCheck);
    $('aboutVerified').textContent=s.status==='verified'?'已核对':'待核对';
    const tut=$('rowTut')?.querySelector('.v');if(tut)tut.textContent=ctx.tutorial?.pages?.length?`${ctx.tutorial.pages.length} 页 ›`:'查看教程 ›';
  }
  function preview(title,text,label){
    sheet(title,p=>{
      if(!text)return line(p,'还没有记录');
      if(title==='诊断预览')line(p,'已隐藏你的学号与敏感参数，请检查后再发送');
      else line(p,'原始记录可能包含个人信息，请勿直接公开。','campus-warn');
      const box=field(p,title,text,'area');box.rows=10;box.readOnly=true;
      button(p,label,()=>copy(box.value),'btn');
    });
  }
  function register(correct){
    const old=auth.getState().id;
    sheet(correct?'学号输错了更正':'重新填写学号',(p,h)=>{
      line(p,correct?`当前学号：${old||'未登记'}，请核对后再更正。`:'换人使用会清除原会话，旧数据待核验。交给别人前建议先备份并清空本机数据。');
      const id=field(p,'新学号');id.inputMode='numeric';
      button(p,'核对学号',async()=>{
        const newId=id.value.trim();if(!/^\d{6,20}$/.test(newId)||newId===old)return toast('请核对新学号');
        if(!await ask('确认登记？',`新学号：${newId}，将退出原会话并重新核验。`,true)||!h.isCurrent())return;
        const {uiHints}=check(await auth.reRegister({newId}));h.close();refresh();
        ctx.bus.emit('campus:registration',uiHints);
        await ctx.pop.alert({title:'请重新核验',text:[uiHints.clearSensitiveDom&&'请清除旧账号页面中的敏感信息',uiHints.reloadCachedSchedule&&'重新载入缓存课表',uiHints.suppressAutoSyncUntilVerified&&'归属核验完成前暂停自动同步'].filter(Boolean).join('；')});
      },'btn');
    });
  }
  function wipe(){
    if(pending)return toast('正在清理…');
    sheet('清空本机全部数据',(p,h)=>{
      const f=storage.read('focus',{log:{}});
      const summary=`待办 ${ctx.todoStore.list().todos?.length??'未知'} 条、专注记录 ${f.status==='corrupt'?'未知':Object.keys(f.value.log||{}).length} 天、成绩 ${ctx.gradesStore.load().list?.length??'未知'} 门，以及本机账号、课表、设置、闹钟与桌面小组件数据、下载缓存。`;
      line(p,summary,'campus-text');line(p,'无法确认备份是否完整。请先备份，删除后无法恢复。','campus-alert');
      button(p,'先备份与导出',()=>{h.close();$('rowExport').click();});
      const external=tick(p,'同时清理应用外部目录的导入文件'),agree=tick(p,'我已了解数据不可恢复');
      button(p,'继续清空',async()=>{
        if(!agree.checked)return toast('请先确认已了解数据不可恢复');
        const includeExternal=external.checked;
        if(!await ask('最后确认：永久清空？',summary+(includeExternal?'同时删除外部导入文件。':'保留外部导入文件。'),true)||!h.isCurrent()||pending)return;
        pendingSheet=h;
        Promise.resolve(auth.wipeAllData({confirm:true,includeExternal})).then(r=>{
          const res=r&&r.result&&typeof r.result==='object'?r.result:r;
          if(res&&typeof res.ok==='boolean'&&res.requestId){ if(!pending)pending=res.requestId; finish(res); }
          else if(r&&r.timeout){ pending=null; progress.textContent='清理超时，请核对后再试'; toast(progress.textContent); }
        }).catch(()=>{ pending=null; toast('清理请求失败，请重试'); });
      },'btn campus-danger');
    });
  }
  let pendingSheet;
  function finish(raw){
    const r=parse(raw);if(!pending||pending!==r.requestId)return;
    pending=null;pendingSheet.close();pendingSheet=null;
    progress.textContent=r.ok===true?'清理完成，请重新打开应用':'部分数据未清理，请重试，交给他人前请核对';
    toast(progress.textContent);if(r.ok===true)ctx.bus.emit('campus:wiped',r);
  }
  function setup(){
    on('rowAbout',()=>router.go('about'));on('aboutBack',()=>router.back());
    const extra=card($('tab-about'),'隐私与本机数据');cleanup.push(()=>extra.remove());
    button(extra,'隐私政策',()=>sheet('隐私政策',p=>{
      node(p).innerHTML=renderPrivacyPolicyHtml();button(p,'复制政策文本',()=>copy(renderPrivacyPolicyText()));
    }));
    $('btnShowCrash').textContent='查看并复制崩溃日志';
    on('btnShowCrash',()=>preview('崩溃日志',native('crashLog'),'复制崩溃日志'));
    on('btnCopyDiag',()=>preview('诊断预览',diagnostic(client(ctx).version,auth.getState().id,ctx.hub.autoDiag()),'复制并去群里反馈'));
    for(const [id,key] of [['btnShowHwRaw','homework'],['btnShowKbRaw','schedule']])on(id,()=>preview($(id).textContent,ctx.readDiagnosticRaw?.(key)||storage.readRaw(key),'复制原文'));
    on('lnkQQ',()=>copy($('lnkQQ').textContent));on('lnkMail',()=>copy($('lnkMail').textContent));
    on('btnMail',()=>native('openUrl','mailto:'+$('lnkMail').textContent));
    on('btnRecheck',async()=>{check(await auth.recheck({force:true}));refresh();toast('已复核');});
    on('btnClearCheck',async()=>{if(await ask('重置核对记录？','退出当前会话，保留本机个人数据，需重新登记。',true))check(auth.reRegister({}));});
    $('btnReauth').textContent='重新填写学号';on('btnReauth',()=>register(false));
    button(extra,'学号输错了更正',()=>register(true));
    on('btnLogout',async()=>{
      if(await ask('退出教务登录？','只清除教务登录 Cookie，不影响学习通、雨课堂登录，保留本地课表。')){
        native('clearCookieForDomain','qgjw.hamu.edu.cn');toast('已请求清除教务登录');
      }
    });
    $('btnExit').textContent='退出本软件账号（保留个人数据）';
    on('btnExit',async()=>{
      if(await ask('退出本软件账号？','清除登录票据/会话与管理临时口令；保留你的待办、专注记录、成绩与课表指令。')){check(await auth.signOut());refresh();}
    });
    button(extra,'清空本机全部数据（交给别人/彻底重置）',wipe,'btn campus-danger');
    progress=line(extra,'');listen('native:wipe-start',d=>{const id=d&&d.requestId;if(!id||pending)return;pending=id;progress.textContent='正在清理…';ctx.bus.emit('campus:wiping');ctx.bus.emit('campus:wipe-start',pending);if(pendingSheet&&pendingSheet.isCurrent()){const b=pendingSheet.bodyEl||$('sheet');if(b){b.replaceChildren();line(b,'正在清理…');}}});listen('native:wipe-result',finish);listen('auth:changed',refresh);refresh();
  }
  return life(setup,refresh);
}
