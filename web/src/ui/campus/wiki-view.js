import {BUILTIN} from './wiki-data.js';
import {DEFAULT_BASE_URLS} from '../../api/client.js';
import {ui,check,dateText} from './shared.js';

export function filterWiki(rows,q,category){
  return rows.filter(x=>(!category||x.cat===category)&&[x.cat,x.t,...x.b,x.src].join(' ').toLowerCase().includes(q.trim().toLowerCase()));
}
export function initWikiView(ctx){
  const {wiki}=ctx;
  const {$,button,line,field,sheet,ask,node,on,listen,life,native,card,copy,toast,cleanup}=ui(ctx);
  let category='',visible=false;
  const mine=()=>wiki.mine().value||[];
  const rows=()=>[...BUILTIN,...mine().map((x,index)=>({...x,index}))];
  function edit(index){
    const list=mine(),x=list[index];
    sheet(x?'编辑本机条目':'本机补充条目',(p,h)=>{
      const cat=field(p,'分类',x?.cat||'我的补充'), title=field(p,'标题',x?.t),body=field(p,'内容',x?.b.join('\n'),'area'),src=field(p,'来源',x?.src);
      function save(next){check(wiki.saveMine(next));category='';$('wikiSearch').value='';h.close();render();}
      button(p,'保存到本机',()=>{
        if(!title.value.trim()||!body.value.trim())return toast('请填写标题与内容');
        list[index??list.length]={...x,t:title.value.trim(),cat:cat.value.trim()||'我的补充',b:body.value.trim().split('\n'),src:src.value,mine:true};save(list);
      },'btn');
      if(x)button(p,'删除条目',async()=>{if(await ask('删除本机条目？',x.t,true))save(list.filter((_,i)=>i!==index));});
    });
  }
  function detail(x){
    sheet(x.t,(p,h)=>{
      for(const s of x.b)line(p,s,'campus-text');
      if(x.src)line(p,'来源：'+x.src);
      if(/^https?:\/\//.test(x.u))button(p,'打开来源',()=>native('openUrl',x.u));
      if(x.index!=null)button(p,'编辑',()=>{h.close();edit(x.index);});
    });
  }
  function render(){
    const body=$('wikiBody'),all=rows(),query=$('wikiSearch').value;
    body.replaceChildren();
    const nav=node(body,'div','','campus-grid');
    for(const cat of ['',...new Set(all.map(x=>x.cat))])button(nav,cat||'全部',()=>{category=cat;render();},'pill'+(cat===category?' accent':''));
    const hits=filterWiki(all,query,category);
    if(!hits.length)line(body,'没有匹配条目，试试更短的关键词');
    for(const cat of new Set(hits.map(x=>x.cat))){
      node(body,'div',cat,'wiki-cat');const grid=node(body,'div','','wiki-grid');
      for(const x of hits.filter(x=>x.cat===cat))button(grid,x.t+(x.index!=null?' · 本机':''),()=>detail(x),'wiki-card');
    }
    if(query||category)return;
    for(const ch of [wiki.photos,wiki.feedback]){
      const photos=ch===wiki.photos,p=card(body,photos?'校园图片墙':'同学留言'),state=ch.state();
      if(state.error){line(p,state.error,'campus-warn');button(p,'重试',()=>ch.load(true),'pill');}
      if(state.loading)line(p,'更新中…');
      if(!state.rows.length&&!state.loading)line(p,'暂时没有内容');
      if(photos){
        const grid=node(p,'div','','wiki-grid');
        for(const x of state.rows){
          const src=DEFAULT_BASE_URLS[0]+'/v1/photo?k='+encodeURIComponent(x.k);
          const img=node(grid,'img','','campus-photo');img.loading='lazy';img.alt=x.cap||'校园照片';img.src=src;
          img.onclick=()=>sheet(img.alt,b=>b.append(img.cloneNode()));
        }
      }else{
        line(p,'公开显示为同学或匿名，请勿在正文中包含个人信息。');
        button(p,'写留言',()=>sheet('写留言',(b,h)=>{
          const text=field(b,'回复后正文将公开，请勿填写个人敏感信息','','area');
          button(b,'提交留言',async()=>{
            if(!text.value.trim())return;
            const r=check(await ctx.api.submitFeedback({text:text.value.trim(),fp:ctx.authFlow.getState().fp}));toast(r.msg||'已提交');h.close();
          },'btn');
        }));
        for(const x of state.rows){line(p,`同学 · ${dateText(x.at)}`);line(p,x.text,'campus-text');if(x.reply)line(p,'回复：'+x.reply,'campus-text');}
      }
    }
  }
  return life(()=>{
    on('wikiSearch',render,'input');on('wikiAdd',()=>edit());
    on('wikiExport',()=>sheet('导出百科',p=>{
      const text=field(p,'可全选复制',rows().map(x=>[x.t,...x.b,x.src,x.u].filter(Boolean).join('\n')).join('\n\n'),'area');
      button(p,'复制全部',()=>copy(text.value));
    }));
    listen('wiki:changed',()=>{if(visible)render();});cleanup.push(()=>$('wikiBody').replaceChildren());
  },render,()=>{visible=false;wiki.onPageLeave();},()=>{visible=true;const task=wiki.onPageEnter();render();return task;});
}
