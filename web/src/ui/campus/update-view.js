import {decideClientUpdate} from '../../api/client.js';
import {ui,client} from './shared.js';

export function downloadError({url,sha256}){
  if(!/^[a-f0-9]{64}$/i.test(sha256||''))return '未获取到可信安装包指纹，请去官网下载页更新';
  if(!/^https:\/\/[^\s]+$/i.test(url))return '下载地址不可用，请去官网下载页更新';
  return '';
}
export function initUpdateView(ctx){
  const {$,on,listen,life,toast,cleanup,native}=ui(ctx);
  let model,serial=0,busy=false,downloading=false;
  function show(text){const el=$('updGroup');el.textContent=text;el.style.display=text?'block':'none';}
  function result({ok,message}){
    if(!downloading)return;
    downloading=false;
    const text=ok===true?'已打开系统安装器，请在系统弹窗里完成安装（若未看到弹窗，请检查是否允许『安装未知应用』）':message||'下载失败，请检查网络';
    show(text);if(!$('upd').classList.contains('on'))toast(text);
    $('updGo').textContent=ok===true?'重新下载':'重试';
  }
  function install(){
    if(!model||downloading)return;
    const error=downloadError(model);if(error)return show(error);
    downloading=true;show('正在下载安装包…');$('updGo').textContent='下载中…';
    try {native('downloadAndInstall',model.url,model.sha256);}
    catch {result({ok:false,message:'无法开始下载，请检查网络或从官网更新'});}
  }
  function back(){
    if(!$('upd').classList.contains('on'))return false;
    if(!model.force){
      if($('updMute').checked)ctx.storage.writeRaw('campus_muted',model.url);
      $('upd').classList.remove('on');
    }
    return true;
  }
  async function checkUpdate(manual=true){
    if(busy||downloading)return;
    const id=++serial;busy=true;
    const hint=$('updJumpVer');if(manual)hint.textContent='正在检查…';
    try {
      const cfg=await ctx.api.getConfig();if(id!==serial)return;
      if(!cfg.ok)throw Error(cfg.kind==='timeout'?'网络超时，请稍后再试':'检查失败，请检查网络后重试');
      model=decideClientUpdate(cfg,client(ctx));
      if(!model.needUpdate){$('upd').classList.remove('on','force');if(manual)toast('已是最新版本');return;}
      if(!manual&&!model.force&&cfg.updPolicy!=='nag'&&model.url&&ctx.storage.readRaw('campus_muted')===model.url)return;
      $('updTtl').textContent=model.force?'请更新后继续使用':'发现新版本';
      $('updVer').textContent=`当前 ${client(ctx).version} → ${cfg.latest?.version||'新版'}`;
      $('updNotes').textContent=model.notes||'暂无更新说明';
      $('updMute').checked=false;$('updCheckWrap').style.display=model.force||cfg.updPolicy==='nag'?'none':'';
      $('updGo').textContent='下载更新';show(downloadError(model));
      $('upd').classList.toggle('force',model.force);$('upd').classList.add('on');
    }catch(e){if(manual&&id===serial)toast(/网络/.test(e.message)?e.message:'检查失败，请检查网络后重试');}
    finally{if(id===serial){busy=false;hint.textContent=`v${client(ctx).version} ›`;}}
  }
  return {...life(()=>{
    on('rowUpd',()=>checkUpdate());on('gateUpd',()=>checkUpdate());on('updGo',install);on('updLater',back);
    listen('update:apk-result',result);
    listen('update:apk-progress',n=>{if(downloading&&Number.isFinite(+n))show(`已下载 ${Math.min(100,Math.max(0,+n))}%`);});
    const timer=setTimeout(()=>{if(!serial)checkUpdate(false);},650);
    cleanup.push(()=>{clearTimeout(timer);serial++;busy=downloading=false;$('upd').classList.remove('on','force');});
  }),check:checkUpdate,handleBack:back};
}
