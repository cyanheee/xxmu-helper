import { stableHash } from '../core/util.js';
import { MAX_WEEKS, validIndex } from './calendar.js';

export const MAX_PERIODS = 14;
export function continuousRuns(values) {
  const runs = [];
  for (const v of [...new Set(values)].sort((a,b) => a-b)) {
    const last = runs[runs.length-1];
    if (last && last[1]+1 === v) last[1] = v;
    else runs.push([v,v]);
  }
  return runs;
}
export const continuousPeriodRuns = continuousRuns;
export const validList = (a,max) => Array.isArray(a) && a.length > 0 && a.length <= max && a.every(n => validIndex(n,max));

export function periodsOf(c) {
  if (c.periods != null) return validList(c.periods,MAX_PERIODS) ? c.periods : [];
  const {periodStart:a, periodEnd:b=a} = c;
  if (!validIndex(a,MAX_PERIODS) || !validIndex(b,MAX_PERIODS) || b<a) return [];
  return Array.from({length:b-a+1}, (_,i) => a+i);
}

export function validCourse(c, max = MAX_WEEKS) {
  return !!(c && typeof c.name === 'string' && c.name.trim() && !c.badWeeks && validIndex(c.day,7)
    && validList(c.weeks,max) && periodsOf(c).length && ['teacher','room'].every(k => c[k] == null || typeof c[k] === 'string'));
}

export const courseIdentity=c=>String(c.courseRef || c.courseKey || c.courseId || c.id || c.name || '').trim();
const groupKey = c => JSON.stringify([c.term,c.week,c.day,courseIdentity(c)]);
export function mergeSameCourseBlocks(instances) {
  const groups = new Map();
  for (const c of instances) {
    const key = groupKey(c);
    if (!groups.has(key)) groups.set(key, {sample:c, periods:[]});
    groups.get(key).periods.push(...periodsOf(c));
  }
  const out = [];
  for (const [key,{sample,periods}] of groups) {
    for (const [periodStart,periodEnd] of continuousPeriodRuns(periods)) {
      const block = {...sample,periodStart,periodEnd,id:stableHash(`${key}:${periodStart}:${periodEnd}`)};
      delete block.periods;
      out.push(block);
    }
  }
  return out.sort((a,b) => a.week-b.week || a.day-b.day || a.periodStart-b.periodStart || a.id.localeCompare(b.id));
}

export function buildCourseInstances(courses) {
  const rows = [];
  for (const c of courses) {
    if (!validCourse(c)) continue;
    const {day, name, teacher='', room='', term=''} = c;
    const courseKey = !c.courseRef && !c.courseKey && !c.courseId && !c.id && (teacher || room)
      ? stableHash(JSON.stringify([name,teacher,room])) : courseIdentity(c);
    for (const week of c.weeks) rows.push({courseKey, name, teacher, room, day, week, term, periods:periodsOf(c)});
  }
  return mergeSameCourseBlocks(rows);
}

// 每个相交区间组共享列数；layoutCol 从零开始，layoutSpan 是组内总列数。
export function computeDisplayLayout(instances) {
  const out = [];
  let key, end = 0, columns = [], first = 0;
  function finish() {
    for (let i=first; i<out.length; i++) out[i].layoutSpan = columns.length;
  }
  for (const c of [...instances].sort((a,b) => String(a.term).localeCompare(String(b.term)) || a.week-b.week || a.day-b.day || a.periodStart-b.periodStart)) {
    const next = `${c.term}:${c.week}:${c.day}`;
    if (key !== next || c.periodStart > end) {
      finish();
      first = out.length;
      key = next;
      columns = [];
      end = 0;
    }
    let layoutCol = columns.findIndex(last => last < c.periodStart);
    if (layoutCol < 0) layoutCol = columns.length;
    columns[layoutCol] = c.periodEnd;
    end = Math.max(end,c.periodEnd);
    out.push({...c,layoutCol});
  }
  finish();
  return out;
}
