import test from 'node:test';
import assert from 'node:assert/strict';
import {ERR,err} from '../../web/src/core/result.js';
import {createHostBridge} from '../../web/src/platform/host.js';
import {createStorage} from '../../web/src/platform/storage.js';
import {parseList,fetchChaoxing} from '../../web/src/adapters/chaoxing.js';
import {parseActivity,unique,createYuketang} from '../../web/src/adapters/yuketang.js';
import {parseSnapshotTables,fetchZhihuishu} from '../../web/src/adapters/zhihuishu.js';
import {createXiqueer,validReport,parseCapture,htmlToLines} from '../../web/src/adapters/xiqueer.js';
import {pullGrades,parseGradesHtml} from '../../web/src/adapters/gradepull.js';
import {createFree,judgeRoomStatus,parseMatrix} from '../../web/src/adapters/free.js';

function store(){
  const m=new Map();
  return createStorage({bridge:createHostBridge({getPref:k=>m.get(k),setPref:(k,v)=>m.set(k,v),removePref:k=>m.delete(k)})});
}
const ok=body=>({ok:true,body:typeof body==='string'?body:JSON.stringify(body)});
const course={courseId:'1',classid:2,name:'课程甲'};
test('雨课堂明确未交优先于另一接口的得分推断，顺序无关',()=>{
  const base={activityId:7,title:'测验'};
  const explicit=parseActivity({...base,status:'未交'},course);
  const weak=parseActivity({...base,score:80},course);
  assert.equal(weak.done,true);
  for(const pair of [[explicit,weak],[weak,explicit]]) assert.deepEqual(unique(pair),[explicit]);
});
test('知到缺少总数，刚好满页后空页确认覆盖',async()=>{
  let page=0;
  const rows=Array.from({length:5},(_,i)=>({courseId:i+1,recruitId:1}));
  const result=await fetchZhihuishu({net:{async request(url){
    if(url.includes('queryShare')) return ok({code:200,result:{courseOpenDtos:page++ ? [] : rows}});
    return ok({status:200,rt:{studentHomeworkList:[]}});
  }}});
  assert.equal(page,2);
  assert.equal(result.coverage.total,5);
  assert.equal(result.emptyConfirmed,true);
});
const work=`<li><a data2='8' data='7' title='第一章' class='inspectTask'>详情</a>作业状态：已过期</li>`;
test('学习通无内联样式，过期未交保留两个 ID',()=>{
  const [w]=parseList(work,course);
  assert.deepEqual([w.name,w.meta.workid,w.meta.relationid,w.done,w.expired],['第一章','7','8',false,true]);
});
test('学习通试卷 ID 与课程号不同',()=>{
  const [e]=parseList(`<li><a onclick="goTest('1',24,0,'2027-01-03',88,false,'x')">考试</a>考试时间 2027-01-03 08:30 已考完</li>`,course,true);
  assert.deepEqual([e.meta.examid,e.meta.relationid,e.done],['88','24',true]);
});
function cx(second){
  return fetchChaoxing({net:{request:async url=>{
    if(url.includes('backclazzdata')) return ok({result:1,channelList:[1,2].map(id=>({content:{id,course:{data:[{id,name:'甲'}]}}}))});
    if(url.includes('stucoursemiddle')) return ok(`<a href='/work/getAllWork?id=${new URL(url).searchParams.get('courseid')}'>作业</a>`);
    return second(url);
  }}});
}
for(const [html,kind] of [['用户登录',ERR.AUTH],['滑块验证',ERR.CHALLENGE],['页面改版',ERR.STRUCTURE]]){
  test('学习通二级页全失败 '+kind,async()=>{
    const r=await cx(()=>ok(html));
    assert.equal(r.ok,false);assert.equal(r.kind,kind);assert.equal(r.coverage.done,0);
  });
}
test('学习通嵌套异常收敛为部分成功',async()=>{
  const r=await cx(url=>{if(url.endsWith('2')) throw Error();return ok(work);});
  assert.equal(r.partial,true);assert.equal(r.works.length,1);assert.deepEqual(r.courseResults.map(x=>x.status),['ok','failed']);
});
test('学习通权威空列表',async()=>assert.equal((await cx(()=>ok('暂无作业'))).emptyConfirmed,true));

test('雨课堂同名活动、考试、不同班级互不覆盖',()=>{
  const a={title:'测验',activityId:1,classroomId:2};
  const rows=[parseActivity(a),parseActivity(a),parseActivity({...a,activityId:2}),parseActivity(a,{},true),parseActivity({...a,classroomId:3},{},true)];
  assert.equal(unique(rows).length,4);
});
for(const [input,done,reliable] of [[{finished:false},false,true],[{status:'未提交'},false,true],[{},true,false],[{status:'已提交'},true,true]]){
  test('雨课堂得分与状态 '+JSON.stringify(input),()=>{
    const a=parseActivity({name:'任务',score:10,...input});
    assert.deepEqual([a.done,a.statusReliable],[done,reliable]);
  });
}
for(const cap of [false,true]) test('雨课堂分页冻结区域，达到上限 '+cap,async()=>{
  const y=createYuketang({storage:store()}),hosts=new Set();
  let pages=0;
  const r=await y.fetch({syncedAt:0,net:{request:async url=>{
    hosts.add(new URL(url).hostname);y.setRegion('standard');
    let data={id:42};
    if(url.includes('upcoming')) data={upcomingExam:[]};
    if(url.includes('courses/list')) data={list:[{classroom_id:42}]};
    if(url.includes('learn/')) data={activities:Array.from({length:++pages===1||cap?50:1},(_,i)=>({title:'习题',id:pages*100+i}))};
    return ok({code:0,data});
  }}});
  assert.equal(hosts.size,1);assert.equal(r.syncedAt,0);assert.equal(r.partial,cap);assert.equal(r.works.length,cap?500:51);
});

