import {createApiClient,DEFAULT_BASE_URLS} from '../../api/client.js';
import {ui,check,dateText,reason} from './shared.js';
import {releasePanel} from './admin-release.js';

// Worker 登录缺省只签发审核权限。沿用客户端的会话、重试及 opId 管理。
export function createCampusApi(options={}){
  const send=options.fetchImpl||fetch, base=(options.baseUrls?.[0]||DEFAULT_BASE_URLS[0]).replace(/\/+$/,'');
  let scope='review';
  const api=createApiClient({...options,fetchImpl(url,opts){
    if(url.endsWith('/v1/admin/login'))opts={...opts,body:JSON.stringify({...JSON.parse(opts.body),scope})};
    return send(url,opts);
  }});
  return {...api,adminLogin(password,requested='review'){
    scope=requested;return api.adminLogin(password);
  },async adminBinary(path,file){
    const token=api.getAdminSession()?.token;
    if(!token||!/^\/(photo\/raw|upload)\?/.test(path))throw Error('请重新验证管理身份');
    const headers={Authorization:'Bearer '+token};
    if(file)headers['Content-Type']='application/octet-stream';
    const res=await send(base+'/v1/admin'+path,{headers,method:file?'POST':'GET',body:file,redirect:'error'});
    if(!res.ok)return {ok:false,http:res.status,msg:(await res.json().catch(()=>null))?.error||`请求失败（${res.status}）`};
    return file?res.json():{ok:true,blob:await res.blob()};
  }};
}

export const sourceLabel=s=>s==='ticket'?'服务端验票':s==='admin'?'管理员录入':'自报待核对';
export async function batches(post,path,progress){
  let n=0,r;
  do {
    r=check(await post(path,{batchProtocol:'v2',...(r?.batchId?{batchId:r.batchId}:{})},{idempotentRetry:true}));
    progress(`已处理 ${++n} 批`);
  } while(r.hasMore);
  return r;
}

export function orphanConfirmation(preview){
  if(preview?.warning) throw Error('图库索引需要人工核对，已停止清理。');
  if(!preview?.preview||typeof preview.token!=='string'||!preview.token)throw Error('清理预览已失效，请重新扫描。');
  return {act:'orphan',confirm:true,token:preview.token};
}

function feedback(p,{node,line,button,field,ask,call,post}){
  const total=line(p,''),list=node(p),seen=new Set();let offset=0;
  async function load(){
    const r=await call('adminListFeedback',{offset,limit:40});
    offset+=r.rows.length;total.textContent=`共 ${r.total} 条 · 已加载 ${offset} 条`;
    more.hidden=!r.rows.length||!(r.hasMore||offset<r.total);
    for(const x of r.rows){
      const {k}=x;if(seen.has(k))continue;seen.add(k);
      const item=node(list,'details');node(item,'summary',x.gone?'原文已失效':x.text,'campus-text');
      line(item,[dateText(x.at),x.id,x.contact,x.read?'已读':'未读'].filter(Boolean).join(' · '));
      if(!x.gone){
        const reply=field(item,'公开回复',x.reply,'area');
        line(item,'此内容将公开显示，请勿包含个人敏感信息','campus-warn');
        button(item,'发布回复',async()=>{
          const text=reply.value.trim();if(!text)throw Error('请填写回复');
          if(await ask('确认公开回复？',text)){await post('feedback',{k,reply:text});line(item,'回复已发布');}
        });
        button(item,'标为已读',async()=>{await post('feedback',{k});line(item,'已读');});
      }
      button(item,'删除留言',async()=>{
        if(!await ask('删除这条留言？',x.text||k,true))return;
        await post('feedback',{act:'del',k});offset=0;seen.clear();list.replaceChildren();await load();
      });
    }
  }
  const more=button(p,'加载更多',load);more.hidden=true;return load();
}

