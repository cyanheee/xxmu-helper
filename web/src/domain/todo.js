import { TOPICS } from '../core/bus.js';
import { systemClock } from '../core/clock.js';
import { stableHash } from '../core/util.js';
import { strictDate } from './calendar.js';

const KEY='mytodo';
export const safeDue = s => strictDate(s) ? s : '';
const blocked = {ok:false,status:'corrupt',blockedByCorrupt:true,rawAvailable:true};
const textOf = t => typeof t==='string' ? t.trim().replace(/\s+/g,' ') : '';

function validList(rows) {
  if (!Array.isArray(rows)) return false;
  const ids=new Set();
  for (const row of rows) {
    if (!textOf(row?.text) || (row.due && !safeDue(row.due)) || (row.done!=null && typeof row.done!=='boolean')) return false;
    if (row.id) {
      if (ids.has(row.id) || typeof row.id!=='string') return false;
      ids.add(row.id);
    }
  }
  return true;
}

import {personalStorage} from './personal-storage.js';
export function createTodoStore({storage,bus,clock=systemClock,account,owner}) {
  storage=personalStorage(storage,account,owner);
  let revision=0;
  const read=()=>storage.read(KEY,[],validList);
  function save(todos,force=false) {
    const w=storage.write(KEY,todos,{force});
    if (!w.ok) return w;
    const event={todos,revision:++revision};
    bus.emit(TOPICS.TODO_CHANGED,event);
    return {ok:true,...event};
  }
  function list() {
    const r=read();
    if (r.status==='corrupt') return {...blocked,raw:r.raw};
    const todos=r.value;
    if (todos.every(t=>t.id)) return {ok:true,todos,revision};
    const ids=new Set(todos.map(t=>t.id));
    todos.forEach((t,i)=>{
      if (t.id) return;
      let id='t'+stableHash(JSON.stringify([i,t]));
      while (ids.has(id)) id+='x';
      ids.add(id);
      t.id=id;
    });
    return save(todos);
  }
  function change(action,id,input) {
    const result=list();
    if (!result.ok) return result;
    const rows=result.todos;
    if (action==='clear') return save(rows.filter(t=>!t.done));
    const index=rows.findIndex(t=>t.id===id);
    if (action!=='add' && index<0) return {ok:false,error:'没有找到这条待办'};
    if (action==='remove') rows.splice(index,1);
    else if (action==='toggle') rows[index].done=!rows[index].done;
    else {
      const patch=typeof input==='string' ? {text:input} : input;
      const old=rows[index] || {at:clock.nowMs(),done:false,due:''};
      const text=textOf(patch?.text ?? old.text);
      const due=patch?.due ?? old.due ?? '';
      if (!text || text.length>60 || (due && !safeDue(due))) return {ok:false,error:'请检查待办内容（最多 60 字）和日期'};
      const row={...old,text,due,done:old.done || false};
      if (action==='add') {
        row.id='t'+stableHash(JSON.stringify([row.at,text,revision]));
        while (rows.some(t=>t.id===row.id)) row.id+='x';
        rows.push(row);
      } else rows[index]=row;
    }
    return save(rows);
  }
  function recoverCorrupt(confirmed=false) {
    const r=read();
    if (confirmed!==true || r.status!=='corrupt') return {ok:false,error:'需要明确确认恢复'};
    if (!storage.writeRaw(KEY+'__corrupt',r.raw)) return {ok:false,error:'原文备份失败'};
    return save([],true);
  }
  return {list,add:x=>change('add',null,x),update:(id,x)=>change('update',id,x),toggle:id=>change('toggle',id),
    remove:id=>change('remove',id),clearDone:()=>change('clear'),subscribe:fn=>bus.on(TOPICS.TODO_CHANGED,fn),recoverCorrupt};
}
