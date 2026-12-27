import { ERR, err } from '../core/result.js';

export const structure = () => err(ERR.STRUCTURE, '没有识别出完整列表，请核对官方页面');
export const text = html => html.replace(/<[^>]*>/g,' ').replace(/&nbsp;|\s+/gi,' ').replace(/&amp;/g,'&').trim();
export const failure = e => e?.ok === false ? e : structure();
export async function read(net, url, opts) {
  const result = await net.request(url, opts);
  if (!result.ok) throw result;
  return result.body;
}
export function time(value) {
  if (!value) return '';
  if (!/^\d{10,13}$/.test(value)) return String(value);
  const d = new Date(+value * (+value < 1e11 ? 1000 : 1));
  const pad = n => String(n).padStart(2,'0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function success(works, exams, extra = {}) {
  return { ok:true, works, exams, emptyConfirmed: !extra.partial && !works.length && !exams.length,
    syncedAt: Math.floor(Date.now()/1000), ...extra };
}

// 限制生产任务的速率，避免大课表一次填满全局网络队列。
export async function courses(list, load, total = list.length) {
  let next = 0, stop;
  const courseResults = [];
  async function worker() {
    while (next < list.length) {
      const i = next++, c = list[i];
      try {
        if (stop) throw stop;
        const { works, exams = [], partial,covered,authKind } = await load(c);
        if(authKind)stop=err(authKind,'请重新登录');
        courseResults[i] = { courseId:c.courseId,classid:c.classid,covered, works, exams,
          status:partial ? 'partial' : works.length + exams.length ? 'ok' : 'empty' };
      } catch (e) {
        const r = failure(e);
        if ([ERR.AUTH,ERR.CHALLENGE].includes(r.kind)) stop = r;
        courseResults[i] = { courseId:c.courseId,classid:c.classid, works:[], exams:[], status:stop ? 'auth':'failed', ...r };
      }
    }
  }
  await Promise.all([worker(),worker()]);
  const done = courseResults.filter(c => ['ok','empty'].includes(c.status)).length;
  const works = [], exams = [];
  for (const c of courseResults) { works.push(...c.works); exams.push(...c.exams); }
  const coverage = { done, total, doneCourses:done, totalCourses:total };
  if (total && !done && !works.length && !exams.length && !courseResults.some(c=>c.covered?.works||c.covered?.exams)) {
    const { kind,error } = stop || courseResults.find(c => c.kind) || structure();
    return { ok:false, kind,error, coverage,courseResults };
  }
  return success(works,exams,{ partial:done !== total, coverage,courseResults, authKind:stop?.kind });
}
