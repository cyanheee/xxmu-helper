import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { launchBrowser, newAppPage } from './helpers/browser.mjs';

const entry = `
import { initThemePage } from './ui/theme/index.js';
import { createEventBus, TOPICS } from './core/bus.js';
import { createHostBridge } from './platform/host.js';
import { createStorage } from './platform/storage.js';
const bridge = createHostBridge(window.Host), bus = createEventBus();
const log = { weeks: [], clicks: 0, reads: 0, next: 0 };
const ui = initThemePage({doc:document, win:window, bridge, storage:createStorage({bridge}), bus,
  setWeek: n => log.weeks.push(n),
  getSummary() { log.reads++; return { readError: navigator.onLine ? '' : '网络已断开，请联网后刷新。' }; }
});
Object.assign(window, {ui, log, bus, TOPICS});
document.querySelector('#app').classList.remove('locked');
document.querySelector('#kbCmdBtn').onclick = () => log.clicks++;
document.querySelector('#next').onclick = () => log.next++;
ui.mount(); ui.mount();`;

test('file:// 应用壳、主题、NOVA 交互与卸载', async t => {
  fs.mkdirSync('build', { recursive: true });
  const dir = fs.mkdtempSync(path.resolve('build/theme-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name);
  fs.copyFileSync('web/src/shell.html', file('index.html'));
  await build({stdin: {contents: entry, resolveDir: path.resolve('web/src')}, bundle:true, format:'iife', outfile:file('bundle.js')});
  await build({entryPoints:['web/src/styles/index.css'], bundle:true, outfile:file('bundle.css')});
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const errors = [];
  const {page, context} = await newAppPage(browser, {url:pathToFileURL(file('index.html')).href,
    beforeScripts: async p => p.on('console', m => { if (/content security policy/i.test(m.text())) errors.push(m.text()); })});
  page.setDefaultTimeout(3000);
  const clean = () => assert.deepEqual([...errors,...(page.__pageErrors || [])], []);
  clean();
  await page.locator('#gateId').fill('123456');
  assert.equal(await page.locator('#gateId').inputValue(),'123456');
  await page.locator('#gate').evaluate(el => el.style.display = 'none');
  assert.equal(await page.locator('#gate').evaluate(el => getComputedStyle(el).display), 'none');
  assert.equal(await page.locator('.th-opt').count(), 3);
  assert.deepEqual(await page.evaluate(async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>';
    const url = URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));
    try {
      return await Promise.all([url,'data:image/svg+xml,'+encodeURIComponent(svg)].map(async src => {
        const img = new Image(); img.src = src; await img.decode(); return img.naturalWidth;
      }));
    } finally { URL.revokeObjectURL(url); }
  }),[8,8]);
  await page.evaluate(() => ui.skin.setSkin('cyber'));
  clean();
  assert.equal(await page.locator('html').getAttribute('data-skin'), 'nova');
  assert.equal(await page.locator('html').getAttribute('data-variant'), 'cyber');
  await page.locator('.nv-wk[data-w="2"]').click();
  assert.deepEqual(await page.evaluate(() => [log.weeks,log.next]), [[2],0]);
  assert.equal(await page.evaluate(() => ui.skin.easter.running()), false);
  assert.equal(await page.locator('[aria-hidden="true"] :is(button,[tabindex="0"])').count(),0);
  assert.equal(await page.evaluate(async () => {
    const tick = () => new Promise(resolve => requestAnimationFrame(resolve));
    await tick(); log.reads = 0;
    for (let i=0;i<30;i++) bus.emit(TOPICS.HOMEWORK_CHANGED);
    await tick(); return log.reads;
  }),1);
  const sprite = page.locator('.eg-sprite').first();
  await sprite.dispatchEvent('pointerdown');
  await page.waitForTimeout(570);
  await sprite.dispatchEvent('pointerup');
  assert.equal(await page.evaluate(() => localStorage.xxmu_eg_mute),'1');
  await page.locator('.eg-sprite').first().press('Enter');
  clean();
  assert.equal(await page.evaluate(() => ui.skin.easter.running()), true);
  const frame = await page.evaluate(() => {
    Object.defineProperty(document,'hidden',{value:true,configurable:true});
    document.dispatchEvent(new Event('visibilitychange'));
    return ui.skin.easter.frames();
  });
  await page.waitForTimeout(1000);
  assert.deepEqual(await page.evaluate(() => [ui.skin.easter.running(),ui.skin.easter.frames()]), [false,frame]);
  await context.setOffline(true);
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
    document.querySelector('#top').dataset.page = 'learn';
    document.querySelector('#tab-kb').classList.remove('active');
    document.querySelector('#tab-learn').classList.add('active');
    bus.emit(TOPICS.PAGE_CHANGED);
  });
  await page.locator('.nv-tape-shell').click();
  clean();
  assert.match(await page.locator('.nv-tape-empty').innerText(), /网络已断开/);
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => ui.handleBack()), false);
  await page.locator('.nv-tape-shell').click();
  assert.equal(await page.evaluate(() => ui.handleBack()), true);
  const colors = await page.evaluate(() => {
    function lum(rgb) {
      return rgb.match(/\d+/g).slice(0,3).reduce((sum,n,i) => {
        const c = n/255;
        return sum + [0.2126,0.7152,0.0722][i]*(c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4);
      },0);
    }
    const result = [];
    for (const skin of ['classic','nova','cyber','ink','ghibli']) {
      ui.skin.setSkin(skin);
      for (const mode of ['light','dark']) {
        ui.theme.setMode(mode);
        const css = getComputedStyle(document.body);
        const bg = css.getPropertyValue(skin === 'classic' ? '--paper' : '--n-shell').trim();
        const fg = css.getPropertyValue(skin === 'classic' ? '--ink' : '--n-ink').trim();
        const el = document.createElement('span');
        el.style.cssText = `color:${fg};background:${bg}`;
        document.body.append(el);
        const a = lum(getComputedStyle(el).color), b = lum(getComputedStyle(el).backgroundColor);
        const check = (ink,paper) => {
          const x = lum(ink), y = lum(paper);
          if ((Math.max(x,y)+.05)/(Math.min(x,y)+.05)<4.5) throw Error([skin,mode,ink,paper].join(' '));
        };
        check(getComputedStyle(document.querySelector('#acctCard .card-title')).color,getComputedStyle(el).backgroundColor);
        if (skin==='classic' && mode==='light') {
          el.className='hwbadge'; el.style.color='#9aa0a6';
          check(getComputedStyle(el).color,'rgb(250,243,226)');
        } else if (skin!=='classic' && mode==='light') {
          for (const [selector,paper] of [['#grid','rgb(203,218,215)'],['.nv-ticket-shell','rgb(236,231,218)']]) {
            el.style.color=getComputedStyle(document.querySelector(selector)).getPropertyValue('--n-ink-3');
            check(getComputedStyle(el).color,paper);
          }
        }
        el.remove();
        result.push([bg.toUpperCase(),fg.toUpperCase(),(Math.max(a,b)+.05)/(Math.min(a,b)+.05),css.getPropertyValue('--n-accent')]);
      }
    }
    return result;
  });
  assert.deepEqual(colors.map(c => c.slice(0,2)), [['#EFE2C8','#3B3225'],['#241E1A','#F3E9D6'],
    ...Array(4).fill([['#E8EEF0','#1C2B30'],['#1A1430','#EFE9FF']]).flat()]);
  assert.ok(colors.every(c => c[2]>=4.5));
  assert.equal(new Set(colors.filter((_,i) => i>=2 && i%2===0).map(c => c[3])).size,4);
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await page.locator('.nv-tape-shell').evaluate(el => getComputedStyle(el).transitionDuration),'0s');
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(() => {
    ui.skin.setSkin('classic');
    document.querySelector('#tab-learn').classList.remove('active');
    document.querySelector('#tab-me').classList.add('active');
  });
  const data = page.locator('#syncAt').locator('xpath=ancestor::*[contains(@class,"card")][1]');
  const settings = open => page.evaluate(open => {
    document.querySelector('#tab-me').classList.toggle('active', !open);
    document.querySelector('#tab-settings').classList.toggle('active', open);
    document.querySelector('#top').dataset.page = open ? 'settings' : 'me';
    bus.emit(TOPICS.PAGE_CHANGED);
  }, open);
  for (let i=0;i<5;i++) {
    for (const id of ['cyber','ink','classic']) {
      await settings(true);
      await page.locator(`[data-skin-mode="${id}"]`).click();
      await settings(false);
      clean();
      assert.equal(await data.isVisible(),id === 'classic');
      assert.equal(await page.locator('.nv-dial').count(),id === 'classic' ? 0 : 1);
    }
    assert.equal(await page.locator('[data-organ], #eg-stage').count(),0);
    await page.evaluate(() => document.querySelector('#kbCmdBtn').click());
    assert.equal(await page.evaluate(() => log.clicks),i+1);
  }
  await page.evaluate(() => ui.dispose());
  assert.equal(await page.locator('.th-opt, .skin-opt').count(),0);
  clean();
});
