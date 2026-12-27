import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {launchBrowser,newAppPage} from './helpers/browser.mjs';

const contents=`
import * as academic from './web/src/ui/academic/index.js';
import {createEventBus} from './web/src/core/bus.js';
import {createStorage} from './web/src/platform/storage.js';
import {createHostBridge} from './web/src/platform/host.js';
import {createTodoStore} from './web/src/domain/todo.js';
import {createFocusController} from './web/src/domain/focus.js';
import {createGradesStore} from './web/src/domain/grades.js';
import {createBackupManager} from './web/src/backup/manager.js';
import {createReminderService} from './web/src/services/reminders.js';
import {createSheetManager} from './web/src/ui/sheet-manager.js';
const bridge=createHostBridge(window.Host),storage=createStorage({bridge}),bus=createEventBus();
const at=+new Date(2026,7,31,10),clock={nowMs:()=>at};
const ctx={bridge,storage,bus,clock,doc:document,pop:{toast:s=>document.querySelector('#notice').textContent=s},
  hub:{status:()=>[],live:()=>({works:[{name:'病例阅读',end:at+3600000,source:'cx',score:89}]}),
    refreshAll:async()=>[{ok:false,kind:navigator.onLine?'timeout':'network'}]},
  scheduleStore:{getSchedule:()=>({data:{courses:[null,{day:3,name:'坏周次',weeks:[99],periods:[1]},
    {name:'示例课程',day:1,weeks:[1,3],periods:[1,2]}],times:['无效']}})}};
storage.writeRaw('start','2026-08-31');storage.writeRaw('mytodo','{bad');
ctx.sheet=createSheetManager(ctx);ctx.todoStore=createTodoStore(ctx);ctx.focus=createFocusController(ctx);
ctx.backup=createBackupManager(ctx);ctx.gradesStore=createGradesStore(ctx);ctx.reminderSvc=createReminderService(ctx);
window.pref=k=>storage.readRaw(k);
window.sample=ctx.backup.buildExport({read:k=>k==='xxmu_remind_mins'?'35':null}).text;
window.back=()=>ctx.sheet.handleBack();document.addEventListener('keydown',e=>{if(e.key==='Escape') window.back()});
const pages=Object.values(academic).map(init=>init(ctx));pages.forEach(p=>p.mount());
window.disposePages=()=>{pages.forEach(p=>p.dispose());ctx.reminderSvc.dispose()};`;

test('学业与工具半框：真实输入、存储、返回与断网',async t=>{
  const bundle=await build({stdin:{contents,resolveDir:process.cwd()},bundle:true,format:'iife',write:false});
  const browser=await launchBrowser();t.after(()=>browser.close());
  const {page,context}=await newAppPage(browser,{url:new URL('fixtures/academic-pages.html',import.meta.url).href});
  page.setDefaultTimeout(3000);
  await page.evaluate(code=>(0,eval)(code),bundle.outputFiles[0].text);
  const click=s=>page.getByText(s,{exact:true}).click(),body=()=>page.textContent('#sh-body');
  const close=async()=>{await page.keyboard.press('Escape');assert.equal(await page.locator('[data-sheet-id]').count(),0);assert.equal(await page.locator('#sheet.on').count(),0);};
  const pref=k=>page.evaluate(k=>window.pref(k),k);
  assert.match(await page.textContent('#kbBarS'),/跳过 2 条/);
  assert.match(await page.textContent('#grid'),/示例课程/);
  await page.click('#grid button');assert.match(await body(),/第1–2节/);
  assert.ok(await page.evaluate(()=>window.back()));
  await click('学期设置');await page.fill('#sh-body input[type=date]','2026-09-01');
  await click('确认开学日并保存');assert.match(await body(),/2026-08-31.*星期二/);await close();
  await page.click('#focusEntry');await page.click('#focusSet');
  await page.getByLabel('专注分钟').fill('37');await click('保存');
  assert.equal(JSON.parse(await pref('focus')).settings.focusMin,37);await close();
  await page.click('#todoEntry');const input=page.locator('#myTodoCard input[type=text]');
  await input.fill('保留文字');await page.click('#myTodoAdd');assert.equal(await input.inputValue(),'保留文字');
  assert.equal(await pref('mytodo'),'{bad');assert.match(await body(),/损坏/);await close();
  await click('导出日历');assert.match(await body(),/读不到作息时间/);assert.match(await body(),/确认开学日/);await close();
  await page.click('#rowExport');await page.getByLabel('粘贴备份文本').fill(await page.evaluate(()=>window.sample));
  await click('预览恢复');assert.match(await body(),/新增 1/);assert.equal(await pref('remind_mins'),null);
  await click('确认恢复');assert.equal(await pref('remind_mins'),'35');assert.match(await body(),/已恢复 1 项/);
  await click('撤销这次恢复');assert.match(await body(),/已撤销恢复/);assert.equal(await pref('remind_mins'),null);await close();
  await page.click('#remindSet');await page.getByLabel('待办到期提醒').check();assert.equal(await pref('remind_todo'),'1');await close();
  await page.click('#gradeEntry');await page.fill('#sh-body textarea',JSON.stringify([{name:'示例',term:'2026-2027-1',credit:2,score:90}]));
  await click('预览成绩');assert.match(await body(),/新增 1/);await click('确认写入成绩');assert.match(await body(),/示例/);await close();
  await click('今日');assert.match(await page.textContent('[data-role=hw-countdown]'),/剩余/);
  assert.match(await page.textContent('#hwlist'),/成绩：89/);
  await context.setOffline(true);await page.click('#refresh');assert.match(await page.textContent('#notice'),/网络不可用/);
  await page.evaluate(()=>window.disposePages());assert.deepEqual(page.__pageErrors||[],[]);
});
