/**
 * UI 壳核心真实浏览器 E2E（Chromium / chrome-headless-shell）
 *
 * 运行方式（两种均可，退出码 0 为全绿）：
 *   node --test tests/e2e/ui-shell.e2e.test.mjs
 *   node tests/e2e/ui-shell.e2e.test.mjs
 *
 * 不依赖本地 npm install / esbuild：测试内起一个临时 127.0.0.1 静态服务器，
 * 直接在 Chromium 中用 <script type="module"> / 动态 import() 加载工作区源码。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

// helpers/browser.mjs 内部用 createRequire 解析 playwright-core：
// 若当前 worktree 未 npm install，则从相邻 worktree 的已装依赖补齐 NODE_PATH（只读引用，不创建文件）。
const nmCandidates = [
  path.join(ROOT, 'node_modules'),
  '/root/workspace/node_modules',
  '/root/workspace/xxmu-refactor/node_modules',
].filter((p) => fs.existsSync(path.join(p, 'playwright-core')));
const oldNodePath = process.env.NODE_PATH ? process.env.NODE_PATH.split(path.delimiter) : [];
process.env.NODE_PATH = [...new Set([...nmCandidates, ...oldNodePath])].join(path.delimiter);
Module._initPaths();

const { launchBrowser } = await import('./helpers/browser.mjs');

const PAGE_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>ui-shell e2e</title>
<style>
  body { font-family: sans-serif; margin: 0; }
  .tab { display: none; padding: 20px; }
  .tab.active { display: block; }
  #sheet { display: none; position: fixed; inset: 0; background: rgba(0,0,0,.35); }
  #sheet.on { display: flex; align-items: flex-end; }
  .sh-box { width: 100%; background: #fff; padding: 12px; }
  .ui-pop-layer { position: fixed; inset: 0; z-index: 100; display: flex; align-items: center; justify-content: center; }
  .ui-pop-card { background: #fff; padding: 16px; }
  .ui-pop-toast { position: relative; z-index: 50; }
</style></head>
<body>
<div id="app">
  <header id="top"><b id="hdTitle"></b><span id="hdSub"></span><span id="crumbName"></span><button id="hdBack">返回</button></header>
  <main>
    <section id="tab-kb" class="tab active">课表</section>
    <section id="tab-learn" class="tab">学习</section>
    <section id="tab-wiki" class="tab">百科</section>
    <section id="tab-campus" class="tab">校园</section>
    <section id="tab-kd" class="tab">快递</section>
    <section id="tab-settings" class="tab">设置</section>
  </main>
  <div id="toolPark">
    <div id="cardA"><button id="cardABtn">A按钮</button></div>
    <div id="cardB">B卡</div>
  </div>
</div>
<div id="sheet">
  <div class="sh-box">
    <div class="sh-head"><b id="sh-name"></b><button id="sh-close" class="pill">关闭</button></div>
    <div id="sh-body"></div>
  </div>
</div>
<nav id="tabs">
  <button data-tab="kb" class="active">课表</button>
  <button data-tab="learn">学习</button>
  <button data-tab="wiki">WIKI</button>
  <button data-tab="campus">校园事务</button>
  <button data-tab="kd">快递</button>
</nav>
</body></html>`;

function startServer() {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    if (urlPath === '/test-page') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(PAGE_HTML);
      return;
    }
    const abs = path.resolve(ROOT, '.' + urlPath);
    if (!abs.startsWith(ROOT + path.sep) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    const ext = path.extname(abs);
    const type = ext === '.js' || ext === '.mjs' ? 'text/javascript; charset=utf-8' : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    fs.createReadStream(abs).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` }));
  });
}

test('UI 壳模块真实 Chromium DOM E2E', async (t) => {
  const { server, baseUrl } = await startServer();
  const browser = await launchBrowser();
  const context = await browser.newContext({ viewport: { width: 412, height: 915 } });
  t.after(async () => {
    await context.close();
    await browser.close();
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  async function openCleanPage() {
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(String((err && err.stack) || err)));
    await page.goto(baseUrl + '/test-page', { waitUntil: 'load' });
    return { page, pageErrors };
  }

  await t.test('弹窗：连续 open 挤出只回调一次、确定后 TTL 不二次触发、真实 Escape 键关闭并解绑监听', async () => {
    const { page, pageErrors } = await openCleanPage();
    try {
      // 1) A 被 B 挤出：onClose('evicted') 恰好 1 次，A Promise=false；B 真实点击确定 resolve true
      const r1 = await page.evaluate(async () => {
        const { createEventBus } = await import('/web/src/core/bus.js');
        const { createPopManager } = await import('/web/src/ui/pop-manager.js');
        window.__pm = createPopManager({ doc: document, bus: createEventBus() });
        window.__aClose = [];
        window.__bClose = [];
        window.__pa = window.__pm.alert({ id: 'A', title: '甲', text: 'A内容', onClose: (r) => window.__aClose.push(r) });
        window.__pb = window.__pm.confirm({ id: 'B', title: '乙', text: 'B内容', danger: true, onClose: (r) => window.__bClose.push(r) });
        const aVal = await window.__pa;
        return { aVal, aClose: window.__aClose.slice(), active: window.__pm.activeCount() };
      });
      assert.deepEqual(r1, { aVal: false, aClose: ['evicted'], active: 1 });

      await page.click('.ui-pop-ok');
      const r1b = await page.evaluate(async () => ({
        bVal: await window.__pb,
        bClose: window.__bClose.slice(),
        active: window.__pm.activeCount(),
        layers: document.querySelectorAll('.ui-pop-layer').length,
      }));
      assert.deepEqual(r1b, { bVal: true, bClose: ['ok'], active: 0, layers: 0 });

      // 2) 点确定后 TTL 到期不再二次触发；Escape 监听随最后一个弹窗关闭解绑
      const r2 = await page.evaluate(async () => {
        let added = 0, removed = 0;
        const oa = document.addEventListener.bind(document);
        const or = document.removeEventListener.bind(document);
        document.addEventListener = function (type, fn, opts) { if (type === 'keydown') added++; return oa(type, fn, opts); };
        document.removeEventListener = function (type, fn, opts) { if (type === 'keydown') removed++; return or(type, fn, opts); };

        const reasons = [];
        const p = window.__pm.alert({ title: '短TTL', text: '马上手动关', ttl: 50, onClose: (r) => reasons.push(r) });
        document.querySelector('.ui-pop-ok').click();
        const v = await p;
        await new Promise((res) => setTimeout(res, 130));
        const afterTtl = reasons.slice();
        document.addEventListener = oa;
        document.removeEventListener = or;
        return { v, afterTtl, added, removed };
      });
      assert.equal(r2.v, true);
      assert.deepEqual(r2.afterTtl, ['ok']);
      assert.ok(r2.added >= 1 && r2.added === r2.removed, `Escape 监听 add=${r2.added} remove=${r2.removed} 已平衡解绑`);

      // 3) 真实键盘 Escape：第一次关掉确认框并解绑，第二次按不报错也不触发回调
      await page.evaluate(() => {
        window.__escReasons = [];
        window.__escP = window.__pm.confirm({ title: '退出？', text: '确认退出吗', onClose: (r) => window.__escReasons.push(r) });
      });
      assert.equal(await page.evaluate(() => window.__pm.isEscapeBound()), true);
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(() => window.__escP), false);
      assert.deepEqual(await page.evaluate(() => window.__escReasons), ['escape']);
      assert.equal(await page.evaluate(() => window.__pm.isEscapeBound()), false);
      await page.keyboard.press('Escape');
      await page.evaluate(() => { window.__maskP = window.__pm.alert({ title: '遮罩测试', text: '点遮罩关' }); });
      await page.mouse.click(5, 5);
      assert.equal(await page.evaluate(() => window.__maskP), false);
      assert.equal(await page.evaluate(() => window.__pm.activeCount()), 0);
      assert.deepEqual(pageErrors, [], '浏览器无未捕获异常');
    } finally {
      await page.close();
    }
  });

  await t.test('半框：迟到异步不污染新半框，关闭后 isCurrent=false + onInvalidate，输入焦点保留', async () => {
    const { page, pageErrors } = await openCleanPage();
    try {
      const out = await page.evaluate(async () => {
        const { createEventBus, TOPICS } = await import('/web/src/core/bus.js');
        const { createSheetManager } = await import('/web/src/ui/sheet-manager.js');
        const bus = createEventBus();
        const changes = [];
        bus.on(TOPICS.SHEET_CHANGED, (p) => changes.push({ open: p.open, id: p.id, reason: p.reason }));
        const sm = createSheetManager({ doc: document, bus });

        const trigger = document.createElement('button');
        trigger.id = 'openTrigger';
        trigger.textContent = '打开详情';
        document.getElementById('tab-kb').appendChild(trigger);
        trigger.focus();

        let releaseA;
        const slowA = new Promise((r) => { releaseA = r; });
        let aLateApplied = 0;
        const hA = sm.open({
          title: '课程A',
          render(bodyEl, api) {
            bodyEl.textContent = 'A加载中';
            api.guard(slowA, (val, el) => { aLateApplied++; el.textContent = 'A结果:' + val; });
          },
        });

        // 模拟 A 还在等网络请求时，用户又点了 B
        await new Promise((r) => setTimeout(r, 20));
        const hB = sm.open({ title: '课程B', text: 'B的正文内容' });
        const aCurrentWhileB = hA.isCurrent();
        await new Promise((r) => setTimeout(r, 10));
        releaseA('A迟到数据');
        await new Promise((r) => setTimeout(r, 40));
        const bodyTextWhileB = document.getElementById('sh-body').innerText || document.getElementById('sh-body').textContent;

        // 物理返回先回退 B，A 还在栈里恢复显示
        const back1 = sm.handleBack();
        const afterBack1 = {
          aOpen: hA.isOpen(), aCurrent: hA.isCurrent(),
          bOpen: hB.isOpen(), bCurrent: hB.isCurrent(),
          title: document.getElementById('sh-name').textContent,
        };

        // 输入框焦点不被 setTitle / 异步刷新打断
        let inputEl = null;
        const hForm = sm.open({
          title: '表单',
          render(bodyEl) {
            inputEl = document.createElement('input');
            inputEl.id = 'sheetInput';
            inputEl.value = '用户输入一半';
            bodyEl.appendChild(inputEl);
            inputEl.focus();
          },
        });
        const focusBefore = document.activeElement === inputEl;
        hForm.setTitle('新表单标题');
        const focusAfterTitle = document.activeElement === inputEl && inputEl.value === '用户输入一半';
        const titleText = document.getElementById('sh-name').textContent;

        // 关闭中的会话迟到的异步不执行，onInvalidate 只调一次
        let invalidated = 0, closedCalls = 0, lateRan = 0, resolveC;
        const cP = new Promise((r) => { resolveC = r; });
        const hC = sm.open({
          title: 'C',
          onClose: () => { closedCalls++; },
          render(bodyEl, api) { api.guard(cP, () => { lateRan++; }); },
        });
        hC.onInvalidate(() => { invalidated++; });
        hC.close('manual');
        hC.close('manual');
        const cCurrentAfterClose = hC.isCurrent();
        resolveC(1);
        await new Promise((r) => setTimeout(r, 30));

        // 清空剩余栈，验证焦点恢复到 trigger
        sm.handleBack(); // 关 hForm
        sm.handleBack(); // 关 hA
        const focusRestoredToTrigger = document.activeElement === trigger;
        const sheetStillOnClass = document.getElementById('sheet').classList.contains('on');

        return {
          aCurrentWhileB,
          bodyTextWhileB,
          aLateApplied,
          back1,
          afterBack1,
          focusBefore, focusAfterTitle, titleText,
          invalidated, closedCalls, lateRan, cCurrentAfterClose,
          focusRestoredToTrigger,
          sheetStillOnClass,
          sheetChangedCount: changes.length,
          lastSheetEventOpen: changes[changes.length - 1].open,
        };
      });

      assert.equal(out.aCurrentWhileB, false);
      assert.ok(out.bodyTextWhileB.includes('B的正文内容') && !out.bodyTextWhileB.includes('A迟到数据'), 'B 的 DOM 没被 A 迟到响应污染');
      assert.equal(out.aLateApplied, 0, 'A 非当前会话时 guard 丢弃迟到结果');
      assert.equal(out.back1, true);
      assert.deepEqual(out.afterBack1, { aOpen: true, aCurrent: true, bOpen: false, bCurrent: false, title: '课程A' });
      assert.equal(out.focusBefore, true);
      assert.equal(out.focusAfterTitle, true);
      assert.equal(out.titleText, '新表单标题');
      assert.equal(out.invalidated, 1);
      assert.equal(out.closedCalls, 1);
      assert.equal(out.lateRan, 0);
      assert.equal(out.cCurrentAfterClose, false);
      assert.equal(out.focusRestoredToTrigger, true);
      assert.equal(out.sheetStillOnClass, false);
      assert.ok(out.sheetChangedCount > 0 && out.lastSheetEventOpen === false);
      assert.deepEqual(pageErrors, []);
    } finally {
      await page.close();
    }
  });

  await t.test('路由 alias/回退、工具卡借用归还保留事件、全局 __onBack/__onResume 不被覆盖、返回优先级', async () => {
    const { page, pageErrors } = await openCleanPage();
    try {
      // 先放入哨兵，验证我们的模块绝不覆盖 window.__onBack / __onResume
      await page.evaluate(() => {
        window.__onBack = function sentinelBack() { return 'native-slot'; };
        window.__onResume = function sentinelResume() { return 'resume-slot'; };
        window.__onBack.handleBack = window.__onBack;
      });

      const rAlias = await page.evaluate(async () => {
        const { createEventBus, TOPICS } = await import('/web/src/core/bus.js');
        const { createRouter } = await import('/web/src/ui/router.js');
        const bus = createEventBus();
        const pageChanges = [];
        bus.on(TOPICS.PAGE_CHANGED, (p) => pageChanges.push({ from: p.from, to: p.to, reason: p.reason }));
        window.__bus = bus;
        window.__router = createRouter({
          doc: document, bus, defaultTab: 'kb', silentWarnings: true,
          parentMap: { settings: 'me' },
          tabs: [
            { id: 'kb', label: '课表' },
            { id: 'learn', label: '学习' },
            { id: 'kd', label: '快递', aliases: ['me'] },
            { id: 'settings', label: '设置' },
          ],
        });
        window.__router.go('me');
        const afterMe = { tab: window.__router.current().tabId, kdActive: document.getElementById('tab-kd').classList.contains('active'), navKdActive: document.querySelectorAll('#tabs button')[4].classList.contains('active') };
        window.__router.go('settings');
        const settingsParentHighlight = document.querySelectorAll('#tabs button')[4].classList.contains('active');
        const noThrowFallback = window.__router.go('me-does-not-exist');
        const afterFallback = { tab: window.__router.current().tabId, warnings: window.__router.warnings.length };
        return { afterMe, settingsParentHighlight, noThrowFallback, afterFallback, pageChanges };
      });

      assert.deepEqual(rAlias.afterMe, { tab: 'kd', kdActive: true, navKdActive: true });
      assert.equal(rAlias.settingsParentHighlight, true, 'settings 的父页 me 通过 alias 落到 kd 底栏高亮');
      assert.equal(rAlias.noThrowFallback, true);
      assert.deepEqual(rAlias.afterFallback, { tab: 'kb', warnings: 1 });
      assert.ok(rAlias.pageChanges.some((p) => p.from === 'learn' || p.from === 'settings' || p.from === 'kd'));

      // 工具卡：真实鼠标点击借入半框中的卡片 -> 归还 -> 再点，事件监听不丢不重复
      await page.evaluate(async () => {
        const { createToolCardHost } = await import('/web/src/ui/tool-card-host.js');
        window.__cardClicks = 0;
        window.__cardAClickFn = () => { window.__cardClicks++; };
        document.getElementById('cardA').addEventListener('click', window.__cardAClickFn);
        const tch = createToolCardHost({ doc: document });
        window.__tch = tch;
        const sm = window.__smForCard || null;
        tch.borrow('cardA', document.querySelector('.sh-box'));
        document.getElementById('sheet').classList.add('on');
      });
      await page.click('#cardABtn');
      await page.click('#cardABtn');
      const borrowState = await page.evaluate(() => ({
        clicks: window.__cardClicks,
        parentClass: document.getElementById('cardA').parentNode.className,
        borrowedCount: window.__tch.borrowedCount(),
      }));
      assert.equal(borrowState.clicks, 2);
      assert.equal(borrowState.borrowedCount, 1);

      const returnState = await page.evaluate(() => {
        window.__tch.returnAll();
        const park = document.getElementById('toolPark');
        document.getElementById('sheet').classList.remove('on');
        return {
          ids: Array.from(park.children).map((n) => n.id),
          leftoverMarkers: Array.from(park.childNodes).filter((n) => n.nodeType === 8).length,
        };
      });
      assert.deepEqual(returnState, { ids: ['cardA', 'cardB'], leftoverMarkers: 0 });
      await page.click('#cardABtn');
      assert.equal(await page.evaluate(() => window.__cardClicks), 3, '归还后真实点击仍然只触发一次监听');

      // 返回优先级全链路：弹窗 > 半框 > 二级页 > 主 tab > false
      const backSeq = await page.evaluate(async () => {
        const { createRouter } = await import('/web/src/ui/router.js');
        const { createPopManager } = await import('/web/src/ui/pop-manager.js');
        const { createSheetManager } = await import('/web/src/ui/sheet-manager.js');
        const pm = createPopManager({ doc: document, bus: window.__bus });
        const sm = createSheetManager({ doc: document, bus: window.__bus });
        const r = createRouter({
          doc: document, bus: window.__bus, defaultTab: 'kb', silentWarnings: true,
          tabs: [{ id: 'kb', label: '课表' }, { id: 'learn', label: '学习' }, { id: 'kd', label: '快递' }],
          popManager: pm, sheetManager: sm,
        });
        r.go('learn');
        r.pushSub('detail');
        sm.open({ title: '层', text: '半框内容' });
        pm.alert({ title: '弹窗', text: '最上层' });

        const snap = () => ({ tab: r.current().tabId, sub: r.current().subView, pop: pm.activeCount(), sheet: sm.isOpen() });
        const steps = [];
        steps.push({ back: r.back(), ...snap() }); // 关弹窗
        steps.push({ back: r.back(), ...snap() }); // 关半框
        steps.push({ back: r.back(), ...snap() }); // 弹二级 subView
        steps.push({ back: r.back(), ...snap() }); // learn 回默认 kb
        steps.push({ back: r.back(), ...snap() }); // 已默认 -> false

        // 全局返回槽未被模块覆盖
        const globalsIntact = window.__onBack() === 'native-slot' && window.__onResume() === 'resume-slot';
        return { steps, globalsIntact };
      });
      assert.deepEqual(backSeq.steps, [
        { back: true, tab: 'learn', sub: 'detail', pop: 0, sheet: true },
        { back: true, tab: 'learn', sub: 'detail', pop: 0, sheet: false },
        { back: true, tab: 'learn', sub: null, pop: 0, sheet: false },
        { back: true, tab: 'kb', sub: null, pop: 0, sheet: false },
        { back: false, tab: 'kb', sub: null, pop: 0, sheet: false },
      ]);
      assert.equal(backSeq.globalsIntact, true, '模块不覆盖 window.__onBack / __onResume');
      assert.deepEqual(pageErrors, []);
    } finally {
      await page.close();
    }
  });
});
