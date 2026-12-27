  function pad2(n) { n = String(n); return n.length < 2 ? '0' + n : n; }
  function trim(s) { return String(s == null ? '' : s).replace(/\u00a0/g, ' ').trim(); }
  function splitLines(text) {
    return String(text == null ? '' : text)
      .replace(/\r/g, '\n').replace(/\t/g, ' ').split('\n')
      .map(trim).filter(function (s) { return s.length > 0; });
  }

  function normT(t) { const p = t.replace(/\s/g, '').split(':'); return pad2(+p[0]) + ':' + p[1]; }

  /* 学年范围 → 参考年。青果页面底部/下拉里常有「2026-2027学年第一学期」。
   * 不带年份的日期（11月14日）用它推年：8~12 月归起始年，1~7 月归次年。 */
  function refYearOf(text) {
    const m = /(20\d{2})\s*[-\/\u2013]\s*(20\d{2})/.exec(String(text));
    if (m) return { y1: +m[1], y2: +m[2] };
    const y = new Date().getFullYear();
    return { y1: y, y2: y + 1 };
  }

  /* 一行里的「完整日期 + 时间」。真机卡片是 2026-11-14(11周 星期六)11:00-12:00，
   * 日期与时间之间夹括号周次；表格是 2026-12-20 09:00-11:00。
   * 只认带冒号的时刻，括号里的 11周 不会被误当时刻。 */
  function findDateTime(line) {
    const dm = /(20\d{2})\s*[-\/\u5e74.]\s*(\d{1,2})\s*[-\/\u6708.]\s*(\d{1,2})/.exec(line);
    if (!dm) return null;
    const date = dm[1] + '-' + pad2(+dm[2]) + '-' + pad2(+dm[3]);
    const after = line.slice(dm.index + dm[0].length);
    const tm = after.match(/\d{1,2}\s*:\s*\d{2}/g) || [];
    const norm = function (t) { const p = t.replace(/\s/g, '').split(':'); return pad2(+p[0]) + ':' + p[1]; };
    let endIdx = line.length;
    if (tm.length) {
      const lastT = tm[tm.length - 1];
      const pos = line.lastIndexOf(lastT);
      if (pos >= 0) endIdx = pos + lastT.length;
    }
    return {
      index: dm.index, endIdx: endIdx, date: date,
      t1: tm[0] ? norm(tm[0]) : '',
      t2: tm[1] ? norm(tm[1]) : '',
    };
  }

  /* v1.1.69：青果表格有时把「11月14日」和「11:00-12:00」写成不带年份的两行。
   * 必须带「月」字才认，避开「1-2 节」「第 3 教学楼」这类数字被当成日期。 */
  function findMdDateTime(line, ry) {
    if (!/\u6708/.test(String(line))) return null;
    const re = /(?:^|[^\d])(\d{1,2})\s*\u6708\s*(\d{1,2})\s*\u65e5?/g;
    let m = null, mo = 0, day = 0, x;
    while ((x = re.exec(line))) {
      const a = +x[1], b = +x[2];
      if (a >= 1 && a <= 12 && b >= 1 && b <= 31) { m = x; mo = a; day = b; break; }
    }
    if (!m) return null;
    const r = ry || refYearOf(line);
    const yy = mo >= 8 ? r.y1 : r.y2;
    const date = yy + '-' + pad2(mo) + '-' + pad2(day);
    const after = line.slice(m.index + m[0].length);
    const tm = after.match(/\d{1,2}\s*:\s*\d{2}/g) || [];
    let endIdx = line.length;
    if (tm.length) {
      const lastT = tm[tm.length - 1];
      const pos = line.lastIndexOf(lastT);
      if (pos >= 0) endIdx = pos + lastT.length;
    }
    return {
      index: m.index, endIdx: endIdx, date: date,
      t1: tm[0] ? normT(tm[0]) : '',
      t2: tm[1] ? normT(tm[1]) : '',
    };
  }

  function cleanCourse(s) {
    return trim(s)
      .replace(/\[[A-Za-z0-9_\-]+\]/g, ' ')     /* 去掉 [yg0231] 课程代码 */
      .replace(/[:：]/g, ' ')
      .replace(/^\s*\d+[\s.\u3001,\uff0c]*\s*/, '') /* 去掉行首序号 */
      .replace(/\s+/g, ' ').trim();
  }

  /* v1.1.73：轮次那一格常被青果写成「2026-2027学年第一学期期中考试」，
   * 直接拼进标题就变成一整行长的「高等数学B1 5.0（2026-2027学年第一学期期中考试）」。
   * 学年学期是页面抬头，不是轮次本身，剥掉只留「期中考试」；
   * 剥完什么都不剩就干脆不要这个括号，而不是留个空括号。
   * 真机来源：m03292 截图里那条待完成，标题两行、副行还重复课程名。 */
  function cleanRound(s) {
    let t = trim(s);
    if (!t) return '';
    t = t.replace(/20\d{2}\s*[-–\/\u2013]\s*20\d{2}\s*学年/g, ' ');
    t = t.replace(/第?\s*[一二三四1-4]\s*学期/g, ' ');
    t = t.replace(/学年|学期/g, ' ');
    t = t.replace(/[（(]\s*[)）]/g, ' ');
    t = t.replace(/\s+/g, ' ').trim();
    t = t.replace(/^[·、,，:：\-\s]+|[·、,，:：\-\s]+$/g, '');
    if (t.length > 20) t = t.slice(0, 20).trim();
    return t;
  }

  function isCourseLike(s) {
    const t = trim(s);
    if (!t || t.length < 2 || t.length > 60) return false;
    if (/[:\uff1a]/.test(t)) return false;                    /* 标签行 */
    if (/^20\d{2}[-\/\u5e74.]/.test(t)) return false;         /* 日期 / 学年开头 */
    if (/\u5b66\u5e74|\u5b66\u671f/.test(t)) return false;    /* 学年 / 学期 */
    if (/\u8fd8\u5269|\u5269\u4f59|\u5012\u8ba1\u65f6/.test(t)) return false; /* 还剩X天 */
    if (/^\*+$/.test(t) || /^\d+(?:\.\d+)?$/.test(t)) return false; /* 座位** / 纯数字 */
    /* v1.1.72：页面上的按钮字和表头也不能当课程名。真机就是靠这个让
     * 「考试安排表」这一行冒充了课程，配上一串日期拼出一场假考试。 */
    if (/\u5b89\u6392\u8868|\u68c0\u7d22|\u6253\u5370|\u5bfc\u51fa|\u67e5\u8be2|\u5e8f\u53f7|\u6279\u6b21|\u8bfe\u7a0b\u540d\u79f0/.test(t)) return false;
    const c = t.replace(/\s/g, '');
    if (/^(\u8003\u8bd5\u5730\u70b9|\u8003\u8bd5\u6027\u8d28|\u8003\u6838\u65b9\u5f0f|\u8f6e\u6b21|\u5b66\u5206|\u5ea7\u4f4d\u53f7|\u5e8f\u53f7|\u8bfe\u7a0b\u540d\u79f0|\u8003\u8bd5\u65f6\u95f4|\u8003\u573a|\u8003\u8bd5\u72b6\u6001)/.test(c)) return false;
    if (/[A-Za-z\u4e00-\u9fa5]/.test(t) === false) return false;
    return true;
  }

  /* 在一段行里按标签取值：标签字间空格（学    分 / 座 位 号）都能认，
   * 值里的空格压成一个，不丢地点那种有意义的空格。 */
  function findVal(arr, label) {
    const re = new RegExp(label.split('').join('\\s*') + '\\s*[:\uff1a]\\s*(.+)');
    for (let i = 0; i < arr.length; i++) {
      const m = arr[i].match(re);
      if (m) return trim(m[1]).replace(/\s+/g, ' ');
    }
    return '';
  }
  function hasPlace(s) {
    return /[\u697c\u6559\u5ba4\u6821\u533a\u8003\u573a\u5ba4\u5ea7\u53f7]/.test(s) && trim(s).length >= 2;
  }

  /* 解析一整段文本（top 页 / 某个 frame / rows 或 tables 拼出来的块）。 */
  function parseOneText(text) {
    const lines = splitLines(text.replace(/[ \t]*\|[ \t]*/g,' '));
    const ry = refYearOf(text);
    const hits = [];
    lines.forEach(function (ln, i) {
      const dt = findDateTime(ln) || findMdDateTime(ln, ry);
      if (dt) hits.push({ i: i, dt: dt });
    });
    const out = [];

    hits.forEach(function (hit, k) {
      const di = hit.i;
      const dt = hit.dt;
      /* 表格里日期和时刻可能分成两行（「11月14日」/「11:00-12:00」），
       * 向下看两行把时刻配回来；配不到就留空，绝不臆造 00:00。 */
      if (!dt.t1) {
        for (let q = di + 1; q <= Math.min(di + 2, lines.length - 1) && q !== hits[k+1]?.i; q++) {
          const tm2 = String(lines[q]).match(/\d{1,2}\s*:\s*\d{2}/g) || [];
          if (tm2.length) {
            dt.t1 = normT(tm2[0]);
            dt.t2 = tm2[1] ? normT(tm2[1]) : '';
            break;
          }
        }
      }
      const line = lines[di];
      const lo = k === 0 ? Math.max(0, di - 16) : (hits[k - 1].i + 1);
      const prefix = trim(line.slice(0, dt.index));
      const suffix = trim(line.slice(dt.endIdx));
      const seg = lines.slice(lo, di + 1);

      /* 课程名：① 窗口内的 [代码]课程 行优先（卡片式最可靠）；
       *        ② 同一行日期前的部分（表格把课程和时间放一行）；
       *        ③ 再退而求其次取窗口里最近的「像课程」的行。 */
      let course = '';
      for (let i = di - 1; i >= lo; i--) {
        const m = lines[i].match(/\[[A-Za-z0-9_\-]+\]\s*([^\s].*)/);
        if (m) { course = cleanCourse(m[1]); break; }
      }
      if (!course && isCourseLike(prefix)) course = cleanCourse(prefix);
      if (!course) {
        for (let i = di - 1; i >= lo; i--) {
          if (isCourseLike(lines[i])) { course = cleanCourse(lines[i]); break; }
        }
      }

      const place = findVal(seg, '\u8003\u8bd5\u5730\u70b9')
        || findVal(seg, '\u8003\u573a')
        || (hasPlace(suffix) ? cleanCourse(suffix) : '');
      const credit = findVal(seg, '\u5b66\u5206');
      const roundRaw = findVal(seg, '\u8f6e\u6b21');
      const round = cleanRound(roundRaw);
      const nature = findVal(seg, '\u8003\u8bd5\u6027\u8d28');
      const seat = findVal(seg, '\u5ea7\u4f4d\u53f7');

      /* 时间：两个时刻都在才写起止；只有一个或没有就留空，绝不臆造 00:00。 */
      const start = dt.t1 ? (dt.date + ' ' + dt.t1) : '';
      const second = findDateTime(line.slice(dt.index+10));
      const nextDay = new Date(Date.parse(dt.date)+86400000);
      if (!Number.isFinite(+nextDay)) return;
      const endDate = second?.date || (dt.t2 < dt.t1 ? nextDay.toISOString().slice(0,10) : dt.date);
      const end = dt.t2 ? (endDate + ' ' + dt.t2) : '';
      /* v1.1.72：没有课程名的条目一律丢弃。
       * 真机（m03025「还是不行」）那条「未标注课程 · — ~ —」就是这么来的：
       * 重放拿到的是外壳页，只有零星日期/时刻字样，硬拼出一场假考试挂在待完成里。
       * 「考试安排表」这种按钮/标题行也已被 isCourseLike 挡住。宁可这轮判失败、
       * 保旧快照，也不许凭空造一场要人去考的考试。 */
      if (!course) return;
      const label = course;
      out.push({
        course: label,
        /* v1.1.73：标题只放课程名。轮次（期中考试）单列成 subtitle/详情字段，
         * 以前拼成「高等数学B1 5.0（2026-2027学年第一学期期中考试）」——
         * 学年抬头冒充轮次，标题两行还没信息量。 */
        name: label,
        start, end, hasEnd:!!end, externalId:course+'|'+start,
        status: '',                 /* 读不到状态一律留空，绝不写「已完成」 */
        place: place, credit: credit, round: round, nature: nature, seat: seat,
        source: 'xiqueer',
      });
    });
    return out;
  }

  /* FIND_JS 回传对象 {u,text,rows,tables,sels,frames:[{u,text,rows,tables,sels}],raw}；
   * 粘贴导入给的是纯文本。把每个「文档」（top + 递归到的每个 frame）的
   * text / rows / tables 各当成一段文本解析，再按 课程|开考时间 去重。
   * 注意：raw 只用于「认不出时摊给用户看」，不进解析块——它是上面那些块的
   * 拼接，重复进解析会产生一堆「未标注课程」的影子条目。 */
  function collectBlocks(input) {
    const blocks = [];
    function addText(t) { const s = trim(t); if (s) blocks.push(s); }
    function addRows(rs) {
      if (!Array.isArray(rs) || !rs.length) return;
      blocks.push(rs.map(function (r) { return trim(r).replace(/\t/g, ' '); }).join('\n'));
    }
    function addTables(ts) {
      if (!Array.isArray(ts)) return;
      ts.forEach(function (t) {
        if (typeof t === 'string' && trim(t)) blocks.push(trim(t).replace(/\t/g, ' '));
        else if (Array.isArray(t)) addRows(t);
      });
    }
    function addDoc(d) {
      if (!d || typeof d !== 'object') { if (typeof d === 'string') addText(d); return; }
      addText(d.text);
      addRows(d.rows);
      addTables(d.tables);
      if (Array.isArray(d.frames)) d.frames.forEach(addDoc);
    }
    if (typeof input === 'string') {
      const s = trim(input);
      if (s.charAt(0) === '{') {
        let o = null; try { o = JSON.parse(s); } catch (e) { o = null; }
        if (o && typeof o === 'object') { addDoc(o); return blocks; }
      }
      addText(s);
    } else addDoc(input);
    return blocks;
  }

  export function parseCapture(input) {
    const blocks = collectBlocks(input);
    const out = [];
    const seen = {};
    blocks.forEach(function (text) {
      parseTableText(text).forEach(function (e) {
        const key = e.course + '|' + e.start;
        if (seen[key]) return;
        seen[key] = 1;
        out.push(e);
      });
    });
    return out;
  }

