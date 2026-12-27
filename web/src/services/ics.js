import { stableHash, localMs, dueTime } from './calendar.js';

export function runsOf(numbers = []) {
  const runs = [];
  for (const n of [...new Set(numbers.map(Number))].sort((a,b) => a-b)) {
    if (!Number.isInteger(n) || n < 1) continue;
    const last = runs[runs.length - 1];
    if (last && last.to + 1 === n) last.to++;
    else runs.push({ from: n, to: n });
  }
  return runs;
}
const pad = n => String(n).padStart(2,'0');
function stamp(d) {
  return `${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}
const escape = s => String(s || '').replace(/[\\,;]/g, '\\$&').replace(/\r\n?|\n/g,'\\n');
function fold(line) {
  let bytes = 0, result = '';
  for (const ch of line) {
    const cp = ch.codePointAt(0), size = cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
    if (bytes + size > 75) { result += '\r\n '; bytes = 1; }
    result += ch;
    bytes += size;
  }
  return result;
}
function period(text) {
  const parts = String(text).split(/[~～–—-]/).map(t => {
    const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(t.trim());
    return m ? +m[1]*60 + +m[2] : t.trim() === '24:00' ? 1440 : NaN;
  });
  return parts.length === 2 && parts[1] > parts[0] ? parts : null;
}

export function buildIcs({ courses = [], todosOrHomework = [], startDate, times = [], nowMs = Date.now() }) {
  const lines = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//XXMU//Calendar//ZH'], reasons = [], ids = new Set();
  const utc = new Date(nowMs).toISOString().replace(/[-:]|\.\d{3}/g,'');
  function event(x, start, end, rule, alarm = false) {
    const title = x.title || x.name || x.text;
    const hash = stableHash(JSON.stringify([alarm,x.source,x.externalId ?? x.id ?? title,x.room,stamp(start),stamp(end),rule]));
    let i = 0;
    while (ids.has(`${hash}-${i}`)) i++;
    ids.add(`${hash}-${i}`);
    lines.push('BEGIN:VEVENT',`UID:${hash}-${i}@xxmu`,`DTSTAMP:${utc}`,`DTSTART:${stamp(start)}`,`DTEND:${stamp(end)}`,
      'SUMMARY:' + escape(title), 'LOCATION:' + escape(x.room), 'DESCRIPTION:' + escape(x.teacher || x.course));
    if (rule) lines.push(rule);
    if (alarm) lines.push('BEGIN:VALARM','ACTION:DISPLAY','TRIGGER;RELATED=START:-PT1H','DESCRIPTION:' + escape(title),'END:VALARM');
    lines.push('END:VEVENT');
  }
  for (const c of courses) {
    if (Number.isFinite(c.startMs) && Number.isFinite(c.endMs) && c.endMs > c.startMs) {
      event(c,new Date(c.startMs),new Date(c.endMs));
      continue;
    }
    const weeks = runsOf(c.weeks), periods = runsOf(c.periods), day = +c.day;
    if (!weeks.length || !periods.length || !Number.isInteger(day) || day < 1 || day > 7 || !Number.isFinite(localMs(startDate))) {
      reasons.push('缺少开学日期、星期、周次或节次'); continue;
    }
    for (const p of periods) {
      const slots = (c.times || times).slice(p.from-1,p.to).map(period);
      if (slots.length !== p.to-p.from+1 || slots.includes(null)) { reasons.push('读不到作息时间'); continue; }
      for (const { from,to } of weeks) {
        const start = new Date(localMs(startDate));
        start.setDate(start.getDate() + 7*(from-1) + day-1);
        start.setHours(0,slots[0][0],0,0);
        const end = new Date(start);
        end.setHours(0,slots[slots.length-1][1],0,0);
        if (end <= start) { reasons.push('作息时间顺序有误'); continue; }
        const weekday = ['MO','TU','WE','TH','FR','SA','SU'][day-1];
        event(c,start,end,to > from ? `RRULE:FREQ=WEEKLY;COUNT=${to-from+1};BYDAY=${weekday}` : '');
      }
    }
  }
  for (const x of todosOrHomework) {
    if (x.done) continue;
    const due = dueTime(x,x.kind);
    if (!Number.isFinite(due)) { reasons.push('读不到截止时间'); continue; }
    event(x,new Date(due),new Date(due+60000),'',true);
  }
  lines.push('END:VCALENDAR');
  return { text: lines.map(fold).join('\r\n') + '\r\n', count: ids.size, skipped: reasons.length, reasons };
}
