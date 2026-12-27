import { TOPICS } from '../../core/bus.js';
import { createToolCardHost } from '../tool-card-host.js';

export const now = ctx => ctx.clock?.nowMs() ?? Date.now();
export const ms = n => Number(n) > 0 ? Number(n) * (n < 1e12 ? 1000 : 1) : 0;
export const stamp = n => ms(n) ? new Date(ms(n)).toLocaleString('zh-CN',{hour12:false}) : '暂无记录';
export function safeUrl(raw) {
  try {
    const url = new URL(raw);
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* 无链接 */ }
}
export function failure(r) {
  const kinds = {timeout:'请求超时，请稍后重试',network:'网络不可用，请检查连接',auth:'登录已失效，请重新登录',
    challenge:'请打开官方页面完成验证',structure:'页面结构未识别，请核对原页面',stale:'账号或学期已变更，请重试'};
  return kinds[r?.kind] || r?.error || (r?.blockedByCorrupt ? '本机记录损坏，已保留原文' : '操作未完成，请重试');
}

// 事件和半框都归创建它们的页面所有，允许重复挂载。
export function ui(ctx) {
  const {doc,bridge,bus,sheet,pop} = ctx;
  const $ = id => doc.getElementById(id);
  const off = [], sessions = new Set();
  const cards = createToolCardHost({doc});
  const toast = s => pop.toast(String(s));
  const text = (id,s) => { if ($(id)) $(id).textContent = s; };
  function node(tag='div',value='',className='') {
    const n = doc.createElement(tag);
    n.className = className;
    n.textContent = value;
    return n;
  }
  function box(...children) {
    const n = node();
    n.style.cssText='display:flex;flex-direction:column;gap:10px;padding:8px 0;line-height:1.55;overflow-wrap:anywhere';
    n.append(...children);
    return n;
  }
  function row(...children) {
    const n = box(...children);
    Object.assign(n.style,{flexDirection:'row',flexWrap:'wrap',alignItems:'center'});
    return n;
  }
  function field(label,type='text',value='') {
    const n = node(['textarea','select'].includes(type)?type:'input','','fr-input');
    if (n.tagName==='INPUT') n.type=type;
    if (type==='checkbox') n.checked=!!value;
    else n.value=value ?? '';
    n.setAttribute('aria-label',label);
    n.placeholder=label;
    n.style.cssText=type==='checkbox'?'width:22px;height:22px;accent-color:var(--accent)':'width:100%;min-height:42px;box-sizing:border-box;color:var(--ink);background:var(--paper)';
    if (type==='textarea') n.style.minHeight='110px';
    return n;
  }
  function label(n) {
    const l=node('label',n.getAttribute('aria-label')+' ');
    l.append(n);
    return l;
  }
  function action(fn) {
    return async e => {
      const target=e.currentTarget;
      if (target.dataset.busy) return;
      try {
        const result=fn(e);
        if (!result?.then) return;
        target.dataset.busy='1';
        target.disabled=true;
        await result;
      } catch { toast('操作未完成，请检查网络或本机存储后重试'); }
      finally { if (target.dataset.busy) { delete target.dataset.busy; target.disabled=false; } }
    };
  }
  function btn(title,fn,primary=false) {
    const n=node('button',title,primary?'btn':'pill');
    n.type='button';
    n.style.minHeight='40px';
    n.onclick=action(fn);
    return n;
  }
  function listen(n,type,fn) {
    if (!n) return;
    n.addEventListener(type,fn);
    off.push(()=>n.removeEventListener(type,fn));
  }
  const click=(id,fn)=>listen($(id),'click',action(fn));
  function open(title,card) {
    const h=sheet.open({title});
    sessions.add(h);
    h.onInvalidate(()=>sessions.delete(h));
    if (card) cards.borrow(card,h.bodyEl).bindSession(h);
    return h;
  }
  async function call(name,...args) {
    if (!bridge.has(name)) throw Error('当前版本不支持，请更新应用');
    const r=await bridge.call(name,...args);
    const v=await r.value;
    if (!r.ok || v===false || v?.ok===false || /^ERR:/.test(v)) throw Error(String(v?.error || r.error || (typeof v==='string'?v.slice(4):'系统未完成操作')));
    return v;
  }
  async function copy(s) {
    try {
      if (bridge.has('clip')) await call('clip',s);
      else await doc.defaultView.navigator.clipboard.writeText(s);
      toast('已复制到剪贴板');
    } catch { toast('复制失败，请检查剪贴板权限'); }
  }
  async function save(name,s) {
    if (!bridge.has('exportText')) return copy(s);
    try {
      const v=await call('exportText',name,s);
      toast(/^OK:/.test(v)?'已保存到 '+v.slice(3):v===true || v?.ok?'文件已保存':'已请求保存，请在下载目录核对');
    } catch(e) { toast('保存失败：'+e.message); }
  }
  function page(setup,refresh=()=>{},topics=[],leave=()=>{}) {
    let mounted=false;
    function dispose() {
      mounted=false;
      leave();
      for (const f of off.splice(0)) f();
      for (const h of sessions) h.close();
    }
    return {mount(){
      if (mounted) return;
      mounted=true;
      setup();
      for (const topic of new Set([...topics,TOPICS.APP_RESUME])) off.push(bus.on(topic,()=>refresh()));
      off.push(bus.on(TOPICS.APP_PAUSE,leave));
      refresh();
    },dispose,unmount:dispose,refresh,onTabEnter:()=>refresh(),onTabLeave:leave};
  }
  return {$,off,text,toast,node,box,row,field,label,btn,listen,click,open,call,copy,save,page};
}
