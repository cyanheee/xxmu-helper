import { ERR, err } from '../core/result.js';
import { courses, failure, read, structure, text } from './common.js';

const host = 'https://mooc1.chaoxing.com';
export function deadCheck(html) {
  if (!html) return structure();
  if (/验证码|安全验证|滑块|captcha/i.test(html)) return err(ERR.CHALLENGE,'请在学习通完成验证');
  if (/passport2\.chaoxing\.com|用户登录|name=["']password|长时间没有操作|3004.{0,30}无访问权限/i.test(html)) return err(ERR.AUTH,'请重新登录学习通');
  return null;
}
export function parseCourses(raw) {
  const j = JSON.parse(raw);
  if (j.result !== 1 || !Array.isArray(j.channelList)) throw structure();
  return j.channelList.map(({content,key,cpi}) => {
    const course = content.course.data[0], classid = content.id || key;
    if (!course?.id || !classid) throw structure();
    return { courseId:String(course.id), classid, cpi:cpi || content.cpi || '', name:course.name };
  });
}
export function parseList(html, c, exam = false) {
  const dead = deadCheck(html);
  if (dead) throw dead;
  const rows = [];
  for (const block of html.split(/<(?:li|tr)\b/i)) {
    const b = block.split(/<\/(?:li|tr)>/i)[0];
    if (!(exam ? /考试时间|goTest\(|examid=/i : /inspectTask|作业状态|workid=/i).test(b)) continue;
    const anchor = b.match(/<[^>]*inspectTask[^>]*>/i)?.[0] || b;
    const name = anchor.match(/\btitle\s*=\s*['"]([^'"]+)/i)?.[1] || text(b.match(/<a\b[^>]*>(.*?)<\/a>/is)?.[1] || '');
    if (!name) throw structure();
    const go = b.match(/goTest\(\s*['"]?(\d+)['"]?\s*,\s*(\d+)\s*,\s*(\d+)/);
    const workid = anchor.match(/\b(?:data|workid)=['"]?(\d+)/i)?.[1];
    const relationid = go?.[2] || b.match(/\b(?:data2|relationid)=['"]?(\d+)/i)?.[1];
    const examid = b.match(/examid=['"]?(\d+)/i)?.[1] || b.match(/goTest\((?:[^,]+,){4}\s*['"]?(\d+)/)?.[1];
    const dates = text(b).match(/\d{4}-\d\d?-\d\d?\s+\d\d?:\d\d/g) || [];
    const start = exam || /开始时间/.test(b) ? dates.shift() : '';
    const end = dates.shift();
    const status = b.split(/(?:作业|考试)?状态/).pop().match(/已提交|已完成|待批阅|未批阅|已批阅|已评阅|待互评|未开始|未开考|待做|未完成|待完成|未提交|未交|重[新做]编辑|进行中|已过期|已截止|已结束|已考完/)?.[0] || '';
    const done = /已提交|已完成|批阅|已评阅|已考完/.test(status);
    rows.push({ courseId:c.courseId, course:c.name, name, start,end,status,done, statusReliable:!!status,
      expired:!done && /已过期|已截止|已结束/.test(b), answer_url:c.url,
      externalId:[c.courseId,c.classid,exam?'exam':'work',exam ? examid : workid,relationid || (!workid && !examid ? name+end : '')].join(':'),
      meta:{ courseid:c.courseId,classid:c.classid,cpi:c.cpi,workid,relationid,examid } });
  }
  if (!rows.length && !/暂无|没有(?:作业|考试)|无相关|共\s*0\s*条/.test(text(html))) throw structure();
  return rows;
}
export async function fetchChaoxing({net}) {
  async function get(url, referer) {
    const body = await read(net,url,{ cookieUrl:new URL(url).origin+'/', referer });
    const dead = deadCheck(body);
    if (dead) throw dead;
    return body;
  }
  try {
    const list = parseCourses(await get('https://mooc1-api.chaoxing.com/mycourse/backclazzdata?view=json'));
    return await courses(list, async c => {
      const params = new URLSearchParams({courseid:c.courseId,clazzid:c.classid,vc:1,cpi:c.cpi});
      c.url = `${host}/visit/stucoursemiddle?${params}`;
      const html = await get(c.url), result = { works:[],exams:[],covered:{works:false,exams:false} };
      const failed=new Set();let error;
      const links = html.match(/(?:data|href)\s*=\s*['"]\/(?:work\/getAllWork|exam-ans\/exam\/test)\?[^'"]+/gi);
      if (!links) throw structure();
      for (const link of new Set(links)) {
        const path = link.slice(link.indexOf('/')).replace(/&amp;/g,'&'), exam = path.startsWith('/exam');
        const field=exam?'exams':'works';
        try {
          result[field].push(...parseList(await get(host+path,c.url),c,exam));
          result.covered[field]=!failed.has(field);
        } catch(e){
          error=e;failed.add(field);result.partial=true;result.covered[field]=false;
          if([ERR.AUTH,ERR.CHALLENGE].includes(e?.kind)){result.authKind=e.kind;break;}
        }
      }
      if(error && !Object.values(result.covered).some(Boolean))throw error;
      return result;
    });
  } catch (e) { return failure(e); }
}
export function createChaoxing({bridge,clock={nowMs:Date.now}}) {
  let verified = -Infinity, epoch=0;
  return { id:'chaoxing',host:'mooc1.chaoxing.com',domain:'chaoxing.com', gapMs:1800000,
    hosts:['mooc1','mooc1-api','passport2','i'].map(h=>h+'.chaoxing.com'),
    loggedIn:() => !!bridge.call('hasCookieFor',host+'/').value || (clock.nowMs() >= verified && clock.nowMs()-verified < 1800000),
    onLogout:() => { epoch++; verified = -Infinity; },
    async fetch(ctx) {
      const token=epoch, r = await fetchChaoxing(ctx);
      if (token===epoch && r.ok && !r.authKind) verified = clock.nowMs();
      return r;
    } };
}
