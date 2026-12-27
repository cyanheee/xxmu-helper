#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const args = new Set(process.argv.slice(2));
const node = process.execPath;
const python = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');
const results = [];
const env = { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' };
const options = { cwd: root, windowsHide: true, env };

function run(label, bin, params) {
  console.log(`\n[RUN] ${label}`);
  const result = spawnSync(bin, params, { ...options, stdio: 'inherit' });
  results.push({ label, code: result.status, reason: result.error?.message || result.signal });
  return result.status === 0;
}
function skip(label, reason) {
  results.push({ label, skipped: true, reason });
}
function files(folder, pattern) {
  const dir = path.join(root, folder);
  return fs.readdirSync(dir, { recursive: true }).filter(n => pattern.test(n)).sort().map(n => path.join(dir, n));
}
function tests(folder, pattern) {
  const list = files(folder, pattern);
  if (!list.length) results.push({ label: folder, code: null, reason: '未找到测试文件' });
  else run(folder, node, ['--test', ...list]);
}
function scan() {
  const params = ['tools/scan_secrets.py'];
  if (!args.has('--changed') && env.XXMU_SCAN_CHANGED_ONLY !== '1') return run('全仓扫描', python, params);
  // HEAD 对比包含暂存及未暂存变更，另加未跟踪且未忽略文件。
  const git = (...argv) => execFileSync('git', argv, { ...options, encoding: 'utf8' }).split('\0').filter(Boolean);
  const paths = new Set([...git('diff', '--name-only', '-z', '--diff-filter=d', 'HEAD'),
    ...git('ls-files', '-z', '--others', '--exclude-standard')]);
  if (!paths.size) return skip('增量扫描', '相对 HEAD 无变更');
  for (const file of paths) params.push('--path', path.resolve(root, file));
  run(`增量扫描 (${paths.size})`, python, params);
}

run('Worker 同步', node, ['tools/build_worker.mjs', '--check']);
run('Web 源码', node, ['tools/check_web.js']);
run('Web bundle', node, ['tools/build_web.mjs']);
tests('tests/unit', /\.test\.mjs$/);
run('Host 契约', node, ['tests/contract/verify_host_contract.mjs', 'web']);
try { scan(); }
catch (error) { results.push({ label: '获取变更文件', code: error.status ?? null, reason: error.message }); }
if (args.has('--skip-java')) skip('Java', '--skip-java（无 SDK 环境）');
else run('Java', node, ['tools/test_java_native.mjs']);
for (const file of ['tools/test_pipeline_safety.py', 'tools/test_build_gate.py',
  ...files('tests/unit', /(?:test.*pipeline|pipeline.*test).*\.py$/i)]) run(file, python, [file]);

if (args.has('--skip-e2e') || args.has('--fast')) skip('E2E', '显式跳过浏览器测试');
else {
  env.NODE_PATH = [path.join(root, 'node_modules'), env.NODE_PATH].filter(Boolean).join(path.delimiter);
  if (!env.CHROME_PATH) {
    const candidates = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
    const chrome = candidates.find(file => fs.existsSync(file));
    if (chrome) env.CHROME_PATH = chrome;
  }
  tests('tests/e2e', /\.e2e\.test\.mjs$/);
}
if (args.has('--apk')) {
  const output = path.join(root, 'build', `quality-${process.pid}.apk`);
  if (run('APK 构建', python, ['tools/build_apk.py', '--out', output, '--no-deliver'])) {
    run('APK 验证', python, ['tools/verify_apk.py', '--apk', output]);
  }
}
console.log('\n质量门禁汇总');
for (const { label, skipped, code, reason } of results) {
  console.log(`${skipped ? 'SKIPPED' : `exit=${code}`} ${label} ${reason || ''}`);
}
process.exitCode = results.some(r => !r.skipped && r.code !== 0) ? 1 : 0;
