import { ERR, err } from '../core/result.js';
import { courses, failure, read, structure, time } from './common.js';

const regions = new Map(Object.entries({changjiang:'changjiang',standard:'www',hetang:'pro',huanghe:'huanghe'}));
function arrays(data, key, matches, depth = 0) {
  if (!data || typeof data !== 'object' || depth > 6) return [];
  if (Array.isArray(data[key])) return [data[key]];
  if (Array.isArray(data) && data.some(matches)) return [data];
  const found = [];
  for (const v of Object.values(data)) found.push(...arrays(v,key,matches,depth+1));
  return found;
}
export function parseActivity(a, c = {}, exam = false) {
  const name = a.examName || a.exam_name || a.title || a.name;
  if (!name) throw structure();
  const p = a.progress || a, status = p.status ?? a.homework_status ?? a.submit_status;
  const finished = a.is_finished ?? a.finished ?? p.finished;
  const explicit = status != null || finished != null;
  const done = explicit ? !/未交|未提交|未完成|待做|待交/.test(status) && finished !== false &&
    (finished === true || /已完成|已提交|已批阅|待批阅/.test(status)) :
    (p.total > 0 && p.done >= p.total) || (p.user_score ?? p.score) > 0;
  const activityId = a.activityId ?? a.activity_id ?? a.resourceId ?? a.resource_id ?? a.examId ?? a.id;
  const course = c.name || a.courseName || a.course_name || a.course?.name || a.classroomName || a.classroom?.name;
  const courseId = String(c.courseId ?? a.classroomId ?? a.classroom_id ?? a.courseId ?? a.course_id ?? a.course?.id ?? course ?? '');
  const start = time(a.startTime ?? a.start_time ?? a.start ?? a.examStartTime ?? a.begin_time);
  const end = time(a.end_time ?? a.endTime ?? a.deadline ?? a.due_time ?? a.end_date ?? a.dueTime ?? a.score_deadline ?? a.end ?? a.examEndTime ?? a.finish_time);
  return { name,course,courseId,start,end,done,status,statusReliable:explicit,place:a.classroomName || a.position || a.place,
    externalId:JSON.stringify([exam?'exam':'work',courseId,activityId ?? [name,start,end]]),
    meta:{activityId,resourceId:a.resourceId,classroomId:c.classroomId ?? a.classroomId,courseId:c.remoteId ?? a.courseId,finished,status} };
}
export function unique(rows) {
  const byId = new Map();
  for (const row of rows) {
    const prior = byId.get(row.externalId);
    if (!prior || (!prior.statusReliable && row.statusReliable)) byId.set(row.externalId,row);
  }
  return [...byId.values()];
}

export function createYuketang({storage}) {
  const region = () => storage.readRaw('ykt_region') || 'changjiang';
  const host = () => `${regions.get(region()) || 'changjiang'}.yuketang.cn`;
  let epoch=0;
  function setRegion(id) {
    if(!regions.has(id)||!storage.writeRaw('ykt_region',id)) return false;
    epoch++;
    return true;
  }
  async function fetch({net,host:frozen = host(),syncedAt}) {
    const base = `https://${frozen}`;
    async function api(path) {
      const o = JSON.parse(await read(net,base+path,{headers:'xtbz: ykt',cookieUrl:base+'/',referer:base+'/'}));
      const code=String(o.errcode??o.code);
      if (['50000','401002','10005'].includes(code) || /UNAUTHENTICATED|未登录/.test(o.msg)) throw err(ERR.AUTH,'请重新登录雨课堂');
      if(['40000','80005'].includes(code))throw err(ERR.REJECTED,'请核对雨课堂登录区域');
      if (!(typeof o.success === 'boolean' ? o.success : String(o.errcode ?? o.code) === '0')) throw structure();
      return o.data;
    }
    try {
      const user=await api('/api/v3/user/basic-info');
      if(!user||typeof user!=='object'||Array.isArray(user)||!Object.keys(user).length)throw structure();
      const live = await api('/api/v3/classroom/on-lesson-upcoming-exam');
      const {list} = await api('/v2/api/web/courses/list?identity=2');
      const result = await courses(list.map(x => {
        if (!x.classroom_id) throw structure();
        return {courseId:String(x.classroom_id),classroomId:x.classroom_id,remoteId:x.course?.id,name:x.course?.name || x.name};
      }), async c => {
        const id = encodeURIComponent(c.courseId), works = [];
        let partial = true;
        for (let page=0;page<10;page++) {
          const data = await api(`/v2/api/web/logs/learn/${id}?actype=-1&page=${page}&offset=50&sort=-1`);
          const [rows] = arrays(data,'activities',a => a?.title || a?.name);
          if (!rows) throw structure();
          for (const a of rows) if (![9,14].includes(+a.type)) works.push(parseActivity(a,c));
          if (rows.length < 50) { partial = false; break; }
        }
        if (c.remoteId) {
          const progress = await api(`/c27/online_courseware/schedule/course/progress/?classroom_id=${id}&course_id=${encodeURIComponent(c.remoteId)}`);
          const groups = arrays(progress,'section_leaf_list',v => v?.leaf_type != null);
          if (!groups.length && progress?.course_progress?.length !== 0) partial = true;
          for (const group of groups) for (const a of group) {
            if ([5,6,19].includes(+a.leaf_type) || a.score_deadline > 0 || /未交|未完成|待交|待做|进行中|未提交/.test(a.progress?.status)) works.push(parseActivity(a,c));
          }
        }
        return {works:unique(works),partial};
      });
      if (!result.ok) return result;
      result.exams = unique(live.upcomingExam.map(a => parseActivity(a,{},true)));
      if (result.exams.length) result.emptyConfirmed = false;
      if (syncedAt != null) result.syncedAt = syncedAt;
      return result;
    } catch (e) { return failure(e); }
  }
  return {id:'yuketang',host,hosts:[...regions.values()].map(h=>h+'.yuketang.cn'),domain:'yuketang.cn',region,regionEpoch:()=>epoch,setRegion,fetch};
}