const snapshot={u:'https://online.zhihuishu.com/',text:'列表',rows:[],tables:[],sels:[],raw:'',frames:[{
  u:'https://online.zhihuishu.com/',text:'',sels:[],rows:['药理学 期末考试 2027-01-01 09:00 未开始'],
  tables:['课程名称\t作业名称\t截止时间\t状态\n药理学\t第一章\t2026-12-31 20:00\t已提交']
}]};
test('知到 FIND_JS 顶层及 frame 真实字符串表格与行',()=>{
  const r=parseSnapshotTables(snapshot);
  assert.equal(r.parser,'snapshot-tables');assert.equal(r.works[0].name,'第一章');assert.equal(r.works[0].done,true);
  assert.equal(r.exams[0].start,'2027-01-01 09:00');assert.equal(r.emptyConfirmed,false);
});
test('知到无可信行保留失败',()=>assert.equal(parseSnapshotTables({...snapshot,frames:[]}).kind,ERR.STRUCTURE));
test('知到二维表头按列提取',()=>assert.equal(parseSnapshotTables({tables:[['截止','任务','课程'],['2027-01-02','第二章','药理学']]}).works[0].course,'药理学'));
for(const fail of [false,true]) test('知到 11 门翻页并发与确空，单门失败='+fail,async()=>{
  let active=0,peak=0,page=0,n=0;
  const r=await fetchZhihuishu({net:{async request(url){
    if(url.includes('queryShare')){
      const start=page++*5;
      return ok({code:200,result:{courseOpenDtos:Array.from({length:Math.min(5,11-start)},(_,i)=>({courseId:start+i+1,recruitId:1})),totalCount:11}});
    }
    peak=Math.max(peak,++active);await new Promise(resolve=>setImmediate(resolve));active--;
    if(++n===2&&fail) return err(ERR.TIMEOUT,'超时');
    return ok({status:200,rt:{studentHomeworkList:[],totalCount:0}});
  }}});
  assert.equal(peak,2);assert.equal(page,3);assert.equal(r.coverage.total,11);assert.equal(r.coverage.done,fail?10:11);
  assert.equal(r.emptyConfirmed,!fail);assert.equal(r.partial,fail);
});

