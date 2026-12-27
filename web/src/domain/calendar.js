import { localDateStr, parseLocalDate } from '../core/util.js';
import { TOPICS } from '../core/bus.js';

export const DEFAULT_START = '2026-08-31';
export const MAX_WEEKS = 53;
export const validIndex = (n, max) => Number.isInteger(n) && n > 0 && n <= max;
export const strictDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? parseLocalDate(s) : null;

export function validateCalendar({startDate, totalWeeks, termId, confirmed} = {}) {
  const date = strictDate(startDate);
  if (!date) return {ok:false, error:'请按 YYYY-MM-DD 填写有效开学日'};
  const offset=(date.getDay()+6)%7;
  if (offset) {
    date.setDate(date.getDate()+(offset>3?7:0)-offset);
    return {ok:false,error:'开学日须为周一',suggestedMonday:localDateStr(date)};
  }
  if (!validIndex(totalWeeks, MAX_WEEKS)) return {ok:false, error:'请填写 1 至 53 之间的整数周数'};
  const match = /^(\d{4})-(\d{4})-([12])$/.exec(termId);
  if (!match) return {ok:false, error:'学期格式请参照 2026-2027-1'};
  const year = date.getFullYear() - (+match[3] - 1);
  const suggestedTermId = `${year}-${year+1}-${match[3]}`;
  if (termId !== suggestedTermId) return {ok:false, suggestedTermId, error:`请核对开学日，或将学期改为 ${suggestedTermId}`};
  return {ok:true, value:{startDate, totalWeeks, termId, confirmed:confirmed === true}};
}

// 取本地年月日再做差，避免夏令时导致相隔七天却不足 168 小时。
const ordinal = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
export function weekOfDate(date, startStr, totalWeeks = MAX_WEEKS) {
  const d = date instanceof Date ? date : strictDate(date);
  const start = strictDate(startStr);
  if (!start || !d || !Number.isFinite(+d) || !validIndex(totalWeeks, MAX_WEEKS)) return null;
  return Math.floor((ordinal(d) - ordinal(start) - mondayOffset(start)) / 7) + 1;
}

// 旧调用允许非周一，沿用第一个不早于开学日的周一。
const mondayOffset=d=>(8-d.getDay())%7;

export function dateOfLesson(startDate, week, day) {
  const d = strictDate(startDate);
  if (!d || !validIndex(week, MAX_WEEKS) || !validIndex(day, 7)) return null;
  d.setDate(d.getDate() + mondayOffset(d) + (week-1)*7 + day-1);
  return localDateStr(d);
}

export function readCalendar(storage) {
  const startDate = storage.readRaw('start') || DEFAULT_START;
  const termId = storage.readRaw('term') || '2026-2027-1';
  const totalWeeks = Number(storage.readRaw('weeks') || 21);
  const confirmed = storage.readRaw('start_confirmed') === `${termId}:${startDate}`;
  return validateCalendar({startDate, totalWeeks, termId, confirmed});
}

export function saveCalendar(storage, calendar, bus) {
  const result = validateCalendar(calendar);
  if (!result.ok) return result;
  const {startDate, termId, totalWeeks, confirmed} = result.value;
  const entries = Object.entries({start:startDate, term:termId, weeks:String(totalWeeks),
    start_confirmed:confirmed ? `${termId}:${startDate}` : '0'});
  const old = entries.map(([key]) => storage.readRaw(key));
  for (let i=0; i<entries.length; i++) {
    if (!storage.writeRaw(...entries[i])) {
      for (let j=i; j>=0; j--) {
        if (old[j] == null) storage.remove(entries[j][0]);
        else storage.writeRaw(entries[j][0], old[j]);
      }
      return {ok:false, error:'学期设置未能完整保存，请重新核对'};
    }
  }
  bus?.emit(TOPICS.SCHEDULE_CHANGED, {calendar:result.value});
  return result;
}
