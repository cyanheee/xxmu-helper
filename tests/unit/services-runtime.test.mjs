import test from 'node:test';
import assert from 'node:assert/strict';
import {createStorage} from '../../web/src/platform/storage.js';
import {createHostBridge} from '../../web/src/platform/host.js';
import {createSnapshotStore} from '../../web/src/state/snapshot.js';
import {createEventBus,TOPICS} from '../../web/src/core/bus.js';
import {ERR,err} from '../../web/src/core/result.js';
import {createNet,createLimiter,decodeBridgeBody} from '../../web/src/services/net.js';
import {createSourceHub} from '../../web/src/services/sources.js';
import {buildIcs,runsOf} from '../../web/src/services/ics.js';
import {buildDesiredEvents,createReminderService} from '../../web/src/services/reminders.js';
import {buildDiagnostics} from '../../web/src/services/diagnostics.js';
import {needUpgrade} from '../../web/src/services/update.js';

const base=1800000000000;
function env(host={}){
  const map=new Map(),bus=createEventBus(),clock={at:base,nowMs(){return this.at;}};
  const bridge=createHostBridge({getPref:k=>map.get(k),setPref:(k,v)=>map.set(k,v),removePref:k=>map.delete(k),...host});
  const storage=createStorage({bridge});
  return {bridge,bus,clock,storage,snaps:createSnapshotStore({storage,clock})};
}
for(const [raw,kind] of [['ERR:connect',ERR.NETWORK],['ERR:timeout',ERR.TIMEOUT],['ERR:401',ERR.AUTH],['403|',ERR.AUTH],['504|',ERR.TIMEOUT],['500|',ERR.NETWORK],['429|',ERR.RATE_LIMIT],['200|请输入验证码',ERR.CHALLENGE],['200|<input type=password>',ERR.AUTH],['bad',ERR.STRUCTURE]]){
  test('桥错误 '+raw,()=>assert.equal(decodeBridgeBody(raw).kind,kind));
}
test('严格 UTF8 字节',()=>assert.equal(decodeBridgeBody('200|'+Buffer.from('课程').toString('latin1')).body,'课程'));
test('GBK 回退',()=>assert.equal(decodeBridgeBody('200|\xd6\xd0\xce\xc4').body,'中文'));
const url='https://a.test/';
for(const bad of ['http://a.test/','https://a.test.evil/','https://a.test:8888/','https://user@a.test/','invalid']){
  test('跨域或非法凭据 '+bad,async()=>{
    let calls=0;
    const net=createNet(env({httpFetchCkAsync(){calls++;}}));
    assert.equal((await net.request(url,{cookieUrl:bad})).kind,ERR.REJECTED);
    assert.equal(calls,0);
  });
}
for(const method of ['POST','PUT','DELETE']) test(method+' 网络异常只发一次',async()=>{
  const calls=[];
  const net=createNet(env({httpFetchAsync(...args){calls.push(args);net.handleHttpDone(args[0],'ERR:timeout');}}));
  assert.equal((await net.request(url,{method,multipart:true})).kind,ERR.TIMEOUT);
  assert.deepEqual(calls.map(a=>a.slice(1)),[[url,method,'','','','1']]);
});
test('带 Cookie 的参数顺序与回调清理',async()=>{
  let args;
  const net=createNet(env({httpFetchCkAsync(...a){args=a;net.handleHttpDone(a[0],'200|ok');}}));
  assert.equal((await net.request(url,{cookieUrl:url,referer:url})).body,'ok');
  assert.deepEqual(args.slice(1),[url,'GET','','','',url,url]);
  assert.equal(net.handleHttpDone(args[0],'200|late'),false);
});
test('整轮超时取消 Java 丢弃晚到值',async()=>{
  let sent,cancelled;
  const net=createNet({bridge:env({httpFetchAsync(k){sent=k;},cancelHttp(k){cancelled=k;}}).bridge});
  const round=net.round(30);
  assert.equal((await round.request(url)).kind,ERR.TIMEOUT);
  assert.ok(sent);assert.equal(cancelled,sent);assert.equal(net.handleHttpDone(sent,'200|late'),false);
  assert.equal((await round.request(url)).kind,ERR.TIMEOUT);
});
test('GET 断线重试成功',async()=>{
  let calls=0;
  const net=createNet(env({httpFetchAsync(k){net.handleHttpDone(k,++calls===1?'ERR:network':'200|ok');}}));
  assert.equal((await net.request(url)).body,'ok');assert.equal(calls,2);
});
test('登录失效取消排队自动请求，手动仍可用',async()=>{
  let calls=0,auth;
  const net=createNet({...env({httpFetchAsync(k){net.handleHttpDone(k,++calls===1?'401|':'200|ok');}}),limiter:createLimiter({globalLimit:1}),onAuth:r=>auth=r});
  const results=await Promise.all([net.request(url),net.request(url,{auto:true}),net.request(url)]);
  assert.equal(auth.kind,ERR.AUTH);assert.equal(results[1].kind,ERR.CANCELLED);assert.equal(results[2].ok,true);assert.equal(calls,2);
});
test('限流按优先级插队并拒绝溢出',async()=>{
  const q=createLimiter({globalLimit:1,maxQueue:2}),order=[];
  const result=await Promise.all([1,2,3,100].map(priority=>q.run('a',()=>order.push(priority),{priority})));
  assert.deepEqual(order,[1,100,3]);assert.equal(result[1].kind,ERR.RATE_LIMIT);
});
test('全局与同域并发上限同时生效',async()=>{
  const q=createLimiter(),active=[0,0,0];let peak=0,host=0;
  await Promise.all(Array.from({length:18},(_,i)=>q.run(i%3,async()=>{
    host=Math.max(host,++active[i%3]);peak=Math.max(peak,active.reduce((a,b)=>a+b));
    await new Promise(setImmediate);active[i%3]--;
  })));
  assert.deepEqual([peak,host],[4,2]);
});