function users(p,{node,line,button,field,ask,call,post,toast}){
  const ids=field(p,'学号（批量操作用空格分隔）');
  const actions=node(p,'div','','campus-grid'),devices=node(p);
  let rev=0,cursor;
  async function show(id){
    const n=++rev;devices.replaceChildren();
    const r=await post('devices',{id});if(n!==rev)return;
    line(devices,`${id} · ${r.rows.length} 台设备`);
    for(const d of r.rows){
      line(devices,`${d.tag||'未命名'} · ${d.deviceKey||d.fp}`,'campus-text');
      if(d.deviceKey)button(devices,'解绑此设备',async()=>{
        if(await ask('确认解绑设备？',`${id} · ${d.tag||''} · ${d.deviceKey}`,true)&&n===rev){
          await post('revoke-device',{id,deviceKey:d.deviceKey});await show(id);
        }
      });
    }
  }
  button(actions,'查看设备',()=>show(ids.value.trim()),'pill');
  for(const [path,label] of Object.entries({grant:'开通',ungrant:'取消开通',revoke:'停用',unrevoke:'解除停用',unbind:'解绑全部设备'})){
    button(actions,label,async()=>{
      const values=ids.value.trim().split(/\s+/);if(!values.every(v=>/^\d{6,20}$/.test(v)))throw Error('请核对学号');
      if(await ask(`确认${label}？`,values.join('、'),true)){await post(path,{ids:values});toast('操作完成，请刷新名单');}
    },'pill');
  }
  const total=line(p,''),list=node(p);
  async function load(){
    const r=await call('adminGet','list',{query:{limit:100,cursor:cursor||'0'}});
    total.textContent=`共 ${r.totalCount} 人 · 冲突 ${r.conflictCount??'未知'}${r.totalCount>=5000?' · 已达 5000 人上限':''}`;
    cursor=r.cursor;more.hidden=!r.hasMore||!cursor;
    for(const x of r.rows)button(list,`${x.id} · ${sourceLabel(x.source)}${x.revoked?' · 已停用':''}`,()=>{ids.value=x.id;ids.scrollIntoView();return show(x.id);},'row click');
  }
  const more=button(p,'加载下一页',load);return load();
}

async function photos(p,{call,post,button,line,field,node,ask,release}){
  const r=await call('adminGet','photos'),rows=r.rows.sort((a,b)=>Number(b.st==='p')-Number(a.st==='p'));
  const panel=node(p),scan=node(p);let index=0,rev=0,url;
  function clear(){rev++;if(url)URL.revokeObjectURL(url);url=null;}
  release(clear);
  async function draw(next){
    clear();panel.replaceChildren();if(!rows.length)return line(panel,'暂无图片');
    const n=rev;index=(next+rows.length)%rows.length;
    const {k,cap,st,rot}=rows[index];line(panel,`${index+1} / ${rows.length} · ${st==='p'?'待审核':'已处理'} · ${k}`);
    const img=node(panel,'img','','campus-photo');img.alt='正在读取原图…';img.style.transform=`rotate(${+rot||0}deg)`;
    const nav=node(panel,'div','','campus-grid');
    button(nav,'上一张',()=>draw(index-1),'pill');button(nav,'下一张',()=>draw(index+1),'pill');
    const desc=field(panel,'公开说明',cap);
    const ops=node(panel,'div','','campus-grid');
    const data=await call('adminBinary','/photo/raw?k='+encodeURIComponent(k));if(n!==rev)return;
    img.src=url=URL.createObjectURL(data.blob);img.alt=cap||'审核图片';
    for(const [act,label] of Object.entries({ok:'通过',no:'拒绝',cap:'保存说明',rot:'旋转',del:'永久删除'}))button(ops,label,async()=>{
      if(!await ask(label+'？',k+' · '+desc.value,act==='del')||n!==rev)return;
      const rotation=((+rot||0)+90)%360;
      await post('photo',{act,k,cap:desc.value,rot:rotation});if(n!==rev)return;
      if(act==='cap')rows[index].cap=desc.value;
      else if(act==='rot')rows[index].rot=rotation;
      else rows.splice(index,1);
      await draw(index);
    },'pill');
  }
  button(p,'扫描可清理项（预览，不删除）',async()=>{
    scan.replaceChildren();const result=await post('photo',{act:'orphan'});
    if(!result.preview||!Array.isArray(result.rows))throw Error('索引异常，已停止');
    line(scan,`候选 ${result.rows.length} 张 · ${result.rows.slice(0,8).join('、')}。确认后将重新核对索引。`,'campus-warn');
    if(result.warning){line(scan,'图库索引需要人工核对，已停止清理。','campus-warn');return;}
    if(result.rows.length)button(scan,'确认清理',async()=>{
      const done=await post('photo',orphanConfirmation(result));scan.replaceChildren();line(scan,`清理 ${done.removed} 张`);
    },'btn campus-danger');
  });
  await draw(0);
}

async function notice(p,{field,line,button,call,ask,post,toast}){
  const cfg=await call('getConfig');line(p,'公告独立发布，版本更新说明请到版本与发布中编辑。');
  const title=field(p,'公告标题',cfg.noticeTitle),body=field(p,'公告正文',cfg.notice,'area');
  button(p,'发布公告',async()=>{
    const patch={noticeTitle:title.value,notice:body.value};
    if(await ask('确认发布？',patch.notice||'清空公告')){await post('config',patch);toast('公告已更新');}
  },'btn');
}

