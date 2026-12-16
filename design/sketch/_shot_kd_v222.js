/* design/sketch/_shot_kd_v222.js — v2.22.0 快递页实拍（读真实 web/index.html + 真实 kd.js）。
 * 与 _shot_kd.js 不同：这个脚本不注入假卡片，而是往 localStorage 塞样例缓存，
 * 让真正的 kd.js render() 画出来 —— 出图核对的就是出包的那份代码。
 *
 * node design/sketch/_shot_kd_v222.js [light|dark] [classic|nova] [out.png]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const WEB = path.join(ROOT, 'web');
const SHOTS = path.join(__dirname, 'shots');
const EDGE = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
  'Microsoft', 'Edge', 'Application', 'msedge.exe');

const theme = (process.argv[2] || 'light').toLowerCase() === 'dark' ? 'dark' : 'light';
const skin = (process.argv[3] || 'classic').toLowerCase() === 'nova' ? 'nova' : 'classic';
const outName = process.argv[4] || ('kd-v222-' + skin + '-' + theme + '.png');

/* 样例数据 —— 走真实 __onKdDone 会写入的同一份 pref 结构 */
const CACHE = {
  tb: { code: '884213790261', phone: '138****6621', updated: '09:41',
    parcels: [{ place: '菜鸟驿站·三号公寓', desc: '中通快递 · 今天10:12到站', code: '7-2-3312', courier: '中通', status: 'pickup' }] },
  pdd: { code: '73105548', phone: '138****6621', updated: '09:38',
    parcels: [{ place: '丰巢智能柜·东门', desc: '圆通速递 · 已投柜', code: '8821', courier: '圆通', status: 'pickup' }] },
  jd: { code: '13790261', phone: '138****6621', updated: '09:35',
    parcels: [
      { place: '京东派·图书馆北门', desc: '京东物流 · 已到站', code: '3-14-02', courier: '京东物流', status: 'pickup' },
      { place: '顺丰速运', desc: '派送中', code: '', courier: '顺丰', status: 'transit', eta: '明天' }
    ] }
};
const PIN = { code: '884213790261', barcode: '', phone: '138****6621', updated: '09:41' };

function wrap(id, lines) {
  return '<script id="' + id + '">\ntry{\n' + lines.join('\n') + '\n}catch(e){document.title="ERR:"+e}\n</script>\n';
}
const PRE = wrap('kdPre', [
  'localStorage.setItem("xxmu_skin","' + skin + '");',
  'localStorage.setItem("xxmu_theme","' + theme + '");',
  'localStorage.setItem("xxmu_onboard_done","1");',
  'localStorage.setItem("xxmu_tut_done","1");',
  'localStorage.setItem("xxmu_disc_done","1");',
  'localStorage.setItem("xxmu_kd_plat","' + (process.argv[5] || 'tb') + '");',
  'localStorage.setItem("xxmu_kd_phone","138****6621");',
  'localStorage.setItem("xxmu_kd_cache",' + JSON.stringify(JSON.stringify(CACHE)) + ');',
  'localStorage.setItem("xxmu_kd_pin_tb",' + JSON.stringify(JSON.stringify(PIN)) + ');',
  'localStorage.setItem("xxmu_kd_sms",' + JSON.stringify(JSON.stringify([
    { plat: 'pdd', courier: '中通', place: '丰巢智能柜·西门', code: '9012', date: 1 },
    { plat: '', courier: '顺丰', place: '顺丰快递柜·南门', code: '664411', date: 2 }
  ])) + ');',
  /* v2.22.5：查物流轨迹样例（结构同 __onKdTrace 写入的 K_TRACE） */
  'localStorage.setItem("xxmu_kd_trace",' + JSON.stringify(JSON.stringify({
    num: 'YT4485219087115', courier: 'yuantong', ok: true, at: Date.now(), state: '0',
    items: [
      { time: '2026-12-11 16:20:00', context: '快件已到达【医药大学南四公寓快递点】，请及时取件' },
      { time: '2026-12-11 08:05:00', context: '快件已从【新乡分拨中心】发出，下一站【新乡市牧野区】' },
      { time: '2026-12-10 21:40:00', context: '快件已揽收' }
    ]
  })) + ');',
  /* v2.22.7：已取历史样例 */
  'localStorage.setItem("xxmu_kd_done",' + JSON.stringify(JSON.stringify([
    { id: 'c:8821', code: '8821', plat: 'pdd', courier: '圆通', place: '丰巢智能柜·东门', doneAt: Date.now() - 3600000 },
    { id: 'c:664411', code: '664411', plat: 'jd', courier: '顺丰', place: '顺丰快递柜·南门', doneAt: Date.now() - 86400000 }
  ])) + ');'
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
  'st.textContent="'
  + '#gate,#disc,#tut,#onb,#upd,#sheet,.nv-tape-world,.nv-clip-world{display:none!important}'
  + 'html,body{width:390px!important;min-width:390px!important;overflow-x:hidden!important}'
  + '#app{width:390px!important;min-width:0!important;padding:0!important;margin:0!important}'
  + '";',
  'document.head.appendChild(st);'
]);
const PATCH = wrap('kdPatch', [
  'var ap=document.getElementById("app");',
  'if(ap){ap.classList.remove("locked");ap.style.display="";}',
  'try{PAGE_HEAD.kd=["快递","身份码 · 待取"];}catch(e){}',
  'try{switchTab("kd");}catch(e){}'
]);

function build() {
  let h = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
  h = h.replace('<head>', '<head><base href="file:///' + WEB.replace(/\\/g, '/') + '/">' + PRE);
  h = h.replace('</body>', QUIET + HIDE + PATCH + '</body>');
  const f = path.join(WEB, '_kdv222-' + skin + '-' + theme + '.html');
  fs.writeFileSync(f, h, 'utf8');
  return f;
}
function shoot(htmlPath, name, w, h) {
  if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
  const out = path.join(SHOTS, name);
  execFileSync(EDGE, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars',
    '--force-device-scale-factor=2', '--allow-file-access-from-files',
    '--window-size=' + w + ',' + h, '--virtual-time-budget=2600',
    '--screenshot=' + out,
    'file:///' + htmlPath.replace(/\\/g, '/')
  ], { timeout: 180000 });
  return out;
}
const f = build();
const shotH = Number(process.argv[6] || 1200);
const out = shoot(f, outName, 390, shotH);
fs.unlinkSync(f);
console.log('shot: ' + out + '  ' + fs.statSync(out).size + ' bytes');
