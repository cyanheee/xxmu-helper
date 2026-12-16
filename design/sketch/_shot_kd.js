/* design/sketch/_shot_kd.js — v2.19.0「快递 / 身份码」tab + 「我的」右上角涟漪 方案样图。
 *
 * node design/sketch/_shot_kd.js [light|dark] [classic|nova] [p] [state] [out.png]
 *   p     : state=tb/pdd/bind 时无意义；state=mid 时 = 翻盖进度(0~1)；
 *           state=me/me2 时 = 涟漪半径进度(0~1)
 *   state : kb   = 课表页，看右上角新增的「我的」按钮在真实顶栏里的样子
 *           tb   = 快递页 · 淘宝面
 *           pdd  = 快递页 · 拼多多面
 *           mid  = 快递页 · 翻盖翻到一半
 *           bind = 快递页 · 还没绑定手机号
 *           me   = 我的页 · 涟漪扩散到 p（0.55 = 扩散中，1 = 铺满）
 *
 * 读真实 web/index.html —— 相对路径的 CSS 在 file:// 下就是 App 里那一份。
 * 只做注入，不改 web/ 下任何正式文件，产物只落 shots/。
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
const P = process.argv[4] !== undefined ? parseFloat(process.argv[4]) : 0;
const state = (process.argv[5] || 'tb').trim();
const tag = (state === 'mid' || state === 'me') ? '-p' + String(P).replace('.', '') : '';
const outName = process.argv[6] || ('kd-' + state + tag + '-' + skin + '-' + theme + '.png');

/* ---------- 伪条码 ---------- */
function barcode(seed, w, h) {
  let s = seed >>> 0, x = 0, body = '';
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  while (x < w) {
    const bw = 1 + Math.round(rnd() * 3);
    if (rnd() > 0.40) body += '<rect x="' + x + '" y="0" width="' + bw + '" height="' + h + '"/>';
    x += bw + 1 + Math.round(rnd() * 2);
  }
  return '<svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" ' +
    'style="width:100%;height:' + h + 'px;display:block">' +
    '<g fill="currentColor">' + body + '</g></svg>';
}
const BAR_TB = barcode(20261207, 344, 58);
const BAR_PDD = barcode(73105548, 344, 58);

