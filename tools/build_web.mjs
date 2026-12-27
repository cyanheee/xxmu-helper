#!/usr/bin/env node
/**
 * 前端构建：web/src 标准 ES Modules -> 单个 IIFE bundle.js（兼容老 WebView chrome61）
 * CSS：web/src/styles/index.css（若存在）-> bundle.css；HTML 壳 -> index.html
 * 每次全新生成 build/web-dist/，绝不复用残留目录。
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import gate from './check_web.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'web', 'src');
const OUT = path.join(ROOT, 'build', 'web-dist');

const manifest = path.join(ROOT, 'build/web-manifest.json');
fs.rmSync(manifest, { force: true });
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const entryJs = path.join(SRC, 'boot.js');
const entryCss = path.join(SRC, 'styles', 'index.css');
const shellHtml = path.join(SRC, 'shell.html');

if (!fs.existsSync(entryJs)) {
  console.error('[build_web] 缺少入口 ' + path.relative(ROOT, entryJs));
  process.exit(1);
}

const mode = process.argv.includes('--dev') ? 'development' : 'production';
const minify = mode === 'production' && !process.argv.includes('--no-minify');

await esbuild.build({
  entryPoints: [entryJs],
  bundle: true,
  format: 'iife',
  target: ['chrome61'],
  platform: 'browser',
  minify,
  sourcemap: false,
  legalComments: 'none',
  outfile: path.join(OUT, 'bundle.js'),
});

let hasCss = false;
if (fs.existsSync(entryCss)) {
  if (!fs.readFileSync(entryCss, 'utf8').trim()) throw new Error('CSS 入口为空');
  hasCss = true;
  await esbuild.build({
    entryPoints: [entryCss],
    bundle: true,
    target: ['chrome61'],
    minify,
    outfile: path.join(OUT, 'bundle.css'),
  });
}

// jsQR 懒加载资产（不在首屏解析）
const jsqr = path.join(ROOT, 'web', 'jsQR.js');
if (fs.existsSync(jsqr)) fs.copyFileSync(jsqr, path.join(OUT, 'jsQR.js'));

const html = fs.readFileSync(shellHtml, 'utf8');
if (hasCss || /<link\b[^>]*bundle\.css/i.test(html)) {
  const css = path.join(OUT, 'bundle.css');
  if (!fs.existsSync(css) || !fs.readFileSync(css, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').trim()) {
    throw new Error('bundle.css 缺失或为空');
  }
}
fs.writeFileSync(path.join(OUT, 'index.html'), html);

const files = {};
for (const rel of fs.readdirSync(OUT, { recursive: true }).sort()) {
  const file = path.join(OUT, rel);
  if (!fs.statSync(file).isFile()) continue;
  const data = fs.readFileSync(file);
  files[rel.split(path.sep).join('/')] = { sha256: createHash('sha256').update(data).digest('hex'), bytes: data.length };
}
fs.writeFileSync(manifest, JSON.stringify({ ...gate.readVersion(), files }, null, 2) + '\n');

const size = fs.statSync(path.join(OUT, 'bundle.js')).size;
console.log(`[build_web] OK mode=${mode} bundle.js=${size}B css=${hasCss} out=${OUT}`);