const good={ok:true,works:[{courseId:1,name:'甲'},{courseId:2,name:'乙'}],exams:[]};
function source(){
  const e=env(),state={user:'a',epoch:1,region:'北',result:good,calls:0};
  const hub=createSourceHub({...e,account:{get:()=>({...state})},net:{round:()=>({})},random:()=>.5});
  hub.define({id:'s',region:()=>state.region,fetch:()=>{state.calls++;return state.result;}});
  hub.bind('s');
  return {...e,hub,state,refresh:()=>hub.refresh('s')};
}
for(const kind of [ERR.AUTH,ERR.TIMEOUT,ERR.NETWORK,ERR.STRUCTURE,ERR.CHALLENGE]) test(kind+' 保留最后一次成功',async()=>{
  const {hub,state,refresh,clock}=source();await refresh();clock.at+=100;
  state.result=err(kind,'失败');await refresh();const r=hub.live();
  assert.equal(r.total,2);assert.equal(r.works[0].lastGoodAt,base);assert.equal(r.works[0].stale,true);assert.equal(r.works[0].lastErrorKind,kind);
});
for(const change of ['logout','region','epoch','user']) test(change+' 阻止在途写回',async()=>{
  const {hub,state,refresh}=source();const d=Promise.withResolvers();state.result=d.promise;
  const p=refresh();if(change==='logout') hub.logout('s');else state[change]='new';
  d.resolve(good);assert.equal((await p).kind,ERR.STALE);assert.equal(hub.live().total,0);
  if(change==='logout') assert.equal(hub.status()[0].loggedIn,false);
});
test('单飞跨全量、手动与自动',async()=>{
  const {hub,refresh,state}=source();const p=refresh();assert.equal(p,refresh());
  await Promise.all([p,hub.auto(),hub.refreshAll()]);assert.equal(state.calls,1);
});
test('部分覆盖确空只删成功分片',async()=>{
  const {hub,state,refresh}=source();await refresh();state.result={ok:true,partial:true,works:[],exams:[],courseResults:[{courseId:1,status:'empty'}]};
  await refresh();assert.deepEqual(hub.live().works.map(x=>x.name),['乙']);
});
test('空响应必须明确确空',async()=>{
  const {hub,state,refresh}=source();await refresh();state.result={ok:true,works:[],exams:[]};
  assert.equal((await refresh()).kind,ERR.STRUCTURE);assert.equal(hub.live().total,2);
  state.result.emptyConfirmed=true;await refresh();assert.equal(hub.live().total,0);
});
test('零导入时间按本地提交时间计算新鲜度',async()=>{
  const {hub,state,refresh}=source();state.result={...good,syncedAt:0};await refresh();assert.equal(hub.status()[0].synced_at,0);
  assert.equal((await hub.auto()).skipped[0].reason,'fresh');assert.equal(state.calls,1);
});
test('失败退避按分钟递增',async()=>{
  const {hub,state,clock}=source();state.result=err(ERR.NETWORK,'网络断开');
  for(const delay of [60000,300000,900000,900000]){
    await hub.auto();assert.equal(hub.status()[0].nextRetryAt,clock.at+delay);
    assert.equal((await hub.auto()).skipped[0].reason,'backoff');clock.at+=delay;
  }
});
test('时钟回拨不会永久跳过，日志毫秒',async()=>{
  const {hub,state,clock,refresh}=source();await refresh();await hub.auto();assert.equal(hub.autoDiag()[0].at,base);
  assert.equal(hub.autoDiag()[0].skipped[0].reason,'fresh');clock.at--;await hub.auto();assert.equal(state.calls,2);
});

