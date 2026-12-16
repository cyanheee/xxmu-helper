/* 用真实 web/index.html + kd.js 出图，核对落码后的实际渲染（不是样图）。
 * 复用样图器的静默注入：清定时器、拦网络，只为让 headless Edge 收敛；
 * 数据区仍是 kd.js 真实渲染的空态（无 Host → 无投影数据）。
 * 用法：node design/sketch/_real_kd_shot.js [kd|me] [out.png]
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const WEB = path.join(ROOT, 'web');
const SHOTS = path.join(__dirname, 'shots');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const state = process.argv[2] || 'kd';
const outName = process.argv[3] || ('real-kd-' + state + '.png');

const wrap = (id, lines) => '<script id="' + id + '">\ntry{\n' + lines.join('\n') + '\n}catch(e){document.title="ERR:"+e}\n</script>\n';
const PRE = wrap('kdPre', [
  'localStorage.setItem("xxmu_skin","classic");',
  'localStorage.setItem("xxmu_theme","light");',
  'localStorage.setItem("xxmu_onboard_done","1");',
  'localStorage.setItem("xxmu_tut_done","1");',
  'localStorage.setItem("xxmu_disc_done","1");'
]);
const QUIET = wrap('kdQuiet', [
  'for(var i=1;i<20000;i++){clearTimeout(i);clearInterval(i);}',
  'window.setInterval=function(){return 0;};',
  'window.requestAnimationFrame=function(){return 0;};',
  'window.fetch=function(){return new Promise(function(){});};',
  'try{XMLHttpRequest.prototype.send=function(){};}catch(e){}'
]);
const HIDE = wrap('kdHide', [
  'var st=document.createElement("style");',
  'st.textContent="' +
  '#gate,#disc,#tut,#onb,#upd,#sheet,.nv-tape-world,.nv-clip-world{display:none!important}' +
  'html,body{width:390px!important;min-width:390px!important;overflow-x:hidden!important}' +
  '#app{width:390px!important;min-width:0!important;padding:0!important;margin:0!important}' +
  '";',
  'document.head.appendChild(st);'
]);
const patchLines = [
  'var ap=document.getElementById("app");',
  'if(ap){ap.classList.remove("locked");ap.style.display="";}',
  'try{if(typeof switchTab==="function"){switchTab("' + (state === 'me' ? 'me' : 'kd') + '");}}catch(e){document.title="SWITCH:"+e.message;}'
];
const PATCH = wrap('kdPatch', patchLines);

let h = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
h = h.replace('<head>', '<head><base href="file:///' + WEB.replace(/\\/g, '/') + '/">' + PRE);
h = h.replace('</body>', QUIET + HIDE + PATCH + '</body>');
const tmp = path.join(WEB, '_real_kd_test.html');
fs.writeFileSync(tmp, h, 'utf8');

if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
const out = path.join(SHOTS, outName);
execFileSync(EDGE, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars',
  '--force-device-scale-factor=2', '--allow-file-access-from-files',
  '--window-size=390,844', '--virtual-time-budget=2600',
  '--screenshot=' + out,
  'file:///' + tmp.replace(/\\/g, '/')
], { timeout: 120000 });
fs.unlinkSync(tmp);
console.log(path.basename(out) + '  ' + fs.statSync(out).size + ' B  (390x844 @2x)  state=' + state);
