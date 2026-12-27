export function stableHash(s) {
  let a = 2166136261, b = 5381;
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ s.charCodeAt(i);
  }
  return (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36);
}

export function localMs(value, hour = 0) {
  if (value instanceof Date || typeof value === 'number') return +value;
  const m = /^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?(?:[ T]+(\d{1,2}):(\d\d)(?::(\d\d))?)?$/.exec(String(value).trim());
  if (!m) return NaN;
  const [,y,mo,d,h = hour,min = 0,s = 0] = m;
  const date = new Date(+y,mo-1,+d,+h,+min,+s);
  return date.getMonth() === mo-1 && date.getDate() === +d && +h < 24 && +min < 60 && +s < 60 ? +date : NaN;
}

export function dueTime(x, kind) {
  if (x.dueMs != null) return +x.dueMs;
  if (kind === 'todo') return localMs(x.due, 8);
  if (kind === 'course' || kind === 'exam') {
    if (x.startMs != null || x.start || x.start_ts) return x.startMs ?? (x.start_ts ? x.start_ts * 1000 : localMs(x.start));
  }
  return x.end_ts ? x.end_ts * 1000 : localMs(x.end || x.due, 8);
}
