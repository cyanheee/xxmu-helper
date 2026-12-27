#!/usr/bin/env node
/**
 * 前端构建：web/src 标准 ES Modules -> 单个 IIFE bundle.js（兼容老 WebView chrome61）
 * CSS：web/src/styles/index.css（若存在）-> bundle.css；HTML 壳 -> index.html
 * 每次全新生成 build/web-dist/，绝不复用残留目录。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'web', 'src');
const OUT = path.join(ROOT, 'build', 'web-dist');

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

const jsResult = await esbuild.build({
  entryPoints: [entryJs],
  bundle: true,
  format: 'iife',
  target: ['chrome61'],
  platform: 'browser',
  minify,
  sourcemap: false,
  legalComments: 'none',
  outfile: path.join(OUT, 'bundle.js'),
  metafile: true,
});

let hasCss = false;
if (fs.existsSync(entryCss)) {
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

if (fs.existsSync(shellHtml)) {
  let html = fs.readFileSync(shellHtml, 'utf8');
  if (!hasCss) html = html.replace('<link rel="stylesheet" href="bundle.css">', '');
  fs.writeFileSync(path.join(OUT, 'index.html'), html, 'utf8');
}

const size = fs.statSync(path.join(OUT, 'bundle.js')).size;
console.log(`[build_web] OK mode=${mode} bundle.js=${size}B css=${hasCss} out=${OUT}`);
