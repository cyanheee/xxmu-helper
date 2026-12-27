import { TOPICS } from '../core/bus.js';
import {personalStorage} from './personal-storage.js';

const clean=x=>String(x ?? '').replace(/&(?:ensp|nbsp);/g,' ').replace(/\s+/g,' ').trim();
const grades=['优秀','良好','中等','及格','不及格','合格','不合格','通过','未通过','优','良','中'];
const numeric=x=>/^\d+(?:\.\d+)?$/.test(clean(x)) && +x<=100 ? +x : null;
const rows=x=>Array.isArray(x) ? x : x?.list;
const valid=x=>Array.isArray(rows(x)) && rows(x).every(g=>typeof g?.name==='string' && clean(g.name)
  && (g.credit==null || (Number.isFinite(+g.credit) && +g.credit>=0)) && (g.score==null || ['string','number'].includes(typeof g.score)));
export function gradeKey(g) {
  const term=(clean(g.termKey) || clean(g.term) || '未分学期').replace(/\s/g,'').replace(/学年(?:第)?|[~～—]/g,'-').replace(/学期$/,'');
  const code=clean(g.courseCode) || clean(g.code);
  return JSON.stringify([code?'code':'name',code || clean(g.name),term,clean(g.attempt ?? g.batch) || '1']);
}
const priority=g=>Number.isFinite(g.priority) ? g.priority : g.source==='manual' ? 2 : 1;
const trusted=g=>g.trusted!==false && (numeric(g.score)!=null || grades.includes(clean(g.score)));

export function mergeGrades(old,fresh) {
  if (!valid(old) || !valid(fresh)) return {ok:false,error:'成绩记录格式有误'};
  const list=rows(old).map(g=>({...g})), changes=[], conflicts=[];
  const index=new Map();
  list.forEach((g,i)=>{
    const key=gradeKey(g);
    index.set(key,index.has(key) ? -1 : i);
  });
  for (const g of rows(fresh)) {
    const key=gradeKey(g), i=index.get(key);
    const next={...g,name:clean(g.name),term:clean(g.term) || clean(g.termKey) || '未分学期'};
    if (i==null) {
      index.set(key,list.length);
      list.push(next);
      changes.push({key,before:null,after:next});
      continue;
    }
    const prev=list[i];
    if (i<0 || !trusted(next) || priority(next)<priority(prev) || (numeric(prev.score)!=null && numeric(next.score)==null)) {
      conflicts.push({key,before:prev,after:next});
      continue;
    }
    const after={...prev,...next,trusted:true,priority:priority(next),credit:+next.credit>0 ? +next.credit : +prev.credit || 0};
    if (!trusted(prev) || clean(prev.score)!==clean(after.score) || (+prev.credit || 0)!==after.credit || priority(next)>priority(prev)) {
      list[i]=after;
      changes.push({key,before:prev,after});
    }
  }
  return {ok:true,list,changes,conflicts};
}

// 沿用旧版 4 分制；文字等级的可选映射值为百分制分数。
export function computeGpa(list,mapping={}) {
  let points=0,credits=0,unknown=0,passed=0;
  const levels={};
  for (const g of list) {
    if (g.trusted===false) { unknown++; continue; }
    const label=clean(g.score);
    let score=numeric(label);
    if (grades.includes(label)) {
      levels[label]=(levels[label] || 0)+1;
      score=numeric(mapping[label]);
      if (score==null) continue;
    }
    if (score==null) { unknown++; continue; }
    const credit=Number.isFinite(+g.credit) && +g.credit>0 ? +g.credit : 0;
    if (score>=60) passed++;
    points+=credit*(score<60 ? 0 : Math.min(4,Math.round(score-50)/10));
    credits+=credit;
  }
  return {gpa:credits ? Math.round(points/credits*100)/100 : null,points,credits,passed,unknown,levels};
}

export function targetGpa(stat,target,remaining) {
  if (!clean(target) || !(target>=0 && target<=4) || !Number.isFinite(+remaining) || remaining<=0) return null;
  const required=(target*(stat.credits + +remaining)-(stat.points ?? stat.gpa*stat.credits))/remaining;
  return {required,possible:required<=4,averageScore:required<=0 ? 0 : Math.max(60,50+required*10)};
}

export function createGradesStore({storage,bus,account,owner}) {
  storage=personalStorage(storage,account,owner);
  function load() {
    const r=storage.read('grades',[],valid);
    if (r.status==='corrupt') return {ok:false,blockedByCorrupt:true,raw:r.raw};
    const list=rows(r.value);
    return {ok:true,list,stat:computeGpa(list),target:storage.readRaw('gpa_target'),remaining:storage.readRaw('gpa_remain')};
  }
  function merge(fresh) {
    const old=load();
    if (!old.ok) return old;
    const result=mergeGrades(old.list,fresh);
    if (!result.ok || !result.changes.length) return result;
    const w=storage.write('grades',{list:result.list});
    if (!w.ok) return w;
    bus.emit(TOPICS.GRADES_CHANGED,result);
    return result;
  }
  function saveTarget(target,remaining) {
    if (!targetGpa({points:0,credits:0},target,remaining)) return {ok:false,error:'请核对目标绩点和剩余学分'};
    return {ok:storage.writeRaw('gpa_target',target) && storage.writeRaw('gpa_remain',remaining)};
  }
  return {load,merge,saveTarget};
}
