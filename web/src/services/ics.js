import { stableHash, courseSlots, eventKey, tasks, dueTime } from './calendar.js';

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
export function buildIcs(data) {
  const {courses=[],nowMs=Date.now()}=data;
  const lines = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//XXMU//Calendar//ZH'], reasons = [], ids = new Set();
  const utc = new Date(nowMs).toISOString().replace(/[-:]|\.\d{3}/g,'');
  function event(x, start, end, rule, alarm = false) {
    const title = x.title || x.name || x.text;
    const hash = stableHash(JSON.stringify([alarm,eventKey(x),x.teacher,x.room,stamp(start),stamp(end),rule]));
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
    for(const {start,end,rule} of courseSlots(c,data,reasons,true))event(c,start,end,rule);
  }
  for (const x of tasks(data)) {
    if (x.done) continue;
    const due = dueTime(x,x.type||x.kind);
    if (!Number.isFinite(due)) { reasons.push('读不到截止时间'); continue; }
    event(x,new Date(due),new Date(due+60000),'',true);
  }
  lines.push('END:VCALENDAR');
  const invalid=!ids.size && reasons.length>0;
  return {ok:!invalid,kind:invalid?'structure':undefined,text: lines.map(fold).join('\r\n') + '\r\n', count: ids.size, skipped: reasons.length, reasons };
}