const KD_CSS = `
/* ===== v2.19.0 快递 / 身份码（方案样图专用，不进正式构建） ===== */
#tab-kd{padding-top:10px}
.kd-stack{display:flex;flex-direction:column;gap:14px}

/* —— 身份码：翻页钟式翻盖（上半张绕中线向前翻下，背面即新卡下半张） —— */
.kd-flip{position:relative;height:270px;perspective:2200px}
.kd-half{position:absolute;left:0;width:100%;height:calc(50% - 1px)}
.kd-up{top:0}
.kd-dn{bottom:0}
.kd-side{position:absolute;inset:0;overflow:hidden;
  -webkit-backface-visibility:hidden;backface-visibility:hidden;
  background:var(--surface);border:1.5px solid var(--edge);
  box-shadow:2px 2px 0 rgba(140,122,94,.40);
  padding:11px 13px;display:flex;flex-direction:column}
.kd-up .kd-side{border-bottom:0;border-radius:6px 6px 0 0;padding-bottom:4px}
.kd-dn .kd-side{border-top:0;border-radius:0 0 6px 6px;padding-top:4px;
  justify-content:space-between}
/* 翻板 = 上半张：正面是旧卡上半张，背面是新卡下半张（预转 180° 使其落定后正向） */
.kd-flap{position:absolute;left:0;top:0;width:100%;height:calc(50% - 1px);
  transform-style:preserve-3d;transform-origin:center bottom;
  transform:rotateX(calc(var(--p,0) * -180deg));z-index:5}
.kd-flap .kd-side{border-bottom:0;border-radius:6px 6px 0 0;padding-bottom:4px;
  box-shadow:0 6px 12px -8px rgba(59,50,37,.55),
  inset 0 -14px 18px -18px rgba(59,50,37,.45)}
/* 翻板背面 = 纯纸面（不印任何内容）。
   翻页钟的真机做法是背面印「新下半张」，但那会让中间帧和静下区出现同内容双影；
   这里让背面只做「卡片翻过去」的那一面，内容切换交给静下区两层在 p=0.5 的硬切，
   硬切被翻板盖住，肉眼看不到跳变。 */
.kd-flap .kd-back{border-bottom:0;border-radius:6px 6px 0 0;
  padding-top:11px;padding-bottom:4px;
  background:var(--paper2);transform:rotateX(180deg);
  box-shadow:inset 0 0 0 1.5px var(--edge),inset 0 10px 16px -12px rgba(59,50,37,.55)}
/* 翻动时的明暗：翻板正面越翻越暗（翻过去就看不见了），背面落定后回到正常。
   没有这一层，中间帧会像“重影”。 */
.kd-flap .kd-front::after{content:'';position:absolute;inset:0;pointer-events:none;
  background:linear-gradient(to bottom,rgba(59,50,37,.10),rgba(59,50,37,.66));
  opacity:calc(.9 * var(--p,0))}
.kd-flap .kd-back::after{content:'';position:absolute;inset:0;pointer-events:none;
  background:linear-gradient(to bottom,rgba(59,50,37,.66),rgba(59,50,37,.10));
  opacity:calc(.55 * (1 - var(--p,0)))}
/* 静下区两层：上层旧卡下半、下层新卡下半。切换点钉在 p=0.5 ——
   那一帧翻板正好侧对镜头（投影高度为 0、完全看不见），换卡没有可见的跳变。 */
.kd-bota,.kd-botb{position:absolute;inset:0;padding:4px 13px 11px;
  display:flex;flex-direction:column;justify-content:space-between;
  background:var(--surface)}
.kd-botb{z-index:1}
.kd-bota{z-index:2;
  opacity:calc(1 - clamp(0,calc((var(--p,0) - .499) * 1000),1))}
/* 翻板背面不印内容，只做“卡片翻过去”的那一面（纸色 + 内阴影），
   所以落下来的过程中永远不会和静下区的数字叠成重影。
   落定前（p>0.86）淡出，让静下区的新卡独占。 */
.kd-flap .kd-back{background:var(--paper2);
  box-shadow:inset 0 0 0 1.5px var(--edge),inset 0 10px 16px -12px rgba(59,50,37,.55)}
.kd-flap{opacity:clamp(0,calc((.62 - var(--p,0)) * 25),1)}
.kd-flip::after{content:'';position:absolute;left:10px;right:10px;
  top:calc(50% - 1px);height:2px;border-radius:1px;background:var(--edge);
  opacity:calc(.6 * (1 - var(--p,0)));z-index:6;pointer-events:none}

.kd-plat{display:flex;align-items:center;gap:7px;font-size:13.5px;
  font-weight:650;color:var(--fg);padding-bottom:7px}
.kd-plat b{font-weight:700}
.kd-plat-sub{font-size:11.5px;font-weight:500;color:var(--mute)}
.kd-swap{margin-left:auto;font-size:11.5px;color:var(--accent);font-weight:600}
.kd-dot{width:8px;height:8px;border-radius:2px;display:inline-block;flex:0 0 auto}
.kd-dot.kd-tb{background:var(--red)}
.kd-dot.kd-pdd{background:var(--blue)}
.kd-bar{color:var(--ink);border-top:1px dashed var(--line);padding-top:9px;
  flex:1;display:flex;align-items:center}
.kd-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  font-size:28px;font-weight:700;letter-spacing:1.5px;color:var(--ink);
  text-align:center;padding:7px 0 5px;line-height:1.1;white-space:nowrap}
.kd-meta{display:flex;justify-content:space-between;align-items:center;
  font-size:11.5px;color:var(--mute);border-top:1px dashed var(--line);
  padding-top:7px;gap:6px}
.kd-acts{display:flex;gap:7px;margin-top:8px}
.kd-chip{flex:1;border:1.5px solid var(--edge);background:var(--surface2);
  border-radius:999px;padding:6px 0;font-size:12px;font-weight:600;
  color:var(--ink);font-family:inherit}

.kd-list{padding:0;overflow:hidden}
.kd-list-head{display:flex;align-items:center;gap:8px;
  padding:11px 13px 9px;border-bottom:1px solid var(--line)}
.kd-list-t{font-size:14px;font-weight:650;color:var(--fg)}
.kd-list-n{font-size:11.5px;color:var(--mute)}
.kd-list-head .kd-chip{flex:0 0 auto;margin-left:auto;padding:4px 12px;font-size:11.5px}
.kd-item{display:flex;align-items:center;gap:9px;padding:11px 13px;
  border-bottom:1px dashed var(--line)}
.kd-item:last-child{border-bottom:0}
.kd-tag{flex:0 0 auto;font-size:10.5px;font-weight:700;padding:3px 7px;
  border-radius:3px;color:var(--oncolor)}
.kd-tag.kd-tb{background:var(--red)}
.kd-tag.kd-pdd{background:var(--blue)}
.kd-tag.kd-jd{background:var(--purple)}
.kd-item-mid{flex:1;min-width:0}
.kd-item-t{font-size:13px;font-weight:600;color:var(--fg);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kd-item-s{font-size:11px;color:var(--mute);margin-top:2px;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kd-item-r{flex:0 0 auto;text-align:right}
.kd-item-r b{display:block;font-size:16px;font-weight:700;color:var(--ink);
  font-family:ui-monospace,Menlo,Consolas,monospace;letter-spacing:.5px}
.kd-copy{border:0;background:none;color:var(--accent);font-size:11px;
  font-weight:600;padding:1px 0;font-family:inherit}

.kd-bind-t{font-size:14px;font-weight:650;margin-bottom:6px;color:var(--fg)}
.kd-bind .fr-input{margin-top:4px}
.kd-bind .btn{margin-top:9px}

/* ===== 我的 → 右上角圆钮 ===== */
.me-btn{flex:0 0 auto;width:32px;height:32px;border-radius:50%;
  border:1.5px solid var(--edge);background:var(--paper2);
  display:flex;align-items:center;justify-content:center;
  color:var(--ink);padding:0;margin-left:1px}
.me-btn svg{width:18px;height:18px}
header:not([data-page="kb"]) .me-btn{display:flex!important}

/* ===== 涟漪扩散：clip-path 圆从按钮圆心长到盖满 ===== */
main{position:relative}
#tab-me.rip{display:block;position:absolute;inset:0;z-index:8;
  background:var(--paper);overflow:auto;
  -webkit-clip-path:circle(var(--rr,140%) at var(--rx,352px) var(--ry,44px));
  clip-path:circle(var(--rr,140%) at var(--rx,352px) var(--ry,44px))}
#tab-me.rip::before{content:'';position:fixed;z-index:9;pointer-events:none;
  left:var(--rx,352px);top:var(--ry,44px);width:0;height:0;
  border-radius:50%;box-shadow:0 0 0 var(--rw,0) rgba(255,255,255,.55)}
.rip-veil{position:absolute;inset:0;z-index:7;background:var(--paper);
  opacity:calc(.55 * (1 - var(--rp,1)));pointer-events:none}
`;

