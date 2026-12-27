#!/usr/bin/env node
/**
 * 原生 Host JS 桥契约检查（Java @JavascriptInterface 签名 vs 前端静态调用）
 * 校验：1) 调用的方法在 Java Host 中存在；2) 非展开参数的调用参数个数与 Java 匹配；
 * 对形如 ...args 的展开参数，尝试解析同函数上方 const args = [...] 的字面量元素数。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const JAVA = path.join(ROOT, 'android', 'src', 'com', 'xxmu', 'helper', 'MainActivity.java');

function splitTopLevel(text) {
  const parts = [];
  let cur = '', depth = 0, inStr = null, esc = false;
  for (const ch of text) {
    if (inStr) {
      cur += ch;
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

/** 从 src 的 openBracket 位置提取到匹配右括号前的完整文本 */
function sliceBalanced(src, openIdx, openCh, closeCh) {
  let depth = 1, inStr = null, esc = false;
  for (let i = openIdx + 1; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; continue; }
    if (ch === openCh) depth++;
    else if (ch === closeCh) { depth--; if (depth === 0) return src.slice(openIdx + 1, i); }
  }
  return src.slice(openIdx + 1);
}

export function extractHostMethods(javaSrc) {
  const methods = new Map();
  const re = /@JavascriptInterface[\s\n\r]+(?:public\s+)?([\w.<>[\]]+)\s+(\w+)\s*\(([^)]*)\)\s*\{/g;
  let m;
  while ((m = re.exec(javaSrc)) !== null) {
    const [, ret, name, argStr] = m;
    const args = splitTopLevel(argStr);
    const prev = methods.get(name) || { name, ret, paramCounts: new Set(), line: javaSrc.slice(0, m.index).split('\n').length };
    prev.paramCounts.add(args.length);
    methods.set(name, prev);
  }
  return methods;
}

export function findHostCalls(rawSrc) {
  // 用 esbuild 解析器去注释（避免正则字面量中的引号骗过手写状态机）
  const src = esbuild.transformSync(rawSrc, { loader: 'js', minify: false, legalComments: 'none', target: 'chrome61' }).code;
  const calls = [];

  function spreadLen(varName, beforePos) {
    const winStart = Math.max(0, beforePos - 3000);
    const win = src.slice(winStart, beforePos);
    const escName = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const declRe = new RegExp(`(?:const|let|var)\\s+${escName}\\s*=\\s*\\[`, 'g');
    let last = null, dm;
    while ((dm = declRe.exec(win)) !== null) last = dm;
    if (!last) return null;
    const openB = winStart + last.index + last[0].lastIndexOf('[');
    const inner = sliceBalanced(src, openB, '[', ']');
    return splitTopLevel(inner).length;
  }

  function argsFromCall(openParen, callPos, skipFirst) {
    const inner = sliceBalanced(src, openParen, '(', ')');
    const parts = inner.trim() ? splitTopLevel(inner) : [];
    const list = skipFirst ? parts.slice(1) : parts;
    let argc = 0, spreadUnknown = false;
    for (const p of list) {
      if (p.startsWith('...')) {
        const n = spreadLen(p.slice(3).trim(), callPos);
        if (n == null) spreadUnknown = true; else argc += n;
      } else argc++;
    }
    return { argc, spreadUnknown };
  }

  const lineOf = idx => src.slice(0, idx).split('\n').length;
  const re = /\b(?:Host|host\.raw|bridge\.raw)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const openParen = src.indexOf('(', m.index + m[0].indexOf('.') + 1);
    const parenIdx = src.indexOf('(', m.index);
    const useOpen = parenIdx >= 0 && parenIdx < m.index + m[0].length ? parenIdx : openParen;
    const r = argsFromCall(useOpen, m.index, false);
    calls.push({ method: m[1], argc: r.argc, spreadUnknown: r.spreadUnknown, line: lineOf(m.index) });
  }

  const bRe = /\b(?:bridge\.)?call\s*\(\s*['"]([A-Za-z_$][\w$]*)['"]\s*[,)]/g;
  let bm;
  while ((bm = bRe.exec(src)) !== null) {
    const openParen = src.indexOf('(', bm.index);
    if (openParen < 0) continue;
    const r = argsFromCall(openParen, bm.index, true);
    calls.push({ method: bm[1], argc: r.argc, spreadUnknown: r.spreadUnknown, line: lineOf(bm.index) });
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
        if (!spec) problems.push(`${path.relative(ROOT, f)}:${c.line} Host.${c.method} 在 Java Host 中不存在`);
        else if (!c.spreadUnknown && !spec.paramCounts.has(c.argc)) {
          problems.push(`${path.relative(ROOT, f)}:${c.line} Host.${c.method} 传 ${c.argc} 参，但 Java 参数个数为 {${[...spec.paramCounts].join(',')}}`);
        }
      }
    }
  }
  if (checked === 0 && !process.argv.includes('--allow-empty')) {
    console.error('[host-contract] FAIL: 扫描到 0 处 Host 调用，疑似未真正执行');
    process.exit(2);
  }
  console.log(`[host-contract] Java @JavascriptInterface 方法数=${methods.size}，扫描调用 ${checked} 处，问题 ${problems.length}`);
  for (const p of problems.slice(0, 60)) console.log('  ' + p);
  process.exit(problems.length ? 1 : 0);
}
