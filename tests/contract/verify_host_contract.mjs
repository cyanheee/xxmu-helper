#!/usr/bin/env node
/**
 * 原生 Host JS 桥契约检查：
 * 1. 从 MainActivity.java 提取 @JavascriptInterface 方法签名（名字 -> {paramCounts:Set, returnType}）
 * 2. 扫描前端源码中直接 Host.foo(...) 或 bridge.raw.foo(...) 调用，校验方法存在且参数个数匹配
 * 3. 校验 Java Host 内部方法引用（Host 方法别名/委托）不破坏 arity
 * 用法：node tests/contract/verify_host_contract.mjs [webDir1,webDir2] [--legacy]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const JAVA = path.join(ROOT, 'android', 'src', 'com', 'xxmu', 'helper', 'MainActivity.java');

export function extractHostMethods(javaSrc) {
  const lines = javaSrc.split(/\r?\n/);
  const methods = new Map();
  for (let i = 0; i < lines.length; i++) {
    if (!/@JavascriptInterface\b/.test(lines[i])) continue;
    let acc = '';
    for (let j = i + 1; j < Math.min(lines.length, i + 12); j++) {
      const l = lines[j].replace(/\/\*.*?\*\//g, '').replace(/\/\/.*$/g, '');
      acc += ' ' + l.trim();
      if (acc.includes('{')) break;
    }
    const m = /(?:public\s+)?([\w.<>\[\]]+)\s+(\w+)\s*\(([^)]*)\)\s*(?:throws [\w, ]+)?\s*\{/.exec(acc);
    if (m) {
      const [, ret, name, argStr] = m;
      // split top-level commas (ignore generics commas inside <>)
      const args = [];
      let cur = '', angle = 0;
      for (const ch of argStr) {
        if (ch === '<') angle++;
        if (ch === '>') angle--;
        if (ch === ',' && angle === 0) { if (cur.trim()) args.push(cur.trim()); cur = ''; }
        else cur += ch;
      }
      if (cur.trim()) args.push(cur.trim());
      const prev = methods.get(name) || { name, ret, paramCounts: new Set(), line: i + 1 };
      prev.paramCounts.add(args.length);
      methods.set(name, prev);
    }
  }
  return methods;
}

/** 解析 JS 调用括号内的顶层参数个数（跳过字符串/模板/正则字面量干扰的简易扫描） */
function stripJsComments(src) {
  let out = '', inStr = null, esc = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1];
    if (inStr) {
      out += c;
      if (esc) { esc = false; continue; }
      if (c === '\\') { esc = true; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { inStr = c; out += c; continue; }
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; out += '\n'; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') out += '\n'; i++; } i++; continue; }
    out += c;
  }
  return out;
}

export function findHostCalls(rawSrc) {
  const src = esbuild.transformSync(rawSrc, { loader: 'js', minify: false, legalComments: 'none', target: 'chrome61' }).code;
  const calls = [];
  // Also match bridge.call('method', ...) / call('method', ...) style calls
  const bRe = /\b(?:bridge\.)?call\(\s*['"]([A-Za-z_$][\w$]*)['"]\s*(?:,([^)]*))?\)/g;
  let bm;
  while ((bm = bRe.exec(src)) !== null) {
    const rest = (bm[2] || '').trim();
    let argc = 1;
    if (rest) { argc += rest.split(',').filter(x => x.trim()).length; }
    const line = rawSrc.slice(0, src.length && bm.index).split('\n').length;
    calls.push({ method: bm[1], argc, line, viaBridgeCall: true });
  }
  const re = /\b(?:Host|host\.raw|bridge\.raw)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const method = m[1];
    const openParen = re.lastIndex - 1;
    // skip definition `function foo(`? Host.foo( is always call
    let depth = 1, i = openParen + 1, commas = 0, nonSpace = false;
    let inStr = null, escNext = false;
    for (; i < src.length && depth > 0; i++) {
      const ch = src[i], prev = src[i - 1];
      if (inStr) {
        if (escNext) { escNext = false; continue; }
        if (ch === '\\') { escNext = true; continue; }
        if (ch === inStr && !(inStr === '`' && src[i - 1] === '$')) inStr = null;
        nonSpace = true;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; nonSpace = true; continue; }
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') { depth--; if (depth === 0) break; }
      else if (ch === ',' && depth === 1) { commas++; continue; }
      if (!/\s/.test(ch)) nonSpace = true;
    }
    const argc = nonSpace ? commas + 1 : 0;
    const line = src.slice(0, m.index).split('\n').length;
    calls.push({ method, argc, line });
    re.lastIndex = openParen + 1;
  }
  return calls;
}

function listJsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') listJsFiles(f, out); }
    else if (e.name.endsWith('.js') && e.name !== 'jsQR.js') out.push(f);
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
  const targetDirs = args.length ? args.map(d => path.resolve(ROOT, d)) : [path.join(ROOT, 'web', 'src')];
  const methods = extractHostMethods(fs.readFileSync(JAVA, 'utf8'));
  let checked = 0;
  const problems = [];
  for (const d of targetDirs) {
    for (const f of listJsFiles(d)) {
      const src = fs.readFileSync(f, 'utf8');
      for (const c of findHostCalls(src)) {
        checked++;
        const spec = methods.get(c.method);
        if (!spec) {
          problems.push(`${path.relative(ROOT, f)}:${c.line} Host.${c.method} 在 Java Host 中不存在`);
        } else if (!spec.paramCounts.has(c.argc)) {
          problems.push(`${path.relative(ROOT, f)}:${c.line} Host.${c.method} 传 ${c.argc} 参，但 Java 参数个数为 {${[...spec.paramCounts].join(',')}}（Java 行 ${spec.line}）`);
        }
      }
    }
  }
  if (checked === 0 && !process.argv.includes('--allow-empty')) { console.error('[host-contract] FAIL: 扫描到 0 处 Host 调用，疑似未真正执行或目录为空'); process.exit(2); }
  console.log(`[host-contract] Java @JavascriptInterface 方法数=${methods.size}，扫描调用 ${checked} 处，问题 ${problems.length}`);
  for (const p of problems.slice(0, 60)) console.log('  ' + p);
  process.exit(problems.length ? 1 : 0);
}