const TOP = {
  tb: { dot: 'kd-tb', name: '淘宝', other: '拼多多', bar: BAR_TB },
  pdd: { dot: 'kd-pdd', name: '拼多多', other: '淘宝', bar: BAR_PDD }
};
const BOT = { tb: { code: '8842 1379 0261' }, pdd: { code: '7310 5548' } };

function topFace(k) {
  const t = TOP[k];
  return '<div class="kd-plat"><span class="kd-dot ' + t.dot + '"></span><b>' + t.name +
    '</b><span class="kd-plat-sub">身份码</span><span class="kd-swap">' + t.other +
    ' ›</span></div><div class="kd-bar">' + t.bar + '</div>';
}
function botFace(k) {
  return '<div class="kd-code">' + BOT[k].code + '</div>' +
    '<div class="kd-meta"><span>王**</span><span>138****6621</span><span>09:41 更新</span></div>' +
    '<div class="kd-acts"><button class="kd-chip">提亮</button>' +
    '<button class="kd-chip">放大</button></div>';
}
function listCard() {
  return '<div class="card kd-list">' +
    '<div class="kd-list-head"><span class="kd-list-t">待取快递</span>' +
    '<span class="kd-list-n">3 件</span>' +
    '<button class="kd-chip">刷新</button></div>' +
    '<div class="kd-item"><span class="kd-tag kd-tb">淘宝</span>' +
    '<div class="kd-item-mid"><div class="kd-item-t">菜鸟驿站 · 三号公寓</div>' +
    '<div class="kd-item-s">今天 10:12 到站 · 免费保管 3 天</div></div>' +
    '<div class="kd-item-r"><b>7-2-3312</b><button class="kd-copy">复制</button></div></div>' +
    '<div class="kd-item"><span class="kd-tag kd-pdd">拼多多</span>' +
    '<div class="kd-item-mid"><div class="kd-item-t">丰巢智能柜 · 东门</div>' +
    '<div class="kd-item-s">今天 09:41 投柜 · 超 18 小时收费</div></div>' +
    '<div class="kd-item-r"><b>8821</b><button class="kd-copy">复制</button></div></div>' +
    '<div class="kd-item"><span class="kd-tag kd-jd">京东</span>' +
    '<div class="kd-item-mid"><div class="kd-item-t">京东派 · 图书馆北门</div>' +
    '<div class="kd-item-s">昨天 18:30 到站 · 已存 1 天</div></div>' +
    '<div class="kd-item-r"><b>3-14-02</b><button class="kd-copy">复制</button></div></div>' +
    '</div>';
}
function bindCard() {
  return '<div class="card kd-bind">' +
    '<div class="kd-bind-t">先绑定一个收件手机号</div>' +
    '<p class="hint left tight">绑定后，本机收到的取件短信会自动认出来，' +
    '按淘宝 / 拼多多 / 京东归好类放在下面。号码只存在这台手机上，不上传。</p>' +
    '<input class="fr-input" type="tel" inputmode="numeric" placeholder="收件手机号" value="">' +
    '<div class="fr-hint">淘宝、拼多多、京东用同一个号码也能一起认。</div>' +
    '<button class="btn">绑定并读本机短信</button>' +
    '<button class="btn ghost">我手动贴取件码</button>' +
    '</div>';
}
function flipCard() {
  const cur = state === 'pdd' ? 'pdd' : 'tb';
  const other = cur === 'tb' ? 'pdd' : 'tb';
  const p = state === 'pdd' ? 0 : P;
  /* 翻页钟：翻板=上半张（正面旧卡上半、背面新卡下半），绕中线向下翻 -180°。
     静上区从第一帧起就是新卡上半（翻板一抬就露出来）；静下区底层放新卡下半兜底、
     上层放旧卡下半并用纸色面纱在 p≈0.5 吃掉它，过渡藏在翻板最窄的一帧里。 */
  return '<div class="kd-flip" style="--p:' + p + '">' +
    '<div class="kd-half kd-up"><div class="kd-side">' + topFace(other) + '</div></div>' +
    '<div class="kd-half kd-dn"><div class="kd-side">' +
    '<div class="kd-bota">' + botFace(cur) + '</div>' +
    '<div class="kd-botb">' + botFace(other) + '</div>' +
    '</div></div>' +
    '<div class="kd-flap">' +
    '<div class="kd-side kd-front">' + topFace(cur) + '</div>' +
    '<div class="kd-side kd-back"></div>' +
    '</div></div>';
}
function section() {
  const tail = state === 'bind' ? bindCard() : listCard();
  return '<section id="tab-kd" class="tab">' +
    '<div class="kd-stack">' + flipCard() + tail + '</div></section>';
}

