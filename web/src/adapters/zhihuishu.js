import { ERR, err } from '../core/result.js';
import { localMs, stableHash } from '../services/calendar.js';
import { courses, failure, read, structure, success, time } from './common.js';
import { secretStr, HOME_KEY, EXAM_KEY } from './zhs-form.js';

const home = 'https://onlineservice-api.zhihuishu.com';
const exam = 'https://studentexam-api.zhihuishu.com';
const datePattern = /\d{4}[-年/]\d\d?[-月/]\d\d?日?(?:[ T]+\d\d?:\d\d(?::\d\d)?)?/;
export function parseSnapshotTables(snapshot) {
  const works = [], exams = [], seen = new Set();
  const readRows=new Set();
  let source;
  function scan(lines) {
    let header = [];
    for (const row of lines) {
      const cells = (Array.isArray(row) ? row : String(row).split(/\t|\|| {2,}/)).map(v => String(v).trim());
      const line = cells.join(' ');
      const match = datePattern.exec(line);
      if (!match) { if (/作业|任务|考试|考核/.test(line) && /截止|结束|应交|时间/.test(line)) header = cells; continue; }
      const rowKey=JSON.stringify([source,cells]);if(readRows.has(rowKey))continue;
      const pick = re => cells[header.findIndex(x => re.test(x))];
      const titleCol = header.findIndex(x => /作业|任务|考试|考核/.test(x) && !/时间|状态|成绩/.test(x));
      const before = line.slice(0,match.index).trim().split(/\s+/);
      const name = cells[titleCol] || before.pop();
      const course = pick(/课程/) || before.join(' ');
      const status = pick(/状态|成绩|分数/) || line.slice(match.index+match[0].length).trim();
      const isExam = /考试|考核/.test(header[titleCol] || name);
      const preferred=isExam?/开考|开始|考试时间/:/截止|结束|应交/;
      const fallback=header.findIndex(x=>/时间/.test(x)&&!/发布|开始|布置/.test(x));
      const date=(pick(preferred)||cells[fallback])?.match(datePattern)?.[0] || match[0];
      if (!name || !Number.isFinite(localMs(date)) || (titleCol < 0 && !/作业|任务|考试|考核/.test(name) && !(course && /提交|未交|待做|已完成/.test(status)))) continue;
      readRows.add(rowKey);
      const externalId = stableHash(JSON.stringify([isExam,course,name,date]));
      if (seen.has(externalId)) continue;
      seen.add(externalId);
      (isExam ? exams : works).push({ externalId,name,course,status,confidence:'high',done:/已提交|已完成|已批阅/.test(status),[isExam?'start':'end']:date });
    }
  }
  for (const doc of [snapshot,...(snapshot?.frames || [])]) {
    if (!doc) continue;
    source=doc.u;
    const tables = doc.tables || [];
    if (Array.isArray(tables[0]) && !Array.isArray(tables[0][0])) scan(tables);
    else for (const t of tables) scan(Array.isArray(t) ? t : t.split(/\r?\n/));
    scan(doc.rows || []);
    scan(String(doc.text || doc.body || '').split(/\r?\n/));
  }
  return seen.size ? success(works,exams,{mode:'A',parser:'snapshot-tables',partial:true}) : err(ERR.STRUCTURE,'没找到带名称和日期的作业或考试，请打开列表后重新采集');
}

export async function fetchZhihuishu({net,mode='B',snapshot}) {
  async function post(course, payload) {
    const origin = course ? home : exam;
    const path = course ? '/gateway/t/v1/student/course/share/queryShareCourseInfo' : '/studentExam/gateway/t/v1/student/getStudentHomework';
    const raw = await read(net,origin+path,{method:'POST',ct:'application/x-www-form-urlencoded',cookieUrl:origin+'/',referer:origin+'/',
      body:'secretStr='+encodeURIComponent(secretStr(payload,course ? HOME_KEY : EXAM_KEY))});
    const j = JSON.parse(raw);
    const code = +(course ? j.code : j.status);
    if (code === 401 || code === 403) throw err(ERR.AUTH,'请重新登录知到');
    if (code !== 200) throw structure();
    return course ? j.result : j.rt;
  }
  try {
    if (mode === 'A') return parseSnapshotTables(snapshot);
    const list = new Map();
    let total = 0, reported = 0;
    for (let pageNo=1;pageNo<=50;pageNo++) {
      const {courseOpenDtos:rows,totalCount} = await post(true,{status:0,pageNo,pageSize:5});
      if (!Array.isArray(rows)) throw structure();
      for (const c of rows) {
        const id = c.courseId || c.courseInfo?.courseId;
        if (!id || !c.recruitId) throw structure();
        const courseId = `${c.recruitId}:${id}`;
        list.set(courseId,{courseId,id,recruitId:c.recruitId,name:c.courseName || c.courseInfo?.name});
      }
      reported = Math.max(reported,Number(totalCount) || 0);
      // 满页时下一门仅是推测；读到空页后不能继续把它计入总数。
      total = Math.max(reported,list.size + (!reported && rows.length >= 5 ? 1 : 0));
      if (list.size >= total || !rows.length) break;
    }
    const result = await courses([...list.values()],async c => {
      const items = new Map();
      const tasks = [1,2].map(flag => async () => {
        for (let pageNum=0;pageNum<20;pageNum++) {
          const {studentHomeworkList:rows,totalCount} = await post(false,{recruitId:c.recruitId,courseId:c.id,flag,pageSize:100,pageNum});
          if (!Array.isArray(rows)) throw structure();
          for (const x of rows) {
            const name = x.examName || x.homeworkName || x.name;
            if (!name) throw structure();
            const batchId = x.examId ?? x.homeworkId ?? x.id ?? x.examPaperId;
            const end = time(x.endDate || x.endTime), start = time(x.startTime);
            const externalId = JSON.stringify([c.courseId,batchId ?? [name,start,end]]);
            const done = x.state == null ? flag === 2 : +x.state === 4;
            items.set(externalId,{name,start,end,done,status:done?'已提交':[1,5].includes(+x.state)?'待做':'',course:x.courseName || c.name,
              externalId,courseId:c.courseId,meta:{courseId:c.id,recruitId:c.recruitId,batchId,state:x.state}});
          }
          if (totalCount == null ? rows.length < 100 : (pageNum+1)*100 >= +totalCount) return true;
          if (!rows.length) break;
        }
        return false;
      });
      let partial = false;
      for (const task of tasks) if (!await task()) partial = true;
      return {works:[...items.values()],partial};
    },total);
    return {...result,mode:'B'};
  } catch (e) { return failure(e); }
}
export function createZhihuishu({storage,bridge}) {
  return {id:'zhihuishu',host:new URL(home).hostname,domain:'zhihuishu.com',
    hosts:[new URL(home).hostname,new URL(exam).hostname,'online.zhihuishu.com','passport.zhihuishu.com'],
    loggedIn:() => storage.readRaw('zhs_auth') === '1' && [home,exam,'https://online.zhihuishu.com','https://passport.zhihuishu.com'].some(u => bridge.call('hasCookieFor',u+'/').value),
    onLogout:() => { storage.remove('zhs_auth'); storage.remove('zhs_find'); },
    canAuto:() => storage.readRaw('zhs_mode') !== 'A',
    fetch:ctx => fetchZhihuishu({...ctx,mode:storage.readRaw('zhs_mode'),snapshot:storage.read('zhs_find').value})};
}
