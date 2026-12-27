import { TOPICS } from '../../core/bus.js';
import { mergeGrades,targetGpa } from '../../domain/grades.js';
import { pullGrades,parseGradesHtml } from '../../adapters/gradepull.js';
import { ui,failure } from './ui.js';

export function gradeRows(rows,source='manual') {
  const list=[];
  for (const x of rows) {
    if (!mergeGrades([],[x]).ok || !String(x.score??'').trim() || typeof x.term==='object') continue;
    const {name,term,score,credit,attempt,teacher}=x;
    list.push({name,term,score,credit,attempt,teacher,courseCode:x.courseCode||x.code,source});
  }
  return {list,skipped:rows.length-list.length};
}
function summary(r,skipped) {
  const added=r.changes.filter(c=>!c.before).length;
  return `新增 ${added} 条 · 更新 ${r.changes.length-added} 条 · 跳过错行 ${skipped} 条 · 冲突保留 ${r.conflicts.length} 条`;
}
export function initGradesPage(ctx) {
  const {node,box,row,btn,label,field,click,open,toast,page}=ui(ctx);
  const {gradesStore:store,storage}=ctx;
  let current;
  function show() {
    if (current?.isCurrent()) current.close();
    const h=current=open('成绩与绩点'),data=store.load();
    if (!data.ok) return h.setBody(node('strong',failure(data)));
    const {list,stat}=data,preview=box(),input=field('粘贴成绩 JSON 数组','textarea');
    const target=field('目标绩点（0–4）','number',data.target),remain=field('剩余学分','number',data.remaining),tip=node();
    function suggest() {
      const r=targetGpa(stat,target.value,remain.value);
      tip.textContent=!r?'填入目标和剩余学分，估算后续要求':!r.possible?'按剩余学分估算，目标超过满绩点可达范围':
        `后续需平均绩点 ${Math.max(0,r.required).toFixed(2)}，参考均分 ${r.averageScore.toFixed(1)}`;
    }
    target.oninput=remain.oninput=suggest; suggest();
    const revealed=new Set(storage.read('grades_revealed',[],Array.isArray).value);
    const key=(g,i)=>`${g.term}|${g.name}|${i}`;
    const results=box();
    function render() {
      results.replaceChildren();
      const groups=new Map();
      list.forEach((g,i)=>{
        const term=g.term||'未分学期',id=key(g,i);
        if (!groups.has(term)) groups.set(term,box(node('b',term)));
        groups.get(term).append(row(`${g.name} · ${g.credit||0} 学分`,btn(revealed.has(id)?String(g.score??'待公布'):'揭晓成绩',()=>{
          if (revealed.has(id)) revealed.delete(id); else revealed.add(id); persist();
        })));
      });
      results.append(...groups.values());
    }
    function persist() {
      if (!storage.write('grades_revealed',[...revealed]).ok) toast('未能保存显示偏好');
      render();
    }
    render();
    function review(raw,source) {
      const {list:fresh,skipped}=gradeRows(raw,source),plan=mergeGrades(list,fresh);
      preview.replaceChildren(`识别 ${fresh.length} 条 · ${summary(plan,skipped)}`,
        ...fresh.slice(0,3).map(g=>node('div',`${g.term||'未分学期'} · ${g.name} · ${g.score} 分 · ${g.credit||0} 学分`)));
      if (!plan.changes.length) return preview.append('没有需要写入的变动');
      preview.append(btn('确认写入成绩',()=>{
        const r=store.merge(fresh);
        if (!r.ok) return preview.replaceChildren(failure(r));
        toast(`已写入 ${r.changes.length} 条，${summary(r,skipped)}`);
        if (h.isCurrent()) show();
      },true));
    }
    let generation=0;
    input.oninput=()=>{generation++;preview.replaceChildren();};
    async function pull() {
      const token=++generation;
      preview.replaceChildren('正在读取教务成绩…');
      let html;
      const r=await pullGrades({request:async(...args)=>{
        const response=await ctx.net.request(...args); html=response.body; return response;
      }});
      if (!h.isCurrent()||generation!==token) return;
      if (r.ambiguousColumns) {
        preview.replaceChildren('请选择成绩列',...r.candidates.map(c=>btn(`${c.label}（第 ${c.index+1} 列）`,()=>{
          const parsed=parseGradesHtml(html,{scoreColumn:c.index});
          if (parsed.ok) review(parsed.list,'jw'); else preview.replaceChildren(failure(parsed));
        })));
      } else if (!r.ok) preview.replaceChildren(failure(r));
      else review(r.list,'jw');
    }
    h.setBody(box(node('strong',`加权绩点 ${stat.gpa??'暂无'} · 已计 ${stat.credits} 学分`),
      row(btn('全部遮盖',()=>{revealed.clear();persist();}),btn('全部揭晓',()=>{list.forEach((g,i)=>revealed.add(key(g,i)));persist();})),
      label(target),label(remain),tip,btn('保存目标',()=>{const r=store.saveTarget(target.value,remain.value); toast(r.ok?'已保存目标':failure(r));}),
      btn('从教务读成绩',pull,true),label(input),btn('预览成绩',()=>{
        generation++;
        try { const raw=JSON.parse(input.value); review(Array.isArray(raw)?raw:raw.list,'manual'); }
        catch { preview.replaceChildren('格式有误，请粘贴成绩数组，包含课程名 name、成绩 score 和学分 credit'); }
      }),preview,results));
  }
  return {...page(()=>click('gradeEntry',show),()=>{if (current?.isCurrent()) show();},[TOPICS.GRADES_CHANGED,TOPICS.ACCOUNT_CHANGED]),open:show};
}