const TABBTN = '<button data-tab="kd">' +
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M3.6 7.6 12 3.2l8.4 4.4v8.8L12 20.8l-8.4-4.4z"/>' +
  '<path d="M3.6 7.6 12 12l8.4-4.4M12 12v8.8"/>' +
  '</svg><span>快递</span></button>';

const MEBTN = '<button id="meBtn" class="me-btn" aria-label="我的">' +
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round">' +
  '<circle cx="12" cy="8.2" r="3.4"/><path d="M4.8 20c.7-3.6 3.7-5.6 7.2-5.6s6.5 2 7.2 5.6"/>' +
  '</svg></button>';

function wrap(id, lines) {
  return '<script id="' + id + '">\ntry{\n' + lines.join('\n') + '\n}catch(e){document.title="ERR:"+e}\n</script>\n';
}
const PRE = wrap('kdPre', [
  'localStorage.setItem("xxmu_skin","' + skin + '");',
  'localStorage.setItem("xxmu_theme","' + theme + '");',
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
  'st.textContent="'
  + '#gate,#disc,#tut,#onb,#upd,#sheet,.nv-tape-world,.nv-clip-world{display:none!important}'
  + 'html,body{width:390px!important;min-width:390px!important;overflow-x:hidden!important}'
  + '#app{width:390px!important;min-width:0!important;padding:0!important;margin:0!important}'
  + '";',
  'document.head.appendChild(st);'
]);

