import { validIndex, MAX_WEEKS } from './calendar.js';
import { continuousPeriodRuns, validCourse, MAX_PERIODS } from './course-model.js';

export function decodeKbBytes(input) {
  if (typeof input === 'string' && /[^\x00-\xff]/.test(input)) return input;
  const bytes = typeof input === 'string' ? Uint8Array.from(input, c => c.charCodeAt(0)) : input;
  try { return new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
  catch { return new TextDecoder('gbk',{fatal:true}).decode(bytes); }
}

// 整段匹配，先限界再展开；单双限定仅作用于当前逗号分段。
export function parseRange(text, max, allowParity = false) {
  if (!validIndex(max,MAX_WEEKS)) return [];
  const result = new Set();
  for (let part of text.replace(/[，、]/g,',').replace(/[~～至—]/g,'-').split(',')) {
    let parity;
    if (allowParity) {
      part=part.replace(/\)周$/,')');
      if (/^[单双]周$/.test(part)) part = `1-${max}(${part[0]})`;
      const suffix = /(?:\(([单双])周?\)|([单双])周)$/.exec(part);
      if (suffix) {
        parity = (suffix[1] || suffix[2]) === '单' ? 1 : 0;
        part = part.slice(0,suffix.index);
      }
      part = part.replace(/^第/,'').replace(/周次?$/,'');
    }
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) return [];
    const a = +m[1], b = +(m[2] || m[1]);
    if (a<1 || b<a || b>max) return [];
    for (let i=a; i<=b; i++) if (parity == null || i%2 === parity) result.add(i);
  }
  return [...result].sort((a,b) => a-b);
}

export function parseWeeks(raw, fallbackPeriod, totalWeeks = 21) {
  const s = String(raw ?? '').normalize('NFKC').replace(/\s+/g,'');
  const suffix = /\[([^\]]+)\]节?$/.exec(s);
  const periods = suffix ? parseRange(suffix[1],MAX_PERIODS) : [fallbackPeriod];
  const weeks = parseRange(suffix ? s.slice(0,suffix.index) : s,totalWeeks,true);
  const reason = !weeks.length ? '周次格式不明或超出学期' : !validIndex(periods[0],MAX_PERIODS) ? '节次无效' : '';
  return {ok:!reason, weeks, periods, reason};
}

