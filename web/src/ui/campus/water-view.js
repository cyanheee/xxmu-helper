import {ui,check,parse} from './shared.js';

const live=s=>['unlocking','running','stopping','unconfirmed'].includes(s.phase);
export function waterLabel(s){
  if(s.phase==='unconfirmed') return '停水尚未确认！请查看机身指示灯与出水流，如仍在出水请立即再点下方停止或直接按机身停止键';
  if(s.phase==='done' && s.confirmed) return '放水结束 · 已确认设备停止';
  if(s.status===6 || s.phase==='failed') return '设备故障，请立即到机身核对';
  if(s.phase==='stopping') return '正在确认停水，请留意水流';
  if(s.status===2) return '出水中';
  return s.error || (s.phase==='unlocking'?'正在解锁':'请核对机身，等待设备反馈');
}
async function decode(ctx,file){
  const {doc}=ctx;
  let qr=await ctx.loadJsQr?.() || doc.defaultView.jsQR;
  if(!qr){
    await new Promise((resolve,reject)=>{
      const tag=doc.createElement('script'); tag.src='jsQR.js'; tag.onload=resolve;
      tag.onerror=()=>reject(Error('扫码组件加载失败，请改填机器码')); doc.head.append(tag);
    });
    qr=doc.defaultView.jsQR;
  }
  const img=await createImageBitmap(file), canvas=doc.createElement('canvas');
  const ratio=Math.min(1,1800/Math.max(img.width,img.height));
  canvas.width=img.width*ratio; canvas.height=img.height*ratio;
  const c=canvas.getContext('2d'), {width,height}=canvas;
  c.drawImage(img,0,0,width,height); img.close();
  const code=qr(c.getImageData(0,0,width,height).data,width,height)?.data;
  if(!code) throw Error('没识别到二维码，请裁剪清晰图片或手动输入');
  return code;
}
export function initWaterView(ctx){
  const {water:w,storage,clock}=ctx;
  const {$,node,line,field,button,on,listen,life,ask,native,toast,cleanup}=ui(ctx);
  let timer,visible=false,rate,guardSec=+(storage.readRaw('water_guard')||60),tick;
  function leave(){
    if(visible && live(w.state())) toast('后台看护仍开着，可在工具卡查看');
    visible=false; clearInterval(timer);
  }
  function status(s=w.state()){
    const box=$('waterLive'); box.replaceChildren(); clearInterval(timer);
    box.style.display=s.phase==='idle'?'none':'block';
    if(s.phase==='idle')return;
    $('waterDevCard').style.display='block';
    const warning=s.phase==='unconfirmed'||s.phase==='failed'||s.status===6;
    line(box,waterLabel(s),warning?'campus-alert':'campus-text').setAttribute('role',warning?'alert':'status');
    if(live(s)){
      button(box,'停止出水',()=>w.stop(),'btn campus-danger').dataset.urgent='1';
      line(box,'看护持续监测中 · 后台看护仍开着，可在工具卡查看');
    }
    const info=line(box,'','campus-text');
    const bar=s.guardSec>0 && live(s)?node(box,'progress'):null;
    tick=()=>{
      const seconds=Math.max(0,Math.floor((live(s)?clock.nowMs()-s.startedAt:s.elapsedMs||0)/1000));
      info.textContent=`本次 ${seconds} 秒`+(+rate.value>0?` · 估算 ${Math.round(seconds*rate.value)} 毫升`:'');
      if(bar){
        bar.max=s.guardSec; bar.value=Math.max(0,s.guardSec-seconds); bar.style.width='100%';
        info.textContent+=` · 防忘关剩余 ${bar.value} 秒`;
      }
    };
    tick(); if(visible && live(s)) timer=setInterval(tick,1000);
    if(s.phase==='done' && s.confirmed){
      line(box,`结算值 ${s.amount??'待出账'}，单位以胖乖账单为准`);
      button(box,'查看账单与支付',async()=>{
        const r=check(await w.payment()); if(r.paid) toast('账单已支付'); else native('openInApp',r.url);
      });
    }
    if(!live(s)) button(box,'核对其他看护记录',()=>w.resumeNext());
  }
  function devices(rows){
    const list=$('waterDevList'); list.replaceChildren();
    if(!rows.length) line(list,'没有找到设备，请扫码或输入机器码。');
    for(const d of rows){
      node(list,'strong',`${d.name} · ${d.sn}`); line(list,[d.org,d.tel].filter(Boolean).join(' · '));
      if(!w.devices().some(x=>x.id===d.id)){ button(list,'添加这台机器',()=>bind(d.sn)); continue; }
      for(const f of d.functions) button(list,`${f.name} · 解锁出水`,async()=>{
        if(await ask('确认出水口',`${d.name} · ${f.name}，请在机器旁操作。${guardSec?guardSec+' 秒后自动发出停止指令':'未设防忘关，请及时手动停止'}。`)){
          check(await w.unlock(d.id,f.id,{guardSec})); status();
        }
      },'btn');
      button(list,'移除设备',async()=>{if(await ask('移除设备',d.name)){check(w.unbind(d.id));refresh();}},'pill');
    }
  }
  function refresh(){
    const logged=!!storage.readRaw('water_token');
    $('waterNotLogin').style.display=logged?'none':'block';
    for(const id of ['waterLogged','waterDevCard']) $(id).style.display=logged?'block':'none';
    $('waterWho').textContent='胖乖生活 · 已登录'; $('waterCnt').textContent=w.devices().length+' 台';
    devices(w.devices()); status();
  }
  async function bind(raw){check(await w.bind(raw)); $('waterAddBox').style.display='none';refresh();}
  function tokenLogin(token){
    if(live(w.state()) || !token) return toast('请核对登录凭证及看护状态');
    check(storage.writeRaw('water_token',token)); refresh();
  }
  function setup(){
    const extra=node($('waterNotLogin')),settings=node(null);
    $('waterDevCard').prepend($('waterLive')); $('waterTarget').after(settings);
    cleanup.push(()=>{extra.remove();settings.remove();clearInterval(timer);});
    rate=field(settings,'估算流速（毫升/秒，按实测填写，仅供参考）',storage.readRaw('water_rate')||'','number');
    rate.oninput=()=>{storage.writeRaw('water_rate',rate.value);tick?.();};
    const search=field(settings,'附近设备 / 已绑定设备，按名称或机器码查找');
    button(settings,'查找设备',async()=>devices(await w.search(search.value.trim())));
    for(const b of $('waterTarget').children){
      b.classList.toggle('on',+b.dataset.sec===guardSec);
      on(b,()=>{guardSec=+b.dataset.sec; storage.writeRaw('water_guard',String(guardSec));
        for(const other of b.parentNode.children) other.classList.toggle('on',other===b);});
    }
    line(extra,'也可在胖乖官方网页完成短信登录，登录后返回本页读取登录凭证。请勿将凭证交给他人。');
    button(extra,'胖乖官方网页登录',()=>native('openWaterCapture','https://h5.qiekj.com/'));
    const token=field(extra,'手动输入胖乖登录凭证','','password');
    button(extra,'使用凭证登录',()=>{tokenLogin(token.value.trim());token.value='';});
    on('waterSendCode',async()=>{check(await w.sendCode($('waterPhone').value.trim()));toast('验证码已发送');});
    on('waterLogin',async()=>{check(await w.login($('waterPhone').value.trim(),$('waterCode').value.trim()));$('waterCode').value='';refresh();});
    on('waterLogout',()=>{if(!w.logout()) return toast('请先确认停水');refresh();});
    on('waterAdd',()=>{$('waterAddBox').style.display='block';});
    on('waterScan',()=>ctx.bridge.has('scanQr')?native('scanQr'):$('waterFile').click());
    on('waterPick',()=>$('waterFile').click());
    on('waterFile',async e=>{const file=e.target.files[0];e.target.value='';if(file)await bind(await decode(ctx,file));},'change');
    on('waterPasteOk',()=>bind($('waterPaste').value));
    listen('native:qr-text',text=>{if(text)bind(text).catch(e=>toast(e.message));});
    listen('native:water-capture',raw=>{
      try {const x=parse(raw),ls=parse(x.ls||{});tokenLogin(ls.token||ls.accessToken||x.token);}
      catch {toast('没有读到登录凭证，请改用短信登录');}
    });
    listen('water:changed',status); refresh();
  }
  return life(setup,refresh,leave,()=>{visible=true;refresh();});
}
