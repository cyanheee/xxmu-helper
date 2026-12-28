import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { launchBrowser } from './helpers/browser.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const DIST = path.join(ROOT, 'build', 'web-dist');
const INDEX_URL = pathToFileURL(path.join(DIST, 'index.html')).href;
const MOCK = path.join(ROOT, 'tests', 'e2e', 'helpers', 'mock-host.js');
const MOCK_SOURCE = fs.readFileSync(MOCK, 'utf8');

test('总装 boot：file:// 真实打包 bundle 四场景全流程', { timeout: 180000 }, async (t) => {
  const built = spawnSync(process.execPath, ['tools/build_web.mjs'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(built.status, 0, built.stdout + built.stderr);
  const bundleSize = fs.statSync(path.join(DIST, 'bundle.js')).size;
  assert.ok(bundleSize > 200000, `bundle 应包含真实代码，实际 ${bundleSize}`);

  const browser = await launchBrowser();
  t.after(() => browser.close());

  async function newPage(seedFn) {
    const context = await browser.newContext({ viewport: { width: 412, height: 915 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e && e.stack || e)));
    page.on('console', m => {
      if (m.type() === 'error' && /\[boot\]|content security policy/i.test(m.text())) errors.push(m.text());
    });
    await page.addInitScript({ content: MOCK_SOURCE + '\n;' + (seedFn ? `(${seedFn.toString()})();` : '') });
    await page.goto(INDEX_URL, { waitUntil: 'load' });
    return { context, page, errors };
  }

  await t.test('场景 A：老用户预置课表与作业缓存 + 完成门控状态 -> 首屏迁移保留课表并切 5 个底栏', async () => {
    const { context, page, errors } = await newPage(() => {
      const now = Date.now();
      window.Host.setPref('xxmu_gate_flow_v3', JSON.stringify({
        policyAccepted: { policyVersion: '2026-12-v3', acceptedAt: now },
        tutorialDone: true, policyVersion: '2026-12-v3',
      }));
      window.Host.setPref('xxmu_user', '20990000001');
      window.Host.setPref('xxmu_auth_v3_state', JSON.stringify({ status: 'offline_local', id: '20990000001', exp: Date.now() + 86400000 }));
      const start = new Date(now);
      start.setDate(start.getDate() - (start.getDay() + 6) % 7);
      const startDate = [start.getFullYear(), start.getMonth()+1, start.getDate()].map(n => String(n).padStart(2, '0')).join('-');
      const term = `${start.getFullYear()}-${start.getFullYear()+1}-1`;
      window.Host.setPref('xxmu_start', startDate);
      window.Host.setPref('xxmu_term', term);
      window.Host.setPref('xxmu_weeks', '21');
      window.Host.saveCachedSchedule(JSON.stringify({
        user: '20990000001', synced_at: Math.floor(now / 1000), term,
        cells: [{ day: 1, period: 1, name: '高等数学A', weeks: [1,2,3,17,18], teacher: '张老师', room: '教一101' }],
        courses: [{ name: '高等数学A', teacher: '张老师', room: '教一101', day: 1, weeks: [1,2,3,17,18], periods: [1,2], periodStart: 1, periodEnd: 2, raw_weeks: '1-3周' }],
        times: ['08:00~08:45', '08:55~09:40'], count: 1, showable: 1,
      }));
      window.Host.setPref('xxmu_cx_homework', JSON.stringify({
        synced_at: Math.floor(now / 1000), state: 'ok', source: 'chaoxing',
        works: [{ id: 'w-legacy-1', name: '信号与系统第一章作业', course: '信号与系统', end: (now + 86400000 * 3) / 1000 }], exams: [],
      }));
    });
    await page.waitForFunction(() => window.__XXMU_BOOT_READY === true, null, { timeout: 15000 });
    await page.locator('#app:not(.locked)').waitFor({timeout: 6000});
    assert.match(await page.locator('#grid').innerText(), /高等数学A/);

    for (const tab of ['learn', 'wiki', 'campus', 'kd', 'kb']) {
      await page.click(`button[data-tab="${tab}"]`, { timeout: 6000 });
      await page.locator(`#tab-${tab}.active`).waitFor({ timeout: 6000 });
      assert.equal(await page.locator(`button[data-tab="${tab}"]`).getAttribute('aria-selected'), 'true');
      if (tab === 'learn') await page.locator('#tab-learn').getByText(/信号与系统第一章作业/).first().waitFor({timeout: 6000});
    }
    assert.deepEqual(errors, [], '不允许任何未捕获页面错误: ' + errors.join(' | '));
    await context.close();
  });

  await t.test('场景 B：全新首次启动依次通过声明/教程/学号门进入主界面，且不弹 READ_SMS 权限', async () => {
    const { context, page, errors } = await newPage();
    await page.waitForFunction(() => window.__XXMU_BOOT_READY === true, null, { timeout: 15000 });
    // 声明层可见，点「我已知晓」
    await page.click('#discOk', { timeout: 8000 });
    await page.waitForTimeout(300);
    // 教程层跳过
    await page.click('.tut-skip', { timeout: 8000 });
    await page.waitForTimeout(300);
    // 学号门填写合成学号并进入
    await page.fill('#gateId', '20990000001');
    await page.click('#gateBtn', { timeout: 8000 });
    await page.waitForTimeout(600);

    const state = await page.evaluate(() => {
      const app = document.getElementById('app');
      const tab = document.querySelector('button[data-tab="learn"]');
      const r = tab.getBoundingClientRect();
      return {
        appVisible: getComputedStyle(app).display !== 'none' && !app.classList.contains('locked'),
        gateHidden: getComputedStyle(document.getElementById('gate')).display === 'none',
        tabW: r.width, tabH: r.height,
        smsCalls: window.__mockHostEnv.readPickupSmsCount(),
      };
    });
    assert.equal(state.appVisible, true);
    assert.equal(state.gateHidden, true);
    assert.ok(state.tabW > 40 && state.tabH > 30, '底栏按钮真实可见可点');
    assert.equal(state.smsCalls, 0, '首次启动门控绝不能自动读取短信权限');
    assert.deepEqual(errors, [], errors.join(' | '));
    await context.close();
  });

  await t.test('场景 C：原生队列处理取件结果，新增待办实际下发提醒', async () => {
    const { context, page, errors } = await newPage(() => {
      const now = Date.now();
      window.Host.setPref('xxmu_gate_flow_v3', JSON.stringify({
        policyAccepted: { policyVersion: '2026-12-v3', acceptedAt: now }, tutorialDone: true, policyVersion: '2026-12-v3',
      }));
      window.Host.setPref('xxmu_auth_v3_state', JSON.stringify({ status: 'offline_local', id: '20990000001', exp: now + 86400000 }));
      window.Host.setPref('xxmu_remind_todo', '1');
    });
    await page.waitForFunction(() => window.__XXMU_BOOT_READY === true, null, { timeout: 15000 });
    await page.evaluate(() => {
      window.__mockPushNativeEvent('__onPickupSms', [{ ok: true, items: [{ code: '12-3', station: '东门驿站', platform: '菜鸟', timeMs: Date.now() }] }]);
    });
    await page.waitForFunction(() => JSON.parse(window.Host.getPref('xxmu_kd_sms') || '[]').some(x => x.code === '12-3'), null, {timeout: 6000});
    assert.equal(await page.evaluate(() => window.__mockHostEnv.pendingNativeEvents().length), 0);
    await page.click('button[data-tab="learn"]', {timeout: 6000});
    await page.click('#todoEntry', {timeout: 6000});
    await page.getByLabel('待办标题').fill('打包验收待办');
    const due = await page.evaluate(() => {
      const d = new Date(); d.setDate(d.getDate() + 3);
      return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
    });
    await page.getByLabel('到期日期（可选）').fill(due);
    await page.click('#myTodoAdd', {timeout: 6000});
    await page.waitForFunction(() => Object.values(window.__mockHostEnv.alarms).some(x => x.title === '打包验收待办' && x.type === 'todo'), null, {timeout: 6000});
    assert.deepEqual(errors, [], errors.join(' | '));
    await context.close();
  });

  await t.test('场景 D：NOVA 皮肤与经典来回切换与返回导航不炸、不残留锁死', async () => {
    const { context, page, errors } = await newPage(() => {
      const now = Date.now();
      window.Host.setPref('xxmu_gate_flow_v3', JSON.stringify({
        policyAccepted: { policyVersion: '2026-12-v3', acceptedAt: now }, tutorialDone: true, policyVersion: '2026-12-v3',
      }));
      window.Host.setPref('xxmu_auth_v3_state', JSON.stringify({ status: 'offline_local', id: '20990000001', exp: Date.now() + 86400000 }));
    });
    await page.waitForFunction(() => window.__XXMU_BOOT_READY === true, null, { timeout: 15000 });
    await page.click('#topSet', { timeout: 6000 });
    await page.click('[data-skin-mode="nova"]', { timeout: 6000 });
    assert.equal(await page.locator('html').getAttribute('data-skin'), 'nova');
    await page.click('[data-skin-mode="classic"]', { timeout: 6000 });
    assert.equal(await page.locator('html').getAttribute('data-skin'), 'classic');
    await page.click('button[data-tab="kb"]', { timeout: 6000 });
    await page.locator('#tab-kb.active').waitFor({ timeout: 6000 });
    assert.deepEqual(errors, [], errors.join(' | '));
    await context.close();
  });
});
