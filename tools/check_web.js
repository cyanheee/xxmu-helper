#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { transformSync } = require('esbuild');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const uncomment = text => text.replace(/<!--[\s\S]*?-->/g, '');
function ensure(ok, message) {
  if (!ok) throw new Error(message);
}

function readVersion() {
  const source = read('web/src/version.js');
  const names = [...source.matchAll(/(?:^|;)\s*(?:export\s+)?const\s+APP_VERSION\s*=\s*['"](\d+\.\d+\.\d+(?:-[\w.-]+)?)['"]\s*(?=;|$|\/\/)/gm)];
  const codes = [...source.matchAll(/(?:^|;)\s*(?:export\s+)?const\s+APP_CODE\s*=\s*([1-9]\d*)\s*(?=;|$|\/\/)/gm)];
  ensure(names.length === 1 && codes.length === 1, 'version.js 需要唯一的 APP_VERSION 和 APP_CODE 常量');
  return { version: names[0][1], code: Number(codes[0][1]) };
}
module.exports = { readVersion };

function checkShell() {
  const html = uncomment(read('web/src/shell.html'));
  const tags = html.match(/<[a-z][\w:-]*(?:[^>"']|"[^"]*"|'[^']*')*>/gi) || [];
  for (const [tag, attr, file] of [['script','src','bundle.js'], ['link','href','bundle.css']]) {
    const found = tags.filter(t => new RegExp(`^<${tag}\\b`, 'i').test(t));
    const refs = [...(found[0] || '').matchAll(new RegExp(`\\s${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'gi'))];
    ensure(found.length === 1 && refs.length === 1 && refs[0].slice(1).includes(file), `shell.html 仅允许一个 ${tag} 引用 ${file}`);
  }
  ensure(!tags.some(t => /\son[\w:-]+\s*=/i.test(t)), 'shell.html 禁止内联事件');
  ensure(!html.includes('\uFFFD'), 'shell.html 含损坏字符');
}

function checkNotes(file) {
  // check_notes.js --file 仍会遍历历史 apk/；只对本次说明执行学生视角规则。
  const text = fs.readFileSync(file, 'utf8');
  const banned = ['只留了本地包','没发给学生','没上线','不会收到更新提示','线上仍是','我没验到',
    '还需要装上确认','真机未验','截图发我','得你点头','等用户点头','管理员需要注意','管理员后台',
    'KV','cfg.latest','GitHub','官网','出包','publish_apk','release_all','本次提交','真机上的观感'];
  const hits = banned.filter(word => text.includes(word));
  ensure(!hits.length, `发版说明含内部用语：${hits.join('、')}`);
  ensure(/更新群[：:]\s*\d+/.test(text) && !/^\s*[-*]\s/m.test(text), '说明需有更新群号且不含 Markdown 列表');
}

function main(args) {
  ensure(!args.length || (args.length === 3 && args[0] === '--release' && args[1] === '--notes'),
    '用法：node tools/check_web.js [--release --notes 文件路径]');
  const manifest = uncomment(read('android/AndroidManifest.xml'));
  ensure(!/usesCleartextTraffic\s*=\s*['"]true['"]/i.test(manifest), '禁止全局明文流量');
  ensure(!/<domain\b[^>]*>\s*(?:\*?\.)?edu\.cn\.?\s*<\/domain>/i.test(uncomment(read('android/res/xml/network_security_config.xml'))), '禁止全放行 edu.cn');
  checkShell();
  const files = fs.readdirSync(path.join(root, 'web/src'), { recursive: true }).filter(f => f.endsWith('.js'));
  for (const file of files) {
    const text = read(path.join('web/src', file));
    ensure(!text.includes('\uFFFD'), `${file} 含损坏字符`);
    const { code } = transformSync(text, { sourcefile: file, format: 'esm', loader: 'js' });
    ensure(!/^\s*debugger;/m.test(code) && (code.match(/\b(?:alert|console\.(?:debug|log))\s*\(/g) || []).length < 10, `${file} 请清理调试代码`);
  }
  const { version, code } = readVersion();
  const name = manifest.match(/android:versionName\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const number = manifest.match(/android:versionCode\s*=\s*['"](\d+)['"]/)?.[1];
  ensure(name === version && number === String(code), `Manifest ${name}/${number} 与 version.js ${version}/${code} 不一致`);
  const pkg = JSON.parse(read('package.json')).version;
  if (pkg !== version) console.warn(`package.json ${pkg} 与 APP_VERSION ${version} 不同，以 APP_VERSION 为准`);
  if (args.length) checkNotes(args[2]);
  console.log(`[check_web] OK ${version}/${code}，${files.length} 个 JS 文件`);
}
if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error('[check_web]', error.message); process.exitCode = 1; }
}
