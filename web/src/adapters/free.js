  const HOST = 'https://qgjw.hamu.edu.cn';
  const P_DROP = '/frame/droplist/getDropLists.action';
  const P_MATRIX = '/kbbp/dykb.fjsickkxzcjc_data.jsp';
  const REFERER = HOST + '/kbbp/dykb.fjsickkxzcjc.html?menucode=SB12';
  function matrixBody(campus, build, week, t) {
    const f = [
      ['xnxq', t.xn + ',' + t.xq],
      ['xn', t.xn],
      ['xn1', ''],
      ['_xq', ''],
      ['xq_m', t.xq],
      ['jslx', ''],
      ['selXQ', campus],
      ['selLF', build],
      ['selJSI', ''],           // 留空 = 整栋，而不是某一个房间
      ['selJSLX', ''],
      ['txtZC', String(week)],
      ['rad_jc', '1'],
      ['lyjc', '1'],
      ['menucode_current', 'SB12']
    ];
    return f.map(kv => kv[0] + '=' + encodeURIComponent(kv[1])).join('&');
  }

import { structure, text, failure, read } from './common.js';
export function judgeRoomStatus(map, sections) {
  const cells = sections.map(s => map instanceof Map ? map.get(s) : map[s]);
  if (cells.includes(true)) return 'occupied';
  return cells.length && cells.every(c => c === false) ? 'free' : 'unknown';
}
const occupied = /background(?:-color)?\s*:\s*(?:red|#ff0000)\b|class\s*=\s*['"]?[^>]*?\b(?:occupied|red)\b/i;
export function parseMatrix(html) {
  const rooms = [];
  let room, marked = false;
  for (const row of html.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || []) {
    const cols = row.match(/<td\b[^>]*>[\s\S]*?<\/td>/gi) || [];
    if (/^<tr\b[^>]*\bid\s*=\s*['"]?zc_\d+/i.test(row)) {
      if (cols.length !== 12 || !text(cols[0])) return structure();
      room = {room:text(cols[0]),type:text(cols[1]),seats:+text(cols[2]),g:{}};
      rooms.push(room);
      cols.splice(0,4);
    }
    if (!room || !cols.length) continue;
    const label = text(cols.shift()).replace(/&ensp;|\s/g,'');
    if (!/^\d+$|^傍晚/.test(label)) continue;
    if (cols.length !== 7) return structure();
    const flags = cols.map(c => occupied.test(c) ? true : /^(?:空闲|空|&nbsp;)?$/.test(text(c)) && !/\b(?:busy|unknown)\b/i.test(c) ? false : null);
    if (flags.includes(true)) marked = true;
    if (label.startsWith('傍晚')) room.bang = room.g['傍晚'] = flags;
    else room.g[+label] = flags;
  }
  return marked ? {ok:true,rooms} : structure();
}
export function createFree({net,term,clock={nowMs:Date.now}}) {
  const cache = new Map(), latest = new Map();
  let reqId = 0, current;
  const post = (path,body) => read(net,HOST+path,{method:'POST',body,ct:'application/x-www-form-urlencoded',cookieUrl:HOST,referer:REFERER});
  async function list(campus) {
    try {
      const data = JSON.parse(await post(P_DROP,'comboBoxName=MsSchoolArea'+(campus?'_LF':'')+'&paramValue='+encodeURIComponent(campus?'ssxq='+campus:'')));
      return Array.isArray(data) ? {ok:true,list:data} : structure();
    } catch(e) { return failure(e); }
  }
  async function load({campus,building,week}) {
    const key = JSON.stringify([campus,building,week,term]), id = ++reqId;
    current = {key,campus,building,week,reqId:id};
    latest.set(key,id);
    let result;
    try { result = parseMatrix(await post(P_MATRIX,matrixBody(campus,building,week,term))); }
    catch(e) { result = failure(e); }
    const snapshot = {...result,campus,building,week,reqId:id,at:clock.nowMs()};
    if (latest.get(key) === id && result.ok) cache.set(key,snapshot);
    if (id === reqId) current = {...snapshot,key};
    return {...snapshot,stale:id !== reqId};
  }
  function nowSummary(week) {
    const s = cache.get(current?.key), age = clock.nowMs()-s?.at;
    return s && s.week === week && age >= 0 && age <= 900000 ? s : {ok:false,error:'请刷新本周空教室'};
  }
  return {load,list,nowSummary,state:()=>current};
}
