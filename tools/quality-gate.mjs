#!/usr/bin/env node
/**
 * 河医大助手统一质量门禁（跨平台 Windows / Linux）
 * 用法：node tools/quality-gate.mjs [--fast] [--skip-e2e] [--apk]
 * 每一步记录真实退出码，任一步非 0 整体退出 1。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const isWin = process.platform === 'win32';
const nodeBin = process.execPath;
const pythonBin = process.env.PYTHON_BIN || (isWin ? 'python' : 'python3');

const results = [];
function run(label, cmd, cmdArgs, opts = {}) {
  console.log(`\n========== [RUN] ${label} ==========`);
  const r = spawnSync(cmd, cmdArgs, { cwd: ROOT, stdio: 'inherit', shell: false, ...opts });
  const code = typeof r.status === 'number' ? r.status : 99;
  results.push({ label, code, error: r.error ? String(r.error.message) : '' });
  console.log(`========== [${code === 0 ? 'PASS' : 'FAIL'}] ${label} (exit=${code}) ==========`);
  return code;
}

function globFiles(dir, filter) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...globFiles(f, filter));
    else if (filter(e.name)) out.push(path.relative(ROOT, f));
  }
  return out;
}

// 1. Web bundle build
run('构建前端 ESM bundle (build_web)', nodeBin, ['tools/build_web.mjs']);

// 2. JS unit tests (Node native ESM tests under tests/unit)
const unitFiles = globFiles(path.join(ROOT, 'tests', 'unit'), n => n.endsWith('.test.mjs'));
if (unitFiles.length) run(`Node 行为单测 (${unitFiles.length} 个文件)`, nodeBin, ['--test', ...unitFiles]);
else run('Node 行为单测（未找到测试文件）', nodeBin, ['-e', 'console.error("no unit tests"); process.exit(1)']);

// 3. Host bridge contract check (arity + method existence vs Java @JavascriptInterface)
run('原生 Host 桥契约检查', nodeBin, ['tests/contract/verify_host_contract.mjs']);

// 4. Secret & personal-data scanner (Python)
const scanPy = path.join(ROOT, 'tools', 'scan_secrets.py');
if (fs.existsSync(scanPy)) run('仓库敏感信息/个人数据扫描', pythonBin, [scanPy]);

// 5. Pure Java JVM tests + full javac compile (PC/Android SDK env or configured ANDROID_JAR)
const javaTest = path.join(ROOT, 'tools', 'test_java_native.mjs');
if (fs.existsSync(javaTest)) {
  run('Java 纯类 JVM 行为测试与编译验证', nodeBin, ['tools/test_java_native.mjs']);
}

// 6. Python static syntax check for core/tools scripts
const pyFiles = [...globFiles(path.join(ROOT, 'core'), n => n.endsWith('.py')), path.join(ROOT, 'tools', 'build_apk.py'), path.join(ROOT, 'tools', 'verify_apk.py')].filter(f => fs.existsSync(f));
if (pyFiles.length) {
  run('Python 脚本语法检查', pythonBin, ['-c', 'import sys, ast; [ast.parse(open(p, encoding="utf-8").read(), filename=p) for p in sys.argv[1:]]', ...pyFiles.map(f => path.resolve(f))]);
}

// 7. Playwright E2E tests (when bundle exists)
if (!args.has('--skip-e2e') && !args.has('--fast')) {
  const e2eFiles = globFiles(path.join(ROOT, 'tests', 'e2e'), n => n.endsWith('.e2e.test.mjs') || n.endsWith('.test.mjs'));
  if (e2eFiles.length) run(`Playwright 无头浏览器 E2E (${e2eFiles.length} 个文件)`, nodeBin, ['--test', ...e2eFiles], {
    env: { ...process.env, CHROME_PATH: process.env.CHROME_PATH || '' },
  });
}

// 8. Optional full APK build & verify (--apk, Windows SDK machine)
if (args.has('--apk')) {
  run('正式签名 APK 构建（含构建前/验签后全套门禁）', pythonBin, ['tools/build_apk.py', '--no-install'], { timeout: 600000 });
  const verify = path.join(ROOT, 'tools', 'verify_apk.py');
  if (fs.existsSync(verify)) run('APK 成品五件套校验 (verify_apk)', pythonBin, [verify], { timeout: 300000 });
}

console.log('\n================ 质量门禁汇总 ================');
let failed = 0;
for (const r of results) {
  if (r.code !== 0) failed++;
  console.log(`${r.code === 0 ? 'PASS' : 'FAIL'}  exit=${r.code}  ${r.label}${r.error ? '  ' + r.error : ''}`);
}
console.log(`总计 ${results.length} 项，失败 ${failed} 项`);
process.exit(failed ? 1 : 0);