function rebind(p,{line,button,ask,post}){
  const progress=line(p,'重绑会要求全员重新核验。撤销只恢复期间未被改动的记录。','campus-warn');
  let running=false;
  for(const [path,label] of [['rebind-all','全员重绑'],['rebind-undo','撤销重绑']])button(p,label,async()=>{
    if(running||!await ask(`确认${label}？`,'请保持本页打开，分批处理期间请勿重复操作。',true)||running)return;
    running=true;
    try{
      const r=await batches(post,path,text=>progress.textContent=text);
      progress.textContent+=` · ${label}完成，${path==='rebind-undo'?'恢复':'涉及'} ${r.rows} 条`;
      if(path==='rebind-undo')progress.textContent+=`，保留新增 ${r.preservedCount??'数量未知'}，冲突 ${r.conflictCount??'数量未知'}`;
    }finally{running=false;}
  },'btn campus-danger');
}

export function initAdminView(ctx){
  const u=ui(ctx),{$,on,line,node,button,card,listen,life,cleanup}=u,{api,authFlow}=ctx;
  let generation=0,timer,scope,free,token,loginId=0;
  const verified=()=>authFlow.getState().status==='verified';
  function session(){
    const s=api.getAdminSession();
    if(verified()&&s?.token&&['review','release','all'].includes(s.scope)&&expiry(s)>ctx.clock.nowMs())return s;
  }
  const expiry=s=>s.exp<1e12?s.exp*1000:+s.exp;
  function reset(){loginId++;api.clearAdmin();refresh();}
  function refresh(){
    const s=session(),root=$('admPanel');
    $('adminCard').style.display=root.style.display=s?'block':'none';
    $('admKeyCard').style.display=s?'none':'block';$('admKey').value='';
    if(s&&token===s.token)return;
    token=s?.token;generation++;clearTimeout(timer);free?.();root.replaceChildren();
    if(!s)return;
    timer=setTimeout(reset,Math.min(2147483647,expiry(s)-ctx.clock.nowMs()));
    const menu=card(root,`权限：${{review:'审核',release:'发布',all:'全部'}[s.scope]} · 有效至 ${dateText(s.exp)}`);
    button(menu,'退出管理',reset,'pill');
    const nav=node(menu,'div','','campus-grid'),out=node(root);
    const panels={};
    if(s.scope!=='release')Object.assign(panels,{'留言与反馈':feedback,'图片审核':photos,'公告管理':notice});
    if(s.scope!=='review')panels['版本与发布']=releasePanel;
    if(s.scope==='all')Object.assign(panels,{'用户名单':users,'全员重绑':rebind,'操作记录':async(p,{call})=>{
      for(const x of (await call('adminGet','audit')).rows)line(p,`${dateText(x.at)} · ${x.act} · ${x.n}`);
    }});
    for(const [name,render] of Object.entries(panels))button(nav,name,async()=>{
      const id=++generation;free?.();free=null;out.replaceChildren();const p=card(out,name);
      function guard(){if(generation!==id||session()?.token!==s.token)throw Error('页面或管理会话已变化，请重新进入');}
      async function call(method,...args){
        guard();if(!api[method])throw Error('此功能需要接入管理文件服务');
        const r=await api[method](...args);guard();
        if([401,403].includes(r.http??r.meta?.status)){reset();throw Error('管理会话失效，请重新登录');}
        return check(r);
      }
      const loading=line(p,'正在加载…');
      try{await render(p,{...u,call,post:(...args)=>call('adminPost',...args),release:fn=>{free=fn;}});loading.remove();}
      catch(e){loading.textContent=reason(e);loading.className='campus-warn';}
    },'pill');
  }
  function setup(){
    const key=$('admKey');key.type='password';key.autocomplete='off';
    $('admKeyCard').querySelector('p').textContent='用管理口令换取临时会话。口令不会保存在本机。';
    scope=u.select($('admKeyCard'),'申请权限',[['review','内容审核'],['release','审核、用户管理与版本发布']]);
    key.before(scope.parentElement);$('admKeySave').textContent='验证管理口令';
    on('admKeySave',async()=>{
      const password=key.value;key.value='';const msg=$('admKeyMsg');
      if(!verified())return msg.textContent='请先完成账号核验';
      const id=++loginId;msg.textContent='正在验证…';
      try{
        const r=await api.adminLogin(password,scope.value);
        if(id!==loginId||!verified()){if(r.token===api.getAdminSession()?.token)reset();return;}
        if(!r.ok||!session())throw Error();msg.textContent='';refresh();
      }catch{msg.textContent='口令错误或网络异常';}
    });
    on('rowAdmin',()=>ctx.router.go('admin'));on('adminBack',()=>ctx.router.back());
    for(const topic of ['account:changed','auth:changed','campus:wiping'])listen(topic,reset);
    cleanup.push(()=>{scope.parentElement.remove();reset();});refresh();
  }
  return {...life(setup,refresh,()=>{$('admKey').value='';}),openLogin:()=>{if(verified())ctx.router.go('admin');}};
}
