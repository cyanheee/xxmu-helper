import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    '/root/workspace/xxmu-audit/arm64/chrome-headless-shell-linux-arm64/chrome-headless-shell',
    'C:\\Users\\Administrator\\AppData\\Local\\ms-playwright\\chromium-1234\\chrome-win64\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error('No Chromium executable found; set CHROME_PATH');
}

export async function launchBrowser(opts = {}) {
  return chromium.launch({
    executablePath: findChromeExecutable(),
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', ...(opts.extraArgs || [])],
  });
}

export async function newAppPage(browser, { url, hostScript = true, beforeScripts } = {}) {
  const context = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.on('pageerror', err => {
    (page.__pageErrors = page.__pageErrors || []).push(String(err && err.stack || err));
  });
  if (hostScript) {
    await page.addInitScript({ path: path.join(ROOT, 'tests', 'e2e', 'helpers', 'mock-host.js') });
  }
  if (typeof beforeScripts === 'function') await beforeScripts(page);
  if (url) await page.goto(url, { waitUntil: 'load' });
  return { context, page };
}
