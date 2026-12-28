import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {launchBrowser,newAppPage} from './helpers/browser.mjs';

const entry=`
import * as views from './web/src/ui/campus/index.js';
import {createEventBus} from './web/src/core/bus.js';
import {createHostBridge} from './web/src/platform/host.js';
import {createStorage} from './web/src/platform/storage.js';
import {createSheetManager} from './web/src/ui/sheet-manager.js';
import {createPopManager} from './web/src/ui/pop-manager.js';
import {createAuthFlow} from './web/src/ui/auth-flow.js';
import {createKd} from './web/src/adapters/kd.js';
import {createWiki} from './web/src/adapters/wiki.js';
const bus=createEventBus(),doc=document,bridge=createHostBridge(Host),storage=createStorage({bridge});
const sheet=createSheetManager({bus,doc}),pop=createPopManager({bus,doc});
const state=window.fixture={bus,sheet,wipes:0,stops:0,downloads:0};
Host.wipeAllLocalData=()=>{state.wipes++;return JSON.stringify({pending:true,requestId:'wipe1'})};
Host.downloadAndInstall=()=>{state.downloads++};
Host.setPref('xxmu_todos','保留');storage.write('kd_cache',{tb:{code:'123456'}});
const authFlow=createAuthFlow({bus,bridge,storage,httpJson:async()=>({ok:false})});
authFlow.getState=()=>({status:'verified',id:'20990000001'});
const rows=Array.from({length:45},(_,i)=>({k:'k'+i,text:'留言'+(i+1)}));
const api=views.createCampusApi({baseUrls:['https://example.org'],fetchImpl:async(url,opts)=>{
  if(url.endsWith('/login'))return Response.json({ok:true,token:'test',exp:Date.now()+60000,scope:JSON.parse(opts.body).scope});
  if(url.includes('/admin/feedback')&&opts.headers.Authorization==='Bearer test'){
    const n=Number(new URL(url).searchParams.get('offset'));
    return Response.json({ok:true,rows:rows.slice(n,n+40),total:45,hasMore:n===0});
  }
  throw Error('未配置请求');
}});
api.getConfig=async()=>navigator.onLine?{ok:true,min:{version:'2.0',code:2},enforceVer:false,notice:'独立公告',latest:{version:'3.0',code:3,url:'https://example.org/app.apk',sha256:'a'.repeat(64),notes:'测试更新'}}:{ok:false,kind:'network'};
api.previewVersionCheck=async()=>({ok:true,checked:2,total:45,coverageComplete:false,message:'安全'});
const channel={list:async()=>({ok:true,rows:[]})};
const ctx={doc,bus,bridge,storage,api,sheet,pop,authFlow,clock:{nowMs:Date.now},appVersion:'1.0',versionCode:1,
  hub:{autoDiag:()=>[{at:1700000000,results:[{id:'jw',ok:true}]}]},todoStore:{list:()=>({todos:[{}]})},gradesStore:{load:()=>({list:[]})},
  wiki:createWiki({storage,bus,Photos:channel,Feedback:channel}),kd:createKd({storage,bridge}),
  water:{devices:()=>[],state:()=>({phase:'unconfirmed',status:2,startedAt:Date.now()}),stop:()=>{state.stops++}},
  elec:{cached:()=>null},calState:()=>({totalWeeks:20,startDate:'2026-09-01'}),scheduleStore:{getSchedule:()=>({})},
  free:{list:async()=>({ok:true,list:[{code:'1',name:'测试'}]}),load:async()=>({ok:true,rooms:[{room:'测试',seats:10,g:{}}]})}};
for(const [name,init] of Object.entries(views))if(name.startsWith('init')){const v=state[name]=init(ctx);v.mount();v.onTabEnter();}
state.back=()=>state.initUpdateView.handleBack()||sheet.handleBack();
`;