const course={name:'基础课',weeks:[1,2,4],day:1,periods:[1,3]},input={courses:[course],startDate:'2026-09-07',times:['08:00~08:45','09:00~09:45','10:00~10:45'],nowMs:base};
test('离散周分段排序去重',()=>assert.deepEqual(runsOf([4,1,2,2,0]),[{from:1,to:2},{from:4,to:4}]));
test('同名课程 UID 唯一，重复导出稳定',()=>{
  const ids=nowMs=>buildIcs({...input,courses:[course,course],nowMs}).text.match(/^UID:.+/gm);
  assert.equal(new Set(ids(base)).size,8);assert.deepEqual(ids(base),ids(base+60000));
});
test('DTSTAMP UTC，开课时间本地浮动',()=>{
  const {text}=buildIcs({...input,nowMs:0});assert.match(text,/DTSTAMP:19700101T000000Z/);assert.match(text,/DTSTART:20260907T080000\r/);assert.doesNotMatch(text,/TZID/);
});
test('不连续节次不填空档，连续周循环',()=>{
  const {text,count}=buildIcs(input);assert.equal(count,4);assert.match(text,/DTEND:20260907T084500/);assert.match(text,/RRULE:FREQ=WEEKLY;COUNT=2;BYDAY=MO/);assert.doesNotMatch(text,/T090000/);
});
test('缺作息明确跳过',()=>{
  const r=buildIcs({...input,times:[]});assert.equal(r.skipped,2);assert.match(r.reasons[0],/作息/);assert.equal(r.count,0);
});
test('截止前一小时精确触发',()=>{
  const {text}=buildIcs({todosOrHomework:[{title:'作业',due:'2026-09-08 10:00'}]});assert.match(text,/DTSTART:20260908T100000/);assert.match(text,/TRIGGER;RELATED=START:-PT1H/);
});
test('待办按本地日历日提前跨年',()=>{
  const [r]=buildDesiredEvents({todos:[{id:1,due:'2027-01-01'}],nowMs:0,settings:{todoLeadDays:1}});
  assert.equal(r.atMs,+new Date(2026,11,31,8));assert.equal(r.dueMs,+new Date(2027,0,1,8));
});
test('文案变化 ID 不变，槽位改变 ID 改变',()=>{
  const id=(title,dueMs)=>buildDesiredEvents({items:[{id:4,title,dueMs}],nowMs:0})[0].id;
  assert.equal(id('甲',100),id('乙',100));assert.notEqual(id('甲',100),id('甲',200));
});
function plan(maxAlarms){
  const payloads=[],data={items:[{id:1,dueMs:base-60000}]};
  const e=env({applyReminderPlan(raw){const p=JSON.parse(raw);payloads.push(p);if(p.items.length>500)throw Error();return JSON.stringify({ok:true,scheduled:p.items.length,failed:0});}});
  return {...e,data,payloads,service:createReminderService({...e,maxAlarms,calendarAdapter:()=>data})};
}
test('补发重绘 20 秒不漂移，过点不补第二次',()=>{
  const {service,payloads,clock}=plan();service.apply();clock.at+=20000;service.apply();
  assert.equal(payloads[0].items[0].at,base+30000);assert.deepEqual(payloads[1].items,payloads[0].items);
  clock.at+=11000;assert.equal(service.apply().scheduled,0);
});
test('投递记录跨服务重建去重',()=>{
  const e=plan();e.service.apply();e.service.markDelivered(e.payloads[0].items[0].id);
  assert.equal(createReminderService(e).apply(e.data).scheduled,0);
});
test('超限披露并保留考试',()=>{
  const {service,payloads,data}=plan(1);data.items.push({id:2,kind:'exam',startMs:base+1});
  assert.equal(service.apply().capped,1);assert.equal(payloads[0].items[0].type,'exam');
});
for(const n of [200,201,260,400,401,500,501])test(`原生容量 ${n}`,()=>{
  const r=plan().service.apply({items:Array.from({length:n},(_,id)=>({id,dueMs:base+1}))});
  assert.equal(r.scheduled,Math.min(n,500));assert.equal(r.scheduledTarget,r.scheduled);assert.equal(r.capped,n-r.scheduled);
});
import {applyOps} from '../../web/src/domain/lesson-cmd.js';
test('非周一开学，真实改课实例和多周课程分段、跨午夜',()=>{
  const cal={startDate:'2026-09-09',totalWeeks:20,termId:'2026-2027-1'};
  const {instances}=applyOps([course],[],cal);
  for(const courses of [instances,[course]]){
    const data={...input,...cal,courses,nowMs:0,times:['08:00~08:45','','23:30~00:15']};
    assert.equal(buildDesiredEvents(data).length,6);
    const r=buildIcs(data);assert.match(r.text,/DTEND:20260915T001500/);assert.match(r.text,/DTSTART:20260914T080000/);
  }
});
test('转换全失败拒绝空计划，确认空表可以撤销',()=>{
  const {service,payloads}=plan();
  for(const data of [{courses:[course]},{items:[{name:'甲'}]}]){
    const r=service.apply(data);assert.equal(r.kind,'structure');assert.ok(r.skipped);assert.equal(buildIcs(data).kind,'structure');
  }
  assert.equal(payloads.length,0);service.apply({items:[],emptyConfirmed:true});assert.equal(payloads.length,1);
});
test('课程换序后教师对应 UID 不变，非零 UTC 时间',()=>{
  const courses=['甲','乙'].map(teacher=>({...course,teacher}));
  const ids=()=>buildIcs({...input,courses,nowMs:1799999999123}).text.split('BEGIN:VEVENT').filter(s=>s.includes('DESCRIPTION:甲')).map(s=>s.match(/UID:.+/)[0]);
  const a=ids();courses.reverse();assert.deepEqual(ids(),a);assert.match(buildIcs({...input,nowMs:1799999999123}).text,/DTSTAMP:20270115T075959Z/);
});
test('空外部编号、秒毫秒和原生字段',()=>{
  const {service,payloads}=plan(),due=base+600000;
  const items=[{title:'甲',dueAt:due},{title:'乙',dueAt:due/1000},{title:'考',type:'exam',startAt:due/1000}].map(x=>({...x,externalId:''}));
  const data={items,courses:[{startMs:due,endMs:due+60000,room:'一教'}],settings:{courseLeadMinutes:5}};
  assert.equal(buildIcs(data).count,4);assert.equal(service.apply(data).scheduled,4);
  const list=payloads[0].items;assert.ok(list.every(x=>x.due===due && x.tab===(x.type==='class'?'kb':'learn')));
  assert.equal(list[0].mins,5);assert.equal(list[0].room,'一教');assert.deepEqual(list.map(x=>x.type).sort(),['class','exam','hw','hw']);
});
test('同课无编号作业独立，兼容仅开始时间',()=>{
  const works=['甲','乙','丙'].map((title,i)=>({title,courseId:'1',externalId:'',...{0:{start_ts:base/1000},1:{end_ts:base/1000},2:{end:base}}[i]}));
  assert.equal(buildDesiredEvents({works,nowMs:0}).length,3);assert.equal(buildIcs({works}).count,3);
});
test('部分失败只记成功 ID，失败项可补发',()=>{
  const batches=[],e=env({applyReminderPlan(raw){const {items}=JSON.parse(raw);batches.push(items);return JSON.stringify({scheduled:1,failed:1,scheduledIds:[items[0]?.id]});}});
  const s=createReminderService(e),data={items:[1,2].map(id=>({id,dueMs:base-1}))};s.apply(data);e.clock.at+=31000;s.apply(data);
  assert.deepEqual(batches[1].map(x=>x.id),[batches[0][1].id]);
});
test('待办新增与勾选经总线防抖，空计划清理',async()=>{
  const {bus,data,payloads}=plan();data.items=[];data.todos=[{id:1,due:'2030-01-01'}];
  for(const done of [false,true]){
    data.todos[0].done=done;bus.emit(TOPICS.TODO_CHANGED);bus.emit(TOPICS.TODO_CHANGED);
    await new Promise(resolve=>setTimeout(resolve,350));
  }
  assert.deepEqual(payloads.map(p=>p.items.length),[1]);
  data.todos=[];data.emptyConfirmed=true;bus.emit(TOPICS.TODO_CHANGED);
  await new Promise(resolve=>setTimeout(resolve,350));
  assert.deepEqual(payloads.map(p=>p.items.length),[1,0]);
});
test('旧壳计划构造异常不先取消',()=>{
  let n=0;const e=env({cancelReminders(){n++;},scheduleReminders(){return 0;}});
  const s=createReminderService({...e,calendarAdapter(){throw Error();}});assert.equal(s.apply().ok,false);assert.equal(n,0);s.apply({});assert.equal(n,0);s.apply({emptyConfirmed:true});assert.equal(n,1);
});
import {createChaoxing} from '../../web/src/adapters/chaoxing.js';
test('同课两班按班级和类别保留未覆盖数据',async()=>{
  const e=env({hasCookieFor:()=>true});let round=0;
  const net={round:()=>({async request(url){
    if(url.includes('backclazzdata'))return {ok:true,body:JSON.stringify({result:1,channelList:[1,2].map(id=>({content:{id,course:{data:[{id:7,name:'甲'}]}}}))})};
    const id=new URL(url).searchParams.get('clazzid');
    if(round&&id==='2')return err(ERR.TIMEOUT,'超时');
    if(url.includes('middle'))return {ok:true,body:`<a href='/work/getAllWork?clazzid=${id}'>`+(round?'':`<a href='/exam-ans/exam/test?clazzid=${id}'>`)};
    return {ok:true,body:url.includes('exam')?'<li><a examid=1>考试</a></li>':round===2?'暂无作业':`<li><a workid=1>作业${round}</a></li>`};
  }})};
  const hub=createSourceHub({...e,account:{get:()=>({})},net});const s=hub.define(createChaoxing(e));
  await s.refresh();assert.equal(hub.live().total,4);round++;await s.refresh();
  assert.deepEqual(hub.live().works.map(x=>x.name),['作业1','作业0']);assert.ok(hub.live().works[1].stale);
  assert.equal(hub.live().exams.length,2);round++;await s.refresh();assert.equal(hub.live().total,3);
});
test('重新绑定与手刷解除所有主机封锁',async()=>{
  const e=env(),hosts=new Set(),net={round:()=>({}),resume:h=>hosts.delete(h)};
  const hub=createSourceHub({...e,account:{get:()=>({})},net});let result=good;
  const s=hub.define({...createChaoxing(e),loggedIn:()=>true,fetch:()=>result});
  for(const bind of [true,false]){
    hosts.add('mooc1-api.chaoxing.com');result=err(ERR.AUTH,'登录');await s.refresh();result=good;
    if(bind)hub.bind(s.id);else await s.refresh();assert.equal(hosts.size,0);assert.equal(hub.status()[0].nextRetryAt,0);
    e.clock.at+=2000000;assert.equal((await hub.auto()).results[0].ok,true);
  }
});
test('退出清域失败重启仍锁定，旧式回调与间隔兼容',async()=>{
  const e=env({clearCookieForDomain:()=>false});let calls=0,progress,logout=0;
  function open(){const hub=createSourceHub({...e,account:{get:()=>({})},net:{round:()=>({})}});
    hub.define({id:'s',host:'a.test',gapMs:600,loggedIn:()=>true,logout(){logout++;},fetch(step){calls++;step('读取');return good;}});return hub;}
  let h=open();assert.equal((await h.refresh('s',x=>progress=x)).ok,true);assert.equal(progress,'读取');e.clock.at+=1000;await h.auto();assert.equal(calls,1);
  assert.equal(h.logout('s').ok,false);assert.equal(logout,1);h=open();assert.ok(h.status()[0].loggedOutLocked);await h.auto();await h.refresh('s');assert.equal(calls,1);h.bind('s');await h.auto();assert.equal(calls,2);
});
test('退避落盘失败仍在内存生效',async()=>{
  const {hub,state,storage,clock}=source();storage.write=()=>false;state.result=err(ERR.NETWORK,'断网');await hub.auto();await hub.auto();assert.equal(state.calls,1);assert.equal(hub.status()[0].nextRetryAt,clock.at+60000);
});
test('拒绝非来源，旧缓存只迁入一次，手工提交可替换',async()=>{
  const {hub}=source();hub.define({});hub.define({id:'bad'});assert.equal(hub.list().length,1);
  const load=()=>hub.importLegacyCache('s',JSON.stringify({...good,synced_at:0,state:'ok'}),{owner:'a'});
  assert.ok(load().ok);assert.equal(hub.live().total,2);assert.equal((await hub.auto()).skipped[0].reason,'fresh');
  assert.ok(hub.commitManual('s',{works:[],exams:[{name:'期末'}]}).ok);load();assert.equal(hub.live().total,1);
});
test('诊断只投影安全字段',()=>assert.doesNotMatch(JSON.stringify(buildDiagnostics({sources:[{id:'a',error:'手机号',cookie:'私密'}],lastPlanResult:{errors:['私密']}})),/手机号|私密/));
for(const [cfg,expected] of [[{min:{code:2}},'soft'],[{min:{version:'1.10'},enforceVer:false},'soft'],[{latest:{version:'1.9.0'}},'none'],[{latest:{code:2}},'soft']]) test('版本决策 '+JSON.stringify(cfg),()=>assert.equal(needUpgrade(cfg,1,'1.9').level,expected));