function patch(tab, extra) {
  const L = [
    'var ap=document.getElementById("app");',
    'if(ap){ap.classList.remove("locked");ap.style.display="";}',
    'try{PAGE_HEAD.kd=["快递","身份码 · 待取"];}catch(e){}'
  ];
  if (tab) L.push('try{if(typeof switchTab==="function"){switchTab("' + tab + '");}}catch(e){}');
  if (extra) L.push(extra);
  L.push('setTimeout(function(){',
    '  try{var bs=document.querySelectorAll("#tabs button");',
    '    for(var i=0;i<bs.length;i++){bs[i].classList.toggle("active",bs[i].dataset.tab==="'
      + (tab === 'kb' ? 'kb' : tab === 'me' ? '__none' : 'kd') + '");}}',
    '  catch(e){}',
    '},260);');
  return wrap('kdPatch', L);
}

/* 我的页：把 #tab-me 变成一层 clip-path 圆，从按钮圆心长出来；
   旧页留在下面（不摘 active），这样涟漪外面还是原来那一屏，不是空白纸 */
const RIP = '(function(){'
  + 'var p=' + P + ';'
  + 'if(p<0.55){'
  + '  var t=document.getElementById("hdTitle"),s=document.getElementById("hdSub");'
  + '  var c=document.getElementById("crumbName");'
  + '  if(t)t.textContent="课表";if(s)s.textContent="河南医药大学";if(c)c.textContent="课表";'
  + '  var top=document.getElementById("top");if(top)top.dataset.page="kb";'
  + '}'
  + 'var old=document.getElementById("tab-kb");'
  + 'if(old)old.classList.add("active");'
  + 'var me=document.getElementById("tab-me");if(!me)return;'
  + 'var btn=document.getElementById("meBtn");'
  + 'var r=btn?btn.getBoundingClientRect():{left:352,top:44,width:32,height:32};'
  + 'var cx=r.left+r.width/2, cy=r.top+r.height/2;'
  + 'var w=390,h=844;'
  + 'var maxR=Math.sqrt(Math.pow(Math.max(cx,w-cx),2)+Math.pow(Math.max(cy,h-cy),2));'
  + 'var p=' + P + ';'
  + 'me.classList.add("rip");'
  + 'me.style.setProperty("--rx",cx+"px");'
  + 'me.style.setProperty("--ry",cy+"px");'
  + 'me.style.setProperty("--rr",(maxR*p)+"px");'
  + 'me.style.setProperty("--rp",p);'
  + 'var v=document.createElement("div");v.className="rip-veil";'
  + 'v.style.setProperty("--rp",p);'
  + 'document.querySelector("main").appendChild(v);'
  + '})()';

function build() {
  let h = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
  h = h.replace('<head>', '<head><base href="file:///' + WEB.replace(/\\/g, '/') + '/">' + PRE);
  if (state !== 'kb' && state !== 'me') h = h.replace('</main>', section() + '</main>');
  /* 底栏：去掉「我的」，快递插在「校园事务」之后、「我的」原来的位置 */
  h = h.replace(/<button data-tab="me">[\s\S]*?<\/button>/, TABBTN);
  /* 顶栏右上角：我的 圆钮 */
  h = h.replace('</div>\n\n  <div class="week-row">', MEBTN + '</div>\n\n  <div class="week-row">');
  h = h.replace('</body>',
    '<style id="kdCss">' + KD_CSS + '</style>' + QUIET + HIDE
    + patch(state === 'kb' ? 'kb' : state === 'me' ? 'me' : 'kd', state === 'me' ? RIP : '')
    + '</body>');
  const f = path.join(WEB, '_kd_' + state + '-' + skin + '-' + theme + '.html');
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
const out = shoot(f, outName, 390, 844);
fs.unlinkSync(f);
console.log(path.basename(out) + '  ' + fs.statSync(out).size + ' B  (390x844 @2x)  p=' + P + ' state=' + state);