test('校园生活、管理与设置（无头 Chromium）',async t=>{
  const browser=await launchBrowser();t.after(()=>browser.close());
  const bundle=await build({stdin:{contents:entry,resolveDir:process.cwd()},bundle:true,format:'iife',write:false});
  const url=new URL('./fixtures/campus-shell.html',import.meta.url).href;
  async function run(name,fn){await t.test(name,async()=>{
    const {context,page}=await newAppPage(browser,{url});page.setDefaultTimeout(3500);
    try{
      await page.evaluate(bundle.outputFiles[0].text);
      await fn(page,text=>page.getByRole('button',{name:text,exact:true}).click());
      assert.deepEqual(page.__pageErrors||[],[]);
    }finally{await context.close();}
  });}
  await run('停水警示与电费返回',async(p,click)=>{
    const live=await p.innerText('#waterLive');assert.match(live,/停水尚未确认/);assert.doesNotMatch(live,/放水结束/);
    await click('停止出水');assert.equal(await p.evaluate(()=>fixture.stops),1);
    await p.click('#elecCard');await click('缴费说明');await click('返回');assert.match(await p.innerText('#sheet'),/去绑定房间/);
    assert.ok(await p.evaluate(()=>fixture.back()));assert.equal(await p.isVisible('#sheet'),false);
  });
  await run('快递文字码与短信预览',async(p,click)=>{
    assert.match(await p.innerText('#tab-kd'),/123456/);assert.equal(await p.locator('#tab-kd svg,#tab-kd canvas,#tab-kd img').count(),0);
    await p.fill('#tab-kd textarea','已到甲站，取件码：12-345');await click('识别并预览');await click('确认保存');
    await click('标记已取');await click('撤销已取');assert.match(await p.innerText('#tab-kd'),/待取 1 件/);
  });
  await run('空教室缺行与百科搜索',async p=>{
    await p.click('#rowFree');assert.match(await p.innerText('#sheet'),/部分数据缺失/);await p.evaluate(()=>fixture.back());
    await p.fill('#wikiSearch','金穗大道');assert.match(await p.innerText('#wikiBody'),/学校基本情况和地址/);
  });
  await run('临时会话、分页与降权',async(p,click)=>{
    assert.equal(await p.getAttribute('#admKey','type'),'password');assert.equal(await p.isVisible('#adminCard'),false);
    await p.selectOption('#admKeyCard select','release');await p.fill('#admKey','secret-test');await p.click('#admKeySave');
    assert.equal(await p.inputValue('#admKey'),'');assert.doesNotMatch(await p.evaluate(()=>JSON.stringify([__mockHostEnv.prefs,localStorage,sessionStorage])),/secret-test/);
    await p.waitForFunction(()=>document.querySelector('#admKeyMsg').textContent!=='正在验证…');
    assert.equal(await p.getByRole('button',{name:'留言与反馈',exact:true}).count(),0);
    assert.equal(await p.getByRole('button',{name:'全员重绑',exact:true}).count(),0);
    await click('版本与发布');await click('强更预演');const txt=await p.innerText('#admPanel');assert.match(txt,/仅检查了 2\/45/);assert.doesNotMatch(txt,/安全|没有人会被挡住/);
    await click('退出管理');
    await p.selectOption('#admKeyCard select','review');await p.fill('#admKey','secret-test');await p.click('#admKeySave');
    await p.waitForFunction(()=>document.querySelector('#admKeyMsg').textContent!=='正在验证…');
    assert.equal(await p.getByRole('button',{name:'版本与发布',exact:true}).count(),0);
    assert.ok(await p.isVisible('#adminCard'),await p.textContent('#admKeyMsg'));await click('留言与反馈');await click('加载更多');
    await p.getByText('留言45',{exact:true}).waitFor();
    assert.match(await p.innerText('#admPanel'),/留言45/);assert.equal(await p.locator('#admPanel details').count(),45);
    await p.evaluate(()=>fixture.bus.emit('auth:changed',{status:'anonymous'}));assert.equal(await p.isVisible('#adminCard'),false);assert.equal(await p.textContent('#admPanel'),'');
  });
  await run('软更新、安装器回调与断网',async p=>{
    await p.click('#rowUpd');assert.equal(await p.isVisible('#upd.force'),false);assert.equal(await p.innerText('#updNotes'),'测试更新');
    await p.click('#updGo');assert.equal(await p.evaluate(()=>fixture.downloads),1);
    await p.evaluate(()=>fixture.bus.emit('update:apk-result',{ok:true}));assert.match(await p.innerText('#updGroup'),/系统安装器/);
    await p.click('#updLater');await p.context().setOffline(true);await p.click('#rowUpd');await p.getByText(/检查失败，请检查网络/).waitFor();
  });
  await run('诊断脱敏、Escape、保留待办与异步清理',async(p,click)=>{
    await p.click('#btnCopyDiag');const text=await p.inputValue('#sheet textarea');assert.match(text,/20\*\*\*\*001/);assert.doesNotMatch(text,/20990000001/);
    await p.evaluate(()=>fixture.back());await p.click('#btnExit');assert.match(await p.innerText('.ui-pop-text'),/保留你的待办/);
    await p.keyboard.press('Escape');assert.equal(await p.isVisible('.ui-pop-confirm'),false);
    await p.click('#btnExit');await p.click('.ui-pop-ok');assert.equal(await p.evaluate(()=>Host.getPref('xxmu_todos')),'保留');
    await click('清空本机全部数据（交给别人/彻底重置）');await p.getByLabel('我已了解数据不可恢复').check();await click('继续清空');
    assert.equal(await p.evaluate(()=>fixture.wipes),0);await p.click('.ui-pop-ok');assert.equal(await p.evaluate(()=>fixture.wipes),1);
    assert.match(await p.innerText('#sheet'),/正在清理/);await p.evaluate(()=>fixture.bus.emit('native:wipe-result',{requestId:'wipe1',ok:true}));assert.match(await p.innerText('#tab-about'),/清理完成/);
  });
});