const tr=(...cells)=>'<tr>'+cells.map(c=>`<td>${c}</td>`).join('')+'</tr>';
import {mergeGrades} from '../../web/src/domain/grades.js';
import {readFileSync} from 'node:fs';
test('同名异码成绩合并',()=>{
  const {list}=parseGradesHtml(tr('课程代码','课程名称','成绩')+tr('01','甲','80')+tr('02','甲','90'));
  assert.deepEqual(mergeGrades([],list).list.map(g=>g.courseCode),['01','02']);
});
test('知到回放原生 FIND_JS 嵌套重复四列表',()=>{
  const src=readFileSync(new URL('../../android/src/com/xxmu/helper/WebActivity.java',import.meta.url),'utf8').split('String FIND_JS =')[1].split('"return o})()"')[0];
  const js=src.match(/"(?:\\.|[^"\\])*"/g).map(JSON.parse).join('')+'return o})()';
  for(const label of ['开始时间','发布时间']){
    const rows=[`课程名称\t作业名称\t${label}\t截止时间`,'课程甲\t练习一\t2026-12-29 08:00\t2027-01-02 18:30'];
    const location={href:'about:blank'},document={body:{innerText:rows.join('\n')},getElementsByTagName:t=>(t==='tr'?rows:t==='table'?[rows.join('\n')]:[]).map(innerText=>({innerText}))};
    const frame={location,document},snap=Function('window','document','location','return '+js)({frames:[{...frame,frames:[frame]}]},null,location);
    assert.deepEqual(parseSnapshotTables(snap).works.map(x=>x.end),['2027-01-02 18:30']);
  }
});
test('喜鹊学分、嵌套地点、换行时段',()=>{
  const time='2027-01-02 09:00-10:00';
  for(const html of [tr('1','课程甲','2.0',time,'一教101','23'),tr('课程甲','<table>'+tr('一教101')+'</table>',time,'23'),tr('课程名称','考试时间','考场','座位号')+tr('课程甲','2027-01-02<br>09:00<br>10:00','一教101','23')]){
    const [x]=parseCapture(htmlToLines(html));assert.deepEqual([x.course,x.place,x.seat,x.end],['课程甲','一教101','23','2027-01-02 10:00']);
  }
});
test('空教室混合标记',()=>{
  const g=parseMatrix(matrix('class=red').replace('课</td><td></td>','课</td><td class=busy>课</td>')).rooms[0].g[1];
  assert.equal(judgeRoomStatus(g,[1,2]),'unknown');assert.equal(judgeRoomStatus(g,[0,1]),'occupied');
});
test('雨课堂探测业务码、空用户与成功标记',async()=>{
  for(const [reply,kind] of [[{success:true,data:{}},ERR.STRUCTURE],[{code:40000},ERR.REJECTED],[{code:80005},ERR.REJECTED],[{code:50000},ERR.AUTH],[{success:true,data:{id:1}},ERR.NETWORK]]){
    let calls=0;const r=await createYuketang({storage:store()}).fetch({net:{request:async(u,o)=>{assert.equal(o.headers,'xtbz: ykt');return calls++?err(ERR.NETWORK,'断网'):ok(reply);}}});assert.equal(r.kind,kind);assert.equal(calls,kind===ERR.NETWORK?2:1);
  }
});
const report='2026-2027学年第一学期<br>'+tr('课程甲','1月5日 09:00')+tr('课程乙','2027-01-06 23:00','2027-01-07 01:00');
test('喜鹊真实去标签保留行及一月份年份',()=>{
  const list=parseCapture(htmlToLines(report));
  assert.deepEqual(list.map(e=>e.start),['2027-01-05 09:00','2027-01-06 23:00']);
  assert.equal(list[0].hasEnd,false);assert.equal(list[1].end,'2027-01-07 01:00');
});
test('喜鹊隐式跨年',()=>assert.equal(parseCapture('课程甲 2026-12-31 23:00-01:00')[0].end,'2027-01-01 01:00'));
for(const url of ['http://qgjw.hamu.edu.cn/','https://qgjw.xxmu.edu.cn.test/','https://evil@qgjw.hamu.edu.cn','javascript:void(0)']){
  test('喜鹊清除非法旧偏好 '+url,()=>{
    const storage=store();storage.write('xq_auto',{url});
    assert.equal(validReport(url),false);assert.equal(createXiqueer({storage}).status().url,null);assert.equal(storage.read('xq_auto').status,'missing');
  });
}
test('喜鹊手动导入阻断旧请求',async()=>{
  const x=createXiqueer({storage:store()});assert.ok(x.saveUrl('https://qgjw.hamu.edu.cn/exam'));
  const request=x.fetch({net:{request:async()=>ok(report)}});
  assert.ok(x.importSnapshot(report).ok);assert.equal((await request).kind,ERR.STALE);assert.equal(x.canAuto(),false);
});
for(const col of ['成绩','总评成绩','总评','分数']) test('成绩精确列 '+col,()=>{
  const [r]=parseGradesHtml(tr('课程代码','课程名称','平时成绩','学分',col)+tr('01','课程甲','80','2','91')).list;
  assert.deepEqual([r.code,r.score,r.credit,r.termKey],['01','91',2,'未分学期']);
});
test('成绩歧义可选择列',()=>{
  const html=tr('课程','期中成绩','期末成绩')+tr('甲','60','90');
  assert.equal(parseGradesHtml(html).ambiguousColumns,true);assert.equal(parseGradesHtml(html,{scoreColumn:2}).list[0].score,'90');
});
test('成绩三个候选超时逐步诊断',async()=>{
  const r=await pullGrades({request:async()=>err(ERR.TIMEOUT,'timeout')});
  assert.deepEqual(r.diag.map(x=>x.error),Array(3).fill('网络超时'));
});
for(const [map,want] of [[{1:false},'unknown'],[{1:true},'occupied'],[{1:false,2:false},'free']]){
  test('空教室 '+want,()=>assert.equal(judgeRoomStatus(map,[1,2]),want));
}
const matrix=style=>`<tr id='zc_1'><td>甲</td><td>普通</td><td>10</td><td></td><td>1</td><td ${style}>课</td>${'<td></td>'.repeat(6)}</tr>`;
for(const style of [`style='BACKGROUND-color : RED'`,'style="background:#FF0000"',`class='occupied'`]){
  test('空教室占用 '+style,()=>assert.equal(parseMatrix(matrix(style)).rooms[0].g[1][0],true));
}
test('空教室失去全部占用标记',()=>assert.equal(parseMatrix(matrix('')).kind,ERR.STRUCTURE));
test('空教室乱序、跨周、超龄',async()=>{
  const clock={at:0,nowMs(){return this.at;}},waiting=[];
  const free=createFree({clock,term:{xn:2026,xq:1},net:{request:()=>new Promise(resolve=>waiting.push(resolve))}});
  const a=free.load({campus:1,building:1,week:1}),b=free.load({campus:1,building:2,week:2});
  const result=ok(matrix('class="red"'));waiting[1](result);await b;waiting[0](result);
  assert.ok((await a).stale);assert.equal(free.state().building,2);assert.ok(free.nowSummary(2).ok);
  assert.equal(free.nowSummary(1).ok,false);clock.at=900001;assert.equal(free.nowSummary(2).ok,false);
});
