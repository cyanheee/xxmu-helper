export function verdict(r){
  if(r.partial||r.truncated||r.coverageComplete===false||r.checked<r.total||r.raw?.truncated||r.raw?.coverageComplete===false)
    return `仅检查了 ${r.checked}/${r.total} 台，仍有未知 · 已知会被拦截 ${r.blockedCount??'未知'} 台`;
  return r.message||`已检查 ${r.checked} 台`;
}
const describe=r=>`${r.version}（${r.code}） · 指纹 ${r.sha256?.slice(0,12)||'缺失'}`;

export async function releasePanel(p,{call,post,button,field,select,line,node,ask,toast,card}){
  const c=await call('getConfig'),min=c.configuredMin||c.min||{};
  const current=line(p,'','campus-text');
  function show(){current.textContent=`线上 ${describe(c.latest||{})} · 每人 ${c.maxDev} 台 · ${c.updPolicy==='nag'?'每次提醒':'只提醒一次'} · 强制更新${c.enforceVer?'已开启':'已关闭'}`;}
  show();
  const max=field(p,'设备上限（1 至 10）',c.maxDev,'number');max.min=1;max.max=10;
  const policy=select(p,'更新策略',[['once','只提醒一次'],['nag','每次提醒']],c.updPolicy);
  const qq=field(p,'联系群号',c.qq),notes=field(p,'版本更新说明（独立于公告）',c.latest?.notes,'area');
  button(p,'保存配置',async()=>{
    const patch={maxDev:+max.value,updPolicy:policy.value,qq:qq.value};
    if(!max.value||!max.checkValidity())throw Error('设备上限请填 1 至 10 的整数');
    if(notes.value!==(c.latest?.notes||''))patch.latest={notes:notes.value};
    await post('config',patch);Object.assign(c,{...patch,latest:{...c.latest,...patch.latest}});show();toast('已保存');
  },'btn');
  const gate=card(p,'最低版本与强制更新');
  const ver=field(gate,'最低版本号',min.version),code=field(gate,'最低版本编号',min.code,'number');
  const report=line(gate,'');let rev=0;
  ver.oninput=code.oninput=()=>{rev++;report.textContent='请重新预演';};
  async function preview(){
    const n=++rev,value={version:ver.value.trim(),code:+code.value};
    report.textContent='正在检查设备…';
    try{
      const r=await call('previewVersionCheck',{minVersion:value.version,minCode:value.code});
      if(n!==rev)return;
      report.className=r.verdictTone==='ok'&&!r.partial&&r.coverageComplete===true?'campus-free':'campus-warn';
      report.textContent=verdict(r);return {value,n};
    }catch(e){if(n===rev)report.textContent='预演失败，请核对版本和网络';throw e;}
  }
  button(gate,'强更预演',preview);
  button(gate,'开启或调整强制更新',async()=>{
    const r=await preview();if(!r)return;
    if(await ask('开启强制更新？',`低于 ${r.value.version}（${r.value.code}）将无法继续使用。${report.textContent}`,true)&&r.n===rev){
      await post('config',{min:r.value,enforceVer:true});c.enforceVer=true;show();
    }
  },'btn campus-danger');
  button(gate,'关闭强制更新',async()=>{
    if(await ask('关闭强制更新？','旧版本将可以继续使用。',true)){rev++;await post('config',{enforceVer:false});c.enforceVer=false;show();}
  });
  const history=node(p);
  async function change(path,r){
    if(!await ask(path==='publish'?'设为线上最新？':'确认回滚？',describe(r),true))return;
    const response=await post(path,{sha256:r.sha256,...(path==='publish'?{notes:notes.value}:{})});
    c.latest=response.latest;notes.value=c.latest.notes||'';show();history.replaceChildren();toast('线上版本已更新');
  }
  button(p,'查看可回滚版本',async()=>{
    const r=await call('adminGet','releases');history.replaceChildren();
    if(!r.prevReleases.length)line(history,'暂无可回滚版本');
    for(const x of r.prevReleases)button(history,'回滚到 '+describe(x),()=>change('rollback',x));
  });
  const upload=card(p,'手机发包'),version=field(upload,'候选版本号'),number=field(upload,'候选版本编号','','number');
  const apk=field(upload,'选择安装包（最多 24 MB）','','file');apk.accept='.apk';
  const result=node(upload);
  button(upload,'只上传候选',async()=>{
    result.replaceChildren();const file=apk.files[0];
    if(!file||file.size>24*1024*1024)throw Error('请选择不超过 24 MB 的安装包');
    const query=new URLSearchParams({ver:version.value.trim(),code:number.value,publish:'0',name:file.name});
    const r=await call('adminBinary','/upload?'+query,file);
    if(!r.apk?.sha256||r.latest)throw Error('候选状态异常，请核对线上版本');
    line(result,`${describe(r.apk)} · 已存为候选包，线上仍是原版本，确认验收后再点发布`,'campus-warn');
    button(result,'设为线上最新',()=>change('publish',r.apk),'btn');
  },'btn');
}
