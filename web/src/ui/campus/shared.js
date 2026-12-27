export const parse = x => typeof x === 'string' ? JSON.parse(x) : x;
export const reason = r => r?.msg || r?.message || r?.error || '操作未完成，请检查网络与本机存储后重试';
export function check(r) {
  if (r === false || r?.ok === false) throw Error(reason(r));
  return r;
}
export function dateText(at) {
  return +at > 0 ? new Date(+at * (+at < 1e12 ? 1000 : 1)).toLocaleString('zh-CN') : '暂无记录';
}
export function client(ctx) {
  return {version:String(ctx.appVersion || ctx.doc.getElementById('aboutVer')?.textContent || '').replace(/^v/,''),code:ctx.versionCode};
}
export function ui(ctx) {
  const {doc,pop,bus,bridge}=ctx, cleanup=[], sheets=new Set();
  const $=id=>doc.getElementById(id);
  const toast=text=>pop.toast(String(text));
  const ask=(title,text,danger=false)=>pop.confirm({title,text,danger});
  function native(name,...args) {
    const result=bridge.call(name,...args);
    if (!result.ok || result.value===false) throw Error('无法打开，请检查应用是否已安装或更新助手');
    return result.value;
  }
  function node(parent,tag='div',text='',cls='') {
    const el=doc.createElement(tag);
    el.className=cls;
    el.textContent=text;
    parent?.append(el);
    return el;
  }
  const line=(p,text,cls='hint')=>node(p,'p',text,cls);
  const card=(p,title)=>{
    const el=node(p,'div','','card');
    node(el,'div',title,'card-title');
    return el;
  };
  function field(p,label,value='',type='text') {
    const wrap=node(p,'label',label,'campus-field');
    const el=node(wrap,type==='area'?'textarea':type==='select'?'select':'input','','fr-input');
    if(el.tagName==='INPUT') el.type=type;
    el.autocomplete='off'; el.value=value??'';
    return el;
  }
  function select(p,label,options=[],value) {
    const el=field(p,label,'','select');
    for(const [k,v] of options) node(el,'option',v).value=k;
    if(value!=null) el.value=value;
    return el;
  }
  function tick(p,label) {
    const wrap=node(p,'label','','campus-field'), el=node(wrap,'input');
    el.type='checkbox'; wrap.append(' '+label);
    return el;
  }
  function action(fn) {
    return async e=>{
      const btn=e.currentTarget, lock=btn.tagName==='BUTTON' && !btn.dataset.urgent;
      if(lock) btn.disabled=true;
      try { await fn(e); } catch(err) { toast(reason(err)); }
      finally { if(lock) btn.disabled=false; }
    };
  }
  function button(p,text,fn,cls='btn ghost') {
    const b=node(p,'button',text,cls);
    b.type='button'; b.onclick=action(fn);
    return b;
  }
  function on(el,fn,event='click') {
    if(typeof el==='string') el=$(el);
    if(!el) return;
    const handler=action(fn);
    el.addEventListener(event,handler);
    cleanup.push(()=>el.removeEventListener(event,handler));
  }
  function sheet(title,render) {
    const handle=ctx.sheet.open({title,render,onClose:()=>sheets.delete(handle)});
    sheets.add(handle);
    return handle;
  }
  function close(){ for(const h of sheets) h.close(); }
  function listen(topic,fn){ cleanup.push(bus.on(topic,fn)); }
  function life(setup,refresh=()=>{},leave=()=>{},enter=refresh) {
    let mounted=false;
    function mount(){
      if(mounted) return;
      mounted=true;
      if(!$('campusStyles')) node(doc.head,'style',`
        .campus-field{display:block;margin:12px 0;color:var(--ink);font-size:14px;line-height:1.6}
        .campus-field .fr-input{display:block;width:100%;box-sizing:border-box;margin-top:4px;min-height:44px;color:var(--ink);background:var(--surface2,var(--paper))}
        .campus-field textarea{min-height:120px;resize:vertical}
        .campus-code{font-size:26px;font-weight:750;letter-spacing:.04em;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
        .campus-alert,.btn.campus-danger{background:#a61922;color:white;padding:14px;border-radius:12px;font-weight:700;line-height:1.6}
        .campus-warn{background:#fff1bc;color:#694500;padding:10px;border-radius:10px}
        .campus-free{color:var(--green,#18764b);font-weight:700}
        .campus-grid{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}
        .campus-photo{display:block;width:100%;max-height:45vh;object-fit:contain;border-radius:12px}
        .campus-text{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.65;margin:10px 0}
      `).id='campusStyles';
      setup();
    }
    function dispose(){ if(!mounted)return; mounted=false; leave(); close(); cleanup.splice(0).forEach(fn=>fn?.()); }
    return {mount,refresh,onTabEnter:enter,onTabLeave:leave,unmount:dispose,dispose};
  }
  async function copy(text){
    try {await doc.defaultView.navigator.clipboard.writeText(text); toast('已复制');}
    catch {toast('复制失败，请长按文本全选复制');}
  }
  return {$,node,line,card,button,on,field,select,tick,sheet,close,toast,ask,native,listen,life,copy,cleanup};
}