import { success, structure, read, failure } from './common.js';
import { ERR, err } from '../core/result.js';
function parseTableText(text){
  const year=refYearOf(text), rows=[], rest=[];
  let header=[];
  for(const line of text.split('\n')){
    if(!line.includes('|')){rest.push(line);continue;}
    const cells=line.split('|').map(trim);
    const date=cells.findIndex(s=>findDateTime(s)||findMdDateTime(s,year));
    if(date<0){
      if(cells.some(s=>/课程|科目/.test(s)))header=cells;
      else rest.push(line);
      continue;
    }
    const col=re=>header.findIndex(h=>re.test(h));
    const name=col(/课程名称|科目|^课程$|课名/), location=col(/地点|考场|教室/), seat=col(/座位|座号/);
    const course=cells[name]||cells.find((s,i)=>i!==date&&i!==location&&i!==seat&&s&&!/^\d+(?:\.\d+)?$/.test(s));
    if(!course){rest.push(line);continue;}
    const times=cells.filter((s,i)=>i===date||/\d{1,2}:\d{2}/.test(s));
    const when=times.join(' '),dt=findDateTime(when)||findMdDateTime(when,year);
    const [exam]=parseOneText(`${course} ${dt.date} ${when.slice(dt.index).replace(/^.*?(?=\d{1,2}:\d{2}|$)/,'')}`);
    if(!exam){rest.push(line);continue;}
    const other=cells.filter((s,i)=>s&&s!==course&&!times.includes(s)&&i!==seat&&!/^\d+(?:\.\d+)?$/.test(s));
    rows.push({...exam,course,place:cells[location]??other[0]??'',seat:cells[seat]??(date<cells.length-1&&/^\d+$/.test(cells.at(-1))?cells.at(-1):'')});
  }
  return rows.concat(parseOneText(rest.join('\n')));
}