const clean = s => s.replace(/<[^>]*>/g,'').replace(/&(?:nbsp|ensp|emsp|#160);/gi,' ')
  .replace(/&amp;/gi,'&').replace(/\s+/g,' ').trim();
const clockRange = /\b((?:[01]?\d|2[0-3]):[0-5]\d)\s*[~～—-]\s*((?:[01]?\d|2[0-3]):[0-5]\d)\b/;

export function parseScheduleHtml(html, totalWeeks = 21) {
  const courses = [], invalidCourses = [], times = [], positions = new Set();
  const stats = {cells:0,courseCount:0,badWeekCount:0,badWeeks:[],unknownCells:0};
  const result = {courses,invalidCourses,times,stats,authoritativeEmpty:false};
  if (typeof html !== 'string' || html.length > 4000000) return result;
  const source = html.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,'');
  const cells = /<div\b([^>]*)>/gi;
  let cell;
  while ((cell = cells.exec(source))) {
    const id = /\sid\s*=\s*['"]k([1-7])(\d{1,2})['"]/i.exec(cell[1]);
    const cls = /\sclass\s*=\s*['"]([^'"]+)['"]/i.exec(cell[1]);
    if (!id || !cls || !cls[1].split(/\s+/).includes('div1')) continue;
    const day = +id[1], period = +id[2];
    const end = source.slice(cells.lastIndex).search(/<\/td\s*>/i);
    if (end<0 || !validIndex(period,MAX_PERIODS) || ++stats.cells>98) { stats.unknownCells++; break; }
    const outer = source.slice(cells.lastIndex,cells.lastIndex+end);
    cells.lastIndex += end;
    let depth=1, close=-1;
    for (const tag of outer.matchAll(/<\/?div\b[^>]*>/gi)) {
      depth+=tag[0][1]==='/'?-1:1;
      if (!depth) { close=tag.index; break; }
    }
    if (close<0 || !/^<\/div\s*>\s*$/i.test(outer.slice(close))) { stats.unknownCells++; continue; }
    const body=outer.slice(0,close);
    positions.add(`${day}:${period}`);
    const block = /<div\b[^>]*>\s*<(?:font|strong|b)\b[^>]*>([\s\S]*?)<\/(?:font|strong|b)>\s*<br\s*\/?>([\s\S]*?)<\/div\s*>/gi;
    const rest = body.replace(block, (_,title,details) => {
      const lines=details.split(/<br\s*\/?>/i).map(clean).filter(Boolean);
      const anchors=lines.flatMap((s,i)=>parseWeeks(s,period,totalWeeks).ok?[i]:[]);
      const splitPeriod=lines.length===2 && /^\d+-\d+$/.test(lines[0]) && /^\d+$/.test(lines[1]);
      const i=splitPeriod?1:anchors.length===1?anchors[0]:-1;
      const teacher=splitPeriod?'':lines.slice(0,i).join(''),room=lines.slice(i+1).join('');
      const rawWeeks=i<0?lines.join(' / '):lines[i];
      const name = clean(title);
      const {weeks,periods,reason} = parseWeeks(rawWeeks,period,totalWeeks);
      const base = {name,teacher,room,day,weeks,rawWeeks,raw_weeks:rawWeeks,badWeeks:!!reason};
      stats.courseCount++;
      if (!name) stats.unknownCells++;
      else if (reason) {
        stats.badWeekCount++;
        stats.badWeeks.push({raw:rawWeeks,reason,courseName:name});
        invalidCourses.push({...base,periods,reason});
      } else for (const [periodStart,periodEnd] of continuousPeriodRuns(periods)) {
        courses.push({...base,periodStart,periodEnd,periods:periods.filter(p => p>=periodStart && p<=periodEnd)});
      }
      return '';
    });
    if (clean(rest) || /<div\b/i.test(rest)) stats.unknownCells++;
  }
  const rows = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let row;
  while ((row = rows.exec(source))) {
    const p = /\sid\s*=\s*['"]k[1-7](\d{1,2})['"]/i.exec(row[1]);
    const time = clockRange.exec(clean(row[1].split(/<div\b/i)[0]));
    if (p && validIndex(+p[1],MAX_PERIODS) && time) times[+p[1]-1] = `${time[1]}~${time[2]}`;
  }
  for (let i=0;i<times.length;i++) if (!times[i]) times[i]='';
  // 空表必须是闭合的七天矩形，节次从 1 连续排列，拒绝残片和重复格。
  result.authoritativeEmpty = !stats.courseCount && !stats.unknownCells && stats.cells>=7 && stats.cells%7===0
    && positions.size===stats.cells && [...positions].every(k => +k.split(':')[1]<=stats.cells/7)
    && /<table\b[\s\S]*<\/table>/i.test(source);
  return result;
}

export function assessCandidate(parsed, prevGood, totalWeeks = MAX_WEEKS) {
  const reject = reason => ({canReplace:false,reason});
  const {courses,stats,times} = parsed || {};
  if (!Array.isArray(courses) || courses.length>2000 || stats?.unknownCells) return reject('课表结构未完整识别');
  if (stats?.badWeekCount || parsed.invalidCourses?.length || parsed.bad_weeks?.length) return reject('有课程的周次或节次无法确认');
  if (times != null && (!Array.isArray(times) || times.length>MAX_PERIODS || !times.every(t => typeof t==='string' && (!t || clockRange.exec(t)?.[0]===t)))) return reject('作息格式无效');
  if (!courses.every(c => validCourse(c,totalWeeks))) return reject('存在无法展示的课程');
  if (!courses.length && parsed.authoritativeEmpty !== true) return reject('未确认本学期无课');
  if (courses.length && (parsed.showable===0 || stats?.cells===0 || prevGood?.stats?.cells>stats?.cells
    || prevGood?.courses?.length>=2*courses.length || prevGood?.stats?.courseCount>=2*stats?.courseCount))
    return {...reject('课表格子或课程明显减少，请核对'),needsConfirm:true};
  return {canReplace:true,reason:courses.length ? '课表可用' : '完整空表'};
}
