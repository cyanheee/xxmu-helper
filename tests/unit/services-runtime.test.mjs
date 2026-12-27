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
test('零导入时间触发自动补刷',async()=>{
  const {hub,state,refresh}=source();state.result={...good,syncedAt:0};await refresh();assert.equal(hub.status()[0].synced_at,0);
  await hub.auto();assert.equal(state.calls,2);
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
  const e=env({applyReminderPlan(raw){const p=JSON.parse(raw);payloads.push(p);return JSON.stringify({ok:true,scheduled:p.items.length,failed:0});}});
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
test('超过 200 条完整下发',()=>assert.equal(plan().service.apply({items:Array.from({length:260},(_,id)=>({id,dueMs:base+1}))}).scheduled,260));
test('待办新增与勾选经总线防抖，空计划清理',async()=>{
  const {bus,data,payloads}=plan();data.items=[];data.todos=[{id:1,due:'2030-01-01'}];
  for(const done of [false,true]){
    data.todos[0].done=done;bus.emit(TOPICS.TODO_CHANGED);bus.emit(TOPICS.TODO_CHANGED);
    await new Promise(resolve=>setTimeout(resolve,350));
  }
  assert.deepEqual(payloads.map(p=>p.items.length),[1,0]);
});
test('旧壳计划构造异常不先取消',()=>{
  let n=0;const e=env({cancelReminders(){n++;},scheduleReminders(){return 0;}});
  const s=createReminderService({...e,calendarAdapter(){throw Error();}});assert.equal(s.apply().ok,false);assert.equal(n,0);s.apply({});assert.equal(n,1);
});
test('诊断只投影安全字段',()=>assert.doesNotMatch(JSON.stringify(buildDiagnostics({sources:[{id:'a',error:'手机号',cookie:'私密'}],lastPlanResult:{errors:['私密']}})),/手机号|私密/));
for(const [cfg,expected] of [[{min:{code:2}},'force'],[{min:{version:'1.10'},enforceVer:false},'soft'],[{latest:{version:'1.9.0'}},'ok'],[{latest:{code:2}},'soft']]) test('版本决策 '+JSON.stringify(cfg),()=>assert.equal(needUpgrade(cfg,1,'1.9'),expected));