export function htmlToLines(html) {
  // 每层行独立收集单元格；内嵌单格地点作为外层的独立列。
  const stack=[], lines=[];
  let outside='';
  const clean=s=>s.replace(/&(?:nbsp|ensp|emsp);|\s+/gi,' ').trim();
  const flush=()=>{if(clean(outside))lines.push(clean(outside));outside='';};
  const raw=html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,'');
  for(const token of raw.match(/<[^>]*>|[^<]+/g)||[]){
    const row=stack.at(-1);
    if(/^<tr\b/i.test(token)){flush();stack.push([]);}
    else if(row&&/^<t[dh]\b/i.test(token))row.push('');
    else if(row&&/^<\/tr\b/i.test(token)){
      stack.pop();const cells=row.map(clean),parent=stack.at(-1);
      if(parent&&cells.length===1){if(parent.at(-1))parent.push('');parent[parent.length-1]=cells[0];}
      else lines.push(cells.join(' | '));
    }else if(row?.length)row[row.length-1]+=token.startsWith('<')?' ':token;
    else if(/^<(?:br\b|\/(?:p|div)\b)/i.test(token))flush();
    else if(!token.startsWith('<'))outside+=token;
  }
  flush();return lines.join('\n');
}
export function validReport(url) {
  try {
    const u = new URL(url);
    return !u.username && !u.password && !u.port && u.protocol==='https:' && /^qgjw\.(hamu|xxmu)\.edu\.cn$/.test(u.hostname);
  } catch { return false; }
}
export function createXiqueer({storage,clock={nowMs:Date.now}}) {
  let revision=0;
  function status() {
    const pref=storage.read('xq_auto').value;
    if (pref?.url && !validReport(pref.url)) storage.remove('xq_auto');
    const meta=storage.read('xq_meta',{}).value;
    return {...meta,url:validReport(pref?.url) && meta.manualOverrideAt==null ? pref.url : null};
  }
  function saveUrl(url) {
    revision++;
    if (!validReport(url)) { storage.remove('xq_auto'); return false; }
    const {url:old,...meta}=status();
    return storage.write('xq_meta',{...meta,manualOverrideAt:null}).ok && storage.write('xq_auto',{url}).ok;
  }
  function parse(input,manual=true,term='') {
    const exams=parseCapture(typeof input==='string'?term+'\n'+htmlToLines(input):input);
    if (!exams.length) return structure();
    const at=clock.nowMs(), {url,...meta}=status();
    if (manual) revision++;
    storage.write('xq_meta',{...meta,lastSuccessAt:at,...(manual?{manualOverrideAt:at,importedAt:at}:{})});
    return success([],exams);
  }
  async function fetch({net,term}) {
    const {url}=status(), id=revision;
    if (!url) return err(ERR.REJECTED,'请先确认自动同步地址');
    try {
      const html=await read(net,url,{cookieUrl:new URL(url).origin});
      if (revision!==id) return err(ERR.STALE,'已切换导入方式');
      return /凭证失效|type=['"]?password/i.test(html)?err(ERR.AUTH,'请重新登录教务'):parse(html,false,term);
    } catch(e) { return failure(e); }
  }
  return {id:'xiqueer',status,saveUrl,importSnapshot:parse,fetch,canAuto:()=>!!status().url,
    hosts:['qgjw.hamu.edu.cn','qgjw.xxmu.edu.cn'],
    importToHub(hub,input,meta={}){const r=parse(input,true,meta.term);return r.ok?hub.commitManual('xiqueer',r,meta):r;},
    onLogout(){revision++;storage.remove('xq_auto');storage.remove('xq_meta');}};
}
