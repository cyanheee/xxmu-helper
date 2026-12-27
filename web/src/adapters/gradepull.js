  const BASE = 'https://qgjw.hamu.edu.cn';
  const REFERER = BASE + '/frame/homes.action';
  const PATHS = [
    '/student/xscj.stuckcj.jsp?menucode=S40303',
    '/student/xscj.wdcj.jsp?menucode=S40303',
    '/student/cjcx.xscj.jsp?menucode=S40303'
  ];
  function cellText(html) {
    let s = String(html == null ? '' : html);
    s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ')
         .replace(/<style[\s\S]*?<\/style>/gi, ' ')
         .replace(/<!--[\s\S]*?-->/g, ' ')
         .replace(/<br\s*\/?>/gi, ' ')
         .replace(/<[^>]*>/g, ' ');
    s = s.replace(/&nbsp;|&ensp;|&emsp;|&#160;/gi, ' ')
         .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
         .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
         .replace(/&amp;/gi, '&');
    return s.replace(/\s+/g, ' ').trim();
  }
  /* @end */

  /* @testable:rowsOf */
  function rowsOf(html) {
    const rows = [];
    const re = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let m;
    while ((m = re.exec(String(html || '')))) {
      const cells = [];
      const cre = /<(td|th)\b[^>]*>([\s\S]*?)<\/\1>/gi;
      let c;
      while ((c = cre.exec(m[1]))) cells.push(cellText(c[2]));
      if (cells.length) rows.push(cells);
    }
    return rows;
  }

import { ERR, err } from '../core/result.js';
import { structure, failure, read } from './common.js';
export const normalizeTermKey = t => String(t || '').trim() || '未分学期';
export function parseGradesHtml(html,{scoreColumn,normalizeTerm=normalizeTermKey}={}) {
  const list = [];
  let cols;
  for (const row of rowsOf(html)) {
    const find = re => row.findIndex(v=>re.test(v.replace(/\s/g,'')));
    const name = find(/^(课程|科目)(名|名称)?$/);
    if (name >= 0) {
      const candidates = row.map((label,index)=>({label,index})).filter(c=>/成绩|分数|总评/.test(c.label));
      const exact = candidates.filter(c=>/^(总评成绩|成绩|总评|分数)$/.test(c.label.trim()));
      const choices = exact.length ? exact : candidates;
      if (!choices.length) { cols=null; continue; }
      const score = candidates.find(c=>c.index===scoreColumn) || (choices.length===1 && choices[0]);
      if (!score) return {...structure(),ambiguousColumns:true,candidates,list:[]};
      cols = {name,score:score.index,code:find(/课程(号|编号|代码)|课号/),credit:find(/^学分$/),term:find(/学期/),teacher:find(/教师|老师|任课/)};
    } else if (cols && row[cols.name] && !/^(合计|总计|平均|小计|备注|说明)/.test(row[cols.name]) && (row[cols.score] || row[cols.credit])) {
      list.push({name:row[cols.name],code:row[cols.code]||'',courseCode:row[cols.code]||'',score:row[cols.score]||null,credit:Math.abs(+row[cols.credit])||0,
        teacher:row[cols.teacher]||'',term:row[cols.term]||'',termKey:normalizeTerm(row[cols.term]||'')});
    }
  }
  return list.length ? {ok:true,list} : {...structure(),list};
}
export async function pullGrades(net,opts) {
  const diag=[];
  let result;
  for (const path of PATHS) {
    try {
      const html = await read(net,BASE+path,{cookieUrl:BASE,referer:REFERER});
      result = /凭证失效|type=['"]?password/i.test(html) ? err(ERR.AUTH,'请重新登录教务') : parseGradesHtml(html,opts);
    } catch(e) { result=failure(e); }
    diag.push({path,kind:result.kind,error:result.kind===ERR.TIMEOUT?'网络超时':result.error});
    if (result.ok || result.ambiguousColumns || [ERR.AUTH,ERR.CHALLENGE].includes(result.kind)) break;
  }
  return {...result,diag};
}
