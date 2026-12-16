/* kd.js — 河医大助手 v2.22.2「快递 / 身份码」tab
 * v2.22.2（不上线，仅本地包）：
 *  · 真正实现「在助手里看到所有平台待取快递」——读本机取件短信聚合
 *    (Host.readPickupSms → PickupSmsParser)，快递到驿站/柜子的短信含取件码+驿站+
 *    快递公司，与平台登录态无关，一次认出淘宝/拼多多/京东/纯快递公司。
 *  · 修拼多多 QQ 登录卡死：WebActivity.onJsConfirm 漏拦 mtt: 弹窗（v2.21.4 只拦了 alert）。
 * v2.22.1（不上线，仅本地包）：
 *  · 修掉「每次点快递就弹淘宝/拼多多登录」——删掉进 tab 自动 refresh 与 60s 定时器，
 *    App 不再主动打开官方登录页；读取全靠用户自己点按钮。
 *  · 待取快递正路改为「去各 App 看待取快递」：官方包裹只在 App 登录态下渲染，
 *    H5 网页读不到还会顶号，所以一键 deeplink 直达各 App 的待取包裹页。
 *  · 拼多多待取走 mdkd/package（取快递 tab），不是身份码页。
 * v2.22.0：
 *  · 待取快递汇总全部平台（淘宝/拼多多/京东/抖音），每行标平台 + 物流公司；
 *  · 官方页VisibleText里认出的「在途/未送达」单独一段，带预计到达时间；
 *  · 淘宝身份码单独常驻，翻平台/读失败都不消失。
 *
 *
 * 设计与取舍（取证式说明，别删）：
 *  1. 身份码 / 取件码是各平台的**登录态私有数据**，App 自己造不出来，也不该造。
 *     本模块只做「打开官方身份码页 → 在官方域内注入投影脚本 → 把官方页里真实的
 *     条码 / 码号 / 待取包裹回传 → 在自制卡片里显示」。数据源永远是官方 WebView。
 *  2. 淘宝(菜鸟) / 拼多多 / 京东三家有稳定的官方 H5 身份码页，走自动投影 + 自动刷新；
 *     抖音没有稳定的官方身份码页 → 降级成「打开官方订单页 + 一键跳官方」。
 *  3. 自动刷新 = 进 tab 拉一次 + 手动刷新 + 60s 定时；单飞 + 最小间隔防并发限流。
 *     登录失效由注入脚本报 login_required，这里给明确提示 + 一键回到官方页重登。
 *  4. 翻盖（翻页钟）与「我的」涟漪动画的 CSS 与 design/sketch/_shot_kd.js 同源，
 *     已逐帧核对 p=0/0.35/0.5/0.65/0.86/1 六帧，无重影、无空白帧。
 */
(function () {
  'use strict';
  if (window.KD) return;

  /* ================= 基础设施 ================= */
  const hasHost = () => typeof Host !== 'undefined' && Host;
  function toast(m) {
    try { if (hasHost() && Host.toast) { Host.toast(m); return; } } catch (e) {}
    try { if (typeof XXMU !== 'undefined' && XXMU.toast) { XXMU.toast(m); return; } } catch (e) {}
    console.log('[KD]', m);
  }
  function getPref(k, d) {
    try { if (hasHost() && Host.getPref) { const v = Host.getPref(k); return (v == null || v === '') ? (d || '') : v; } } catch (e) {}
    try { return localStorage.getItem(k) || d || ''; } catch (e) { return d || ''; }
  }
  function setPref(k, v) {
    try { if (hasHost() && Host.setPref) { Host.setPref(k, String(v)); return; } } catch (e) {}
    try { localStorage.setItem(k, String(v)); } catch (e) {}
  }
  function tip(m) { if (typeof showTip === 'function') showTip(m); else toast(m); }
  function $(s, r) { return (r || document).querySelector(s); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function hhmm(t) {
    if (t) {
      /* v2.22.5：兼容毫秒时间戳（轨迹的 at 就是 Date.now()）——
       * 原来直接把数字原样返回，页面上会显示 179699958976 这种一长串。 */
      if (typeof t === 'number' || /^\d{10,}$/.test(String(t))) {
        const d0 = new Date(Number(t));
        if (!isNaN(d0.getTime())) {
          return String(d0.getHours()).padStart(2, '0') + ':' + String(d0.getMinutes()).padStart(2, '0');
        }
      }
      return String(t);
    }
    const d = new Date();
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  /* ================= 平台表 ================= */
  const PLAT = {
    /* v2.22.1：appPkg/appDeeplink = 「去官方 App 看待取快递」用的拉起参数。
     * 官方 App 在自己登录态下才渲染真实待取包裹；H5 网页读码会顶号且身份码页
     * 根本不列包裹，所以待取快递正路是跳 App，不是网页读。 */
    tb: { name: '淘宝', dot: 'kd-tb', other: 'pdd', mode: 'cainiao',
      url: 'https://page.cainiao.com/cn-app-web/identity-code/index.html',
      appPkg: 'com.taobao.taobao', appDeeplink: 'taobao://' },
    /* v2.20.3：拼多多这一路的结论（取证式，别再走回头路）：
     * H5 里用「短信验证码」登录会被拼多多服务端判成「其他设备通过短信验证码登录」，
     * 顶掉用户手机上拼多多 App 的登录态（真机截图已证实），而且身份码页 10 分钟一刷、
     * anti-content 签名只在官方 App 里稳定，外部 WebView 顶不住。
     * 所以正路是「用 App 看码」：deeplink 直接唤起拼多多 App 的身份码页（零顶号/零循环）。
     * WebView 自动读码通道保留，但仅作「已经在官方页登录过」时的读取，不再主动引导短信登录。 */
    pdd: { name: '拼多多', dot: 'kd-pdd', other: 'tb', mode: 'pdd',
      /* v2.21.1：换到官方身份码+待取包裹合并页（HandyCode 真机验证过）。 identificationCode 纯页不渲染包裹列表，所以待取快递一直是 0 件。 */
      url: 'https://m.pinduoduo.net/mdkd/package?tab=ID_CODE',
      appPkg: 'com.xunmeng.pinduoduo',
      /* 取快递 tab 的 deeplink（官方路由，HandyCode 真机验证过 tab=ACCOUNT/取快递）。 */
      appDeeplink: 'pinduoduo://com.xunmeng.pinduoduo/mdkd/package' },
    jd: { name: '京东', dot: 'kd-jd', other: 'tb', mode: 'jd',
      url: 'https://convenient-h5.jd.com/identityCode',
      appPkg: 'com.jingdong.app.mall', appDeeplink: 'openapp.jdmobile://' },
    dy: { name: '抖音', dot: 'kd-dy', other: 'tb', mode: 'douyin', url: 'https://www.douyin.com/' }
  };
  const ORDER = ['tb', 'pdd', 'jd'];           // 身份码三平台翻盖顺序
  /* v2.22.0：待取/在途汇总覆盖所有平台（抖音虽没有稳定身份码页，但只要读到过包裹也列进来）。 */
  const ALL_KEYS = ['tb', 'pdd', 'jd', 'dy'];
  /* v2.22.0：物流公司字典——从官方订单原文里认公司名。长的放前面，免得「京东快递」被「京东」截走。 */
  const COURIERS = [
    ['京东物流', '京东物流'], ['京东快递', '京东物流'], ['顺丰速运', '顺丰'], ['顺丰', '顺丰'],
    ['中通快递', '中通'], ['中通', '中通'], ['圆通速递', '圆通'], ['圆通', '圆通'],
    ['韵达快递', '韵达'], ['韵达', '韵达'], ['申通快递', '申通'], ['申通', '申通'],
    ['极兔速递', '极兔'], ['极兔', '极兔'], ['邮政EMS', '邮政EMS'], ['EMS', '邮政EMS'],
    ['中国邮政', '邮政'], ['邮政', '邮政'], ['百世汇通', '百世'], ['百世', '百世'],
    ['德邦快递', '德邦'], ['德邦', '德邦'], ['天天快递', '天天'], ['天天', '天天'],
    ['菜鸟直送', '菜鸟'], ['菜鸟驿站', '菜鸟'], ['丰巢', '丰巢'], ['丹鸟', '丹鸟'],
    ['宅急送', '宅急送'], ['跨越速运', '跨越'], ['苏宁物流', '苏宁']
  ];
  const MIN_INTERVAL = 60 * 1000;              // 自动刷新最小间隔
  const K_PHONE = 'xxmu_kd_phone';
  const K_PLAT = 'xxmu_kd_plat';
  const K_CACHE = 'xxmu_kd_cache';
  const K_AT = 'xxmu_kd_at';
  const K_SMS = 'xxmu_kd_sms';                  // v2.22.2：取件短信聚合的缓存
  const K_TRACE = 'xxmu_kd_trace';              // v2.22.5：按单号查到的物流轨迹缓存
  const K_DONE = 'xxmu_kd_done';                // v2.22.7：已取归档（最近100条，超出自动删）
  const DONE_MAX = 100;
  let visibleRows = {};                          // 当前渲染出的条目 {id → row}，供「已取」取回原文

  /* ================= 状态 ================= */
  let cur = (PLAT[getPref(K_PLAT, 'tb')] ? getPref(K_PLAT, 'tb') : 'tb');
  let data = {};                               // 各平台回传的数据 {tb:{code,barcode,phone,updated,parcels},...}
  /* v2.22.0：淘宝常驻——已读到的淘宝身份码单独留一份，平台翻走也一直在；
   * 只有官方页回传新的淘宝码才覆盖，读失败不清空（免得翻个面就没了）。 */
  const K_PIN = 'xxmu_kd_pin_tb';
  let pinTb = null;
  try { pinTb = JSON.parse(getPref(K_PIN, 'null')) || null; } catch (e) { pinTb = null; }
  /* v2.22.2：取件短信聚合——所有平台的待取快递都从这里读，和官方登录态无关。 */
  let smsRows = [];
  try { smsRows = JSON.parse(getPref(K_SMS, '[]')) || []; } catch (e) { smsRows = []; }
  /* v2.22.5：单号 → 轨迹缓存 {num, courier, items:[{time,context}], ok, why, at} */
  let traceCache = null;
  try { traceCache = JSON.parse(getPref(K_TRACE, 'null')) || null; } catch (e) { traceCache = null; }
  let querying = false;
  /* v2.22.7：已取归档 [{id, plat, courier, place, code, desc, pickedAt, doneAt}]，最新在前，最多 100 条。 */
  let doneRows = [];
  try { doneRows = JSON.parse(getPref(K_DONE, '[]')) || []; } catch (e) { doneRows = []; }

  /* 一条快递的稳定指纹：优先取件码（全局唯一），否则 地点+公司+平台+描述。
   * 用于判断「已取」和去重——短信重读、官方页重读都不会认成新件。 */
  function parcelId(it) {
    if (it.code) return 'c:' + String(it.code).trim();
    return 'x:' + [it.plat || '', it.courier || '', it.place || it.title || '', it.desc || '']
      .join('|').replace(/\s+/g, '');
  }
  function isDone(it) {
    const id = parcelId(it);
    return doneRows.some(d => d.id === id);
  }
  function saveDone() {
    try { setPref(K_DONE, JSON.stringify(doneRows)); } catch (e) {}
  }
  function markDone(it) {
    const id = parcelId(it);
    if (doneRows.some(d => d.id === id)) return;   // 已经归档过，不重复
    doneRows.unshift({
      id: id, plat: it.plat || 'other', courier: it.courier || '',
      place: it.place || it.title || '', code: it.code || '', desc: it.desc || '',
      pickedAt: it.date || 0, doneAt: Date.now()
    });
    if (doneRows.length > DONE_MAX) doneRows = doneRows.slice(0, DONE_MAX);
    saveDone();
  }
  let inflight = false;                        // 单飞
  let flipping = false;                        // 翻盖中

  try { data = JSON.parse(getPref(K_CACHE, '{}')) || {}; } catch (e) { data = {}; }

  /* ================= 样式 ================= */
  const CSS = `
#tab-kd{padding-top:10px}
.kd-stack{display:flex;flex-direction:column;gap:14px}
.kd-flip{position:relative;height:270px;perspective:2200px}
.kd-half{position:absolute;left:0;width:100%;height:calc(50% - 1px)}
.kd-up{top:0}.kd-dn{bottom:0}
.kd-side{position:absolute;inset:0;overflow:hidden;
  -webkit-backface-visibility:hidden;backface-visibility:hidden;
  background:var(--surface);border:1.5px solid var(--edge);
  box-shadow:2px 2px 0 rgba(140,122,94,.40);
  padding:11px 13px;display:flex;flex-direction:column}
.kd-up .kd-side{border-bottom:0;border-radius:6px 6px 0 0;padding-bottom:4px}
.kd-dn .kd-side{border-top:0;border-radius:0 0 6px 6px;padding-top:4px;justify-content:space-between}
.kd-flap{position:absolute;left:0;top:0;width:100%;height:calc(50% - 1px);
  transform-style:preserve-3d;transform-origin:center bottom;
  transform:rotateX(calc(var(--p,0) * -180deg));z-index:5}
.kd-flap .kd-side{border-bottom:0;border-radius:6px 6px 0 0;padding-bottom:4px;
  box-shadow:0 6px 12px -8px rgba(59,50,37,.55),inset 0 -14px 18px -18px rgba(59,50,37,.45)}
.kd-flap .kd-back{border-bottom:0;border-radius:6px 6px 0 0;
  padding-top:11px;padding-bottom:4px;background:var(--paper2);transform:rotateX(180deg);
  box-shadow:inset 0 0 0 1.5px var(--edge),inset 0 10px 16px -12px rgba(59,50,37,.55)}
.kd-flap .kd-front::after{content:'';position:absolute;inset:0;pointer-events:none;
  background:linear-gradient(to bottom,rgba(59,50,37,.10),rgba(59,50,37,.66));opacity:calc(.9 * var(--p,0))}
.kd-flap .kd-back::after{content:'';position:absolute;inset:0;pointer-events:none;
  background:linear-gradient(to bottom,rgba(59,50,37,.66),rgba(59,50,37,.10));opacity:calc(.55 * (1 - var(--p,0)))}
.kd-bota,.kd-botb{position:absolute;inset:0;padding:4px 13px 11px;
  display:flex;flex-direction:column;justify-content:space-between;background:var(--surface)}
.kd-botb{z-index:1}
.kd-bota{z-index:2;opacity:calc(1 - clamp(0,calc((var(--p,0) - .499) * 1000),1))}
.kd-flap{opacity:clamp(0,calc((.62 - var(--p,0)) * 25),1)}
.kd-flip::after{content:'';position:absolute;left:10px;right:10px;top:calc(50% - 1px);
  height:2px;border-radius:1px;background:var(--edge);opacity:calc(.6 * (1 - var(--p,0)));
  z-index:6;pointer-events:none}
.kd-plat{display:flex;align-items:center;gap:7px;font-size:13.5px;font-weight:650;
  color:var(--fg);padding-bottom:7px}
.kd-plat b{font-weight:700}
.kd-plat-sub{font-size:11.5px;font-weight:500;color:var(--mute)}
.kd-swap{margin-left:auto;font-size:11.5px;color:var(--accent);font-weight:600;
  border:0;background:none;font-family:inherit;padding:2px 0}
.kd-dot{width:8px;height:8px;border-radius:2px;display:inline-block;flex:0 0 auto}
.kd-dot.kd-tb,.kd-tag.kd-tb{background:var(--red)}
.kd-dot.kd-pdd,.kd-tag.kd-pdd{background:var(--blue)}
.kd-dot.kd-jd,.kd-tag.kd-jd{background:var(--purple)}
.kd-dot.kd-dy,.kd-tag.kd-dy{background:var(--ink)}
.kd-bar{color:var(--ink);border-top:1px dashed var(--line);padding-top:9px;flex:1;
  display:flex;align-items:center;justify-content:center;min-height:58px}
.kd-bar img{max-width:100%;max-height:60px;filter:grayscale(1) contrast(1.2)}
.kd-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  font-size:26px;font-weight:700;letter-spacing:1.2px;color:var(--ink);
  text-align:center;padding:7px 0 5px;line-height:1.1;white-space:nowrap}
.kd-code.ph{font-size:15px;color:var(--mute);font-family:inherit;font-weight:500;letter-spacing:0}
.kd-meta{display:flex;justify-content:space-between;align-items:center;font-size:11.5px;
  color:var(--mute);border-top:1px dashed var(--line);padding-top:7px;gap:6px}
.kd-acts{display:flex;gap:7px;margin-top:8px}
.kd-chip{flex:1;border:1.5px solid var(--edge);background:var(--surface2);border-radius:999px;
  padding:6px 0;font-size:12px;font-weight:600;color:var(--ink);font-family:inherit}
.kd-chip.kd-get{flex:1.5;background:var(--accent);border-color:var(--accent);color:#fff}
.kd-list{padding:0;overflow:hidden}
.kd-list-head{display:flex;align-items:center;gap:8px;padding:11px 13px 9px;border-bottom:1px solid var(--line)}
.kd-list-t{font-size:14px;font-weight:650;color:var(--fg)}
.kd-list.kd-all .kd-list-t{color:var(--accent)}
.kd-list.kd-all{background:var(--surface2)}
.kd-list-n{font-size:11.5px;color:var(--mute)}
.kd-list-head .kd-chip{flex:0 0 auto;margin-left:auto;padding:4px 12px;font-size:11.5px}
.kd-item{display:flex;align-items:center;gap:9px;padding:11px 13px;border-bottom:1px dashed var(--line)}
.kd-item:last-child{border-bottom:0}
.kd-tag{flex:0 0 auto;font-size:10.5px;font-weight:700;padding:3px 7px;border-radius:3px;color:var(--oncolor)}
.kd-item-mid{flex:1;min-width:0}
.kd-item-t{font-size:13px;font-weight:600;color:var(--fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kd-item-s{font-size:11px;color:var(--mute);margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kd-item-r{flex:0 0 auto;text-align:right}
.kd-item-r b{display:block;font-size:16px;font-weight:700;color:var(--ink);
  font-family:ui-monospace,Menlo,Consolas,monospace;letter-spacing:.5px}
.kd-copy{border:0;background:none;color:var(--accent);font-size:11px;font-weight:600;padding:1px 0;font-family:inherit}
.kd-empty{padding:22px 14px;text-align:center;color:var(--mute);font-size:12px;line-height:1.7}
.kd-empty b{display:block;font-size:14px;color:var(--fg);margin-bottom:4px}
.kd-empty .btn{margin-top:10px}
/* v2.22.0：常驻卡 / 物流公司 / 在途 / 预计到达 */
.kd-pin{background:var(--surface2);border:1.5px solid var(--edge);border-radius:8px;
  padding:10px 12px;margin-bottom:12px}
.kd-pin-h{display:flex;align-items:center;gap:7px;font-size:12px;font-weight:650;color:var(--fg)}
.kd-pin-h .kd-live{margin-left:auto;font-size:10.5px;font-weight:600;color:var(--green,var(--accent))}
.kd-pin-code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:22px;font-weight:700;
  letter-spacing:1px;color:var(--ink);text-align:center;padding:8px 0 4px}
.kd-pin-code.ph{font-size:13px;font-family:inherit;font-weight:500;letter-spacing:0;color:var(--mute)}
.kd-chip.kd-go{background:var(--accent);border-color:var(--accent);color:#fff}
.kd-chip.kd-go-lg{flex:none;padding:8px 16px;font-size:13px;font-weight:700;border-radius:8px}
.kd-actbar{display:flex;gap:7px;margin-top:9px;flex-wrap:wrap}
.kd-actbar .kd-chip{flex:1;min-width:96px}
.kd-tag.kd-courier{background:var(--mute);color:var(--paper);font-weight:600}
.kd-item-s .eta{color:var(--accent);font-weight:600}
.kd-item-s .st{color:var(--fg)}
.kd-sect-t{font-size:12px;font-weight:650;color:var(--mute);margin:4px 2px -4px;display:flex;
  align-items:center;gap:6px}
.kd-sect-t::before{content:'';width:3px;height:12px;border-radius:2px;background:var(--accent)}
.kd-pdd-tip{font-size:11.5px;color:var(--mute);line-height:1.6;margin:8px 2px 0}
/* v2.22.1：待取快递「去 App 看」按钮组——官方包裹只在各 App 里登录态下才看得到 */
.kd-apps{display:flex;gap:7px;flex-wrap:wrap;padding:10px 13px 4px}
.kd-appbtn{flex:1;min-width:88px;border:1.5px solid var(--edge);background:var(--surface2);
  border-radius:8px;padding:9px 4px;font-size:12px;font-weight:650;color:var(--ink);
  font-family:inherit;display:flex;align-items:center;justify-content:center;gap:5px}
.kd-appbtn .kd-dot{width:7px;height:7px}
.kd-appbtn.kd-sms-btn{flex:0 0 100%;background:var(--accent);border-color:var(--accent);
  color:#fff;font-size:13px;padding:10px 0}
/* v2.22.4：翻盖卡下方的「一键去拼多多身份码」 */
.kd-goto{padding:9px 0 2px;text-align:center}
.kd-goto-btn{border:1.5px solid var(--accent);color:var(--accent);background:transparent;
  font-size:13px;font-weight:650;padding:9px 18px}
/* v2.22.5：查物流轨迹 */
.kd-trace .kd-bind-t{display:flex;justify-content:space-between;align-items:baseline}
.kd-trace-at{font-size:11px;font-weight:400;color:var(--muted)}
.kd-trace-btns{display:flex;gap:8px;margin-top:9px}
.kd-trace-btns .btn{flex:1;margin-top:0}
.kd-trace-divider{margin:14px 0 6px;text-align:center;font-size:11.5px;color:var(--muted);
  position:relative}
.kd-trace-divider:before,.kd-trace-divider:after{content:"";position:absolute;top:50%;
  width:22%;height:1px;background:var(--edge)}
.kd-trace-divider:before{left:0}.kd-trace-divider:after{right:0}
/* v2.22.7：已取按钮 + 历史记录 */
.kd-item-r{display:flex;flex-direction:column;align-items:flex-end;gap:5px}
.kd-done{border:1px solid var(--accent);color:var(--accent);background:transparent;
  font-size:11px;padding:3px 9px;white-space:nowrap}
.kd-done-row .kd-item-t{font-size:13px;color:var(--muted)}
.kd-undone{border:1px solid var(--edge);color:var(--muted);background:transparent;
  font-size:11px;padding:4px 9px;white-space:nowrap}
.kd-done-card{margin-top:2px}
.kd-trace-why{margin-top:9px;font-size:12.5px;color:var(--warn, #b0562a);line-height:1.55}
.kd-trace-row{display:flex;gap:9px;padding:7px 0;border-top:1px dashed var(--edge);
  font-size:12.5px;line-height:1.5;align-items:flex-start}
.kd-trace-row:first-of-type{border-top:0}
.kd-trace-t{flex:0 0 62px;color:var(--muted);font-variant-numeric:tabular-nums;font-size:11.5px;padding-top:1px}
.kd-trace-c{flex:1 1 auto;color:var(--ink);word-break:break-word}
.kd-trace-new .kd-trace-c{font-weight:650;color:var(--accent)}
.kd-apps-tip{font-size:11px;color:var(--mute);line-height:1.6;padding:0 13px 11px;
  border-bottom:1px dashed var(--line)}
.kd-bind-t{font-size:14px;font-weight:650;margin-bottom:6px;color:var(--fg)}
.kd-bind .fr-input{margin-top:4px}
.kd-bind .btn{margin-top:9px}
/* v2.22.4：顶栏三个图标钮（快递 / 设置 / 我的）统一成同款方框，避免圆钮混在中间显乱 */
.me-btn{flex:0 0 auto;width:auto;height:auto;border-radius:8px;border:1.5px solid var(--edge);
  background:var(--paper2);display:flex;align-items:center;justify-content:center;
  color:var(--ink);padding:7px 9px;margin-left:1px}
.me-btn svg{width:16px;height:16px}
header:not([data-page="kb"]) .me-btn{display:flex!important}
main{position:relative}
#tab-me.rip{display:block;position:absolute;inset:0;z-index:8;background:var(--paper);overflow:auto;
  -webkit-clip-path:circle(var(--rr,140%) at var(--rx,352px) var(--ry,44px));
  clip-path:circle(var(--rr,140%) at var(--rx,352px) var(--ry,44px))}
.rip-veil{position:absolute;inset:0;z-index:7;background:var(--paper);
  opacity:calc(.55 * (1 - var(--rp,1)));pointer-events:none}
`;

  function injectCss() {
    if (document.getElementById('kdCss')) return;
    const st = document.createElement('style');
    st.id = 'kdCss';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  /* ================= 伪条码（无官方条码时占位；真数据用官方 img） ================= */
  function barcode(seed, w, h) {
    let s = seed >>> 0, x = 0, body = '';
    const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
    while (x < w) {
      const bw = 1 + Math.round(rnd() * 3);
      if (rnd() > 0.40) body += '<rect x="' + x + '" y="0" width="' + bw + '" height="' + h + '"/>';
      x += bw + 1 + Math.round(rnd() * 2);
    }
    return '<svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" style="width:100%;height:' + h + 'px;display:block"><g fill="currentColor">' + body + '</g></svg>';
  }

  /* ================= 内容片段 ================= */
  function d(k) { return data[k] || {}; }

  function topFace(k, flip) {
    const p = PLAT[k], dd = d(k);
    const bar = dd.barcode
      ? '<img src="' + esc(dd.barcode) + '" alt="身份码条码">'
      : barcode(k === 'tb' ? 20261207 : k === 'pdd' ? 73105548 : 13790261, 344, 58);
    return '<div class="kd-plat"><span class="kd-dot ' + p.dot + '"></span><b>' + p.name +
      '</b><span class="kd-plat-sub">身份码</span>' +
      '<button class="kd-swap" data-kd-swap="' + esc(p.other) + '">' + PLAT[p.other].name + ' ›</button></div>' +
      '<div class="kd-bar">' + bar + '</div>';
  }
  function botFace(k) {
    const dd = d(k);
    const code = dd.code ? esc(dd.code) : '点「获取身份码」读取';
    const ph = dd.code ? '' : ' ph';
    /* v2.22.0：拼多多主按钮就是「打开拼多多看身份码」——一点直接切官方 App 身份码页。
     * H5 读码通道留着，但降成次要按钮（用户点「获取身份码」仍会试，读不到就明确指去 App）。 */
    const acts = k === 'pdd'
      ? '<div class="kd-acts"><button class="kd-chip kd-get kd-go" data-kd-app>打开拼多多 · 看身份码</button>' +
        '<button class="kd-chip" data-kd-refresh>试着从网页读</button></div>' +
        '<div class="kd-pdd-tip">网页登录会顶掉手机 App 登录，点上面的主按钮最稳。</div>'
      : '<div class="kd-acts"><button class="kd-chip kd-get" data-kd-refresh>获取身份码</button>' +
        '<button class="kd-chip" data-kd-light>提亮</button>' +
        '<button class="kd-chip" data-kd-zoom>放大</button></div>';
    return '<div class="kd-code' + ph + '">' + code + '</div>' +
      '<div class="kd-meta"><span>' + esc(dd.phone || getPref(K_PHONE, '未绑定') || '未绑定') + '</span>' +
      '<span>' + esc(dd.updated ? hhmm(dd.updated) + ' 更新' : '官方页读取') + '</span></div>' + acts;
  }
  function flipHTML(k, p) {
    return '<div class="kd-flip" id="kdFlip" style="--p:' + (p || 0) + '">' +
      '<div class="kd-half kd-up"><div class="kd-side">' + topFace(k) + '</div></div>' +
      '<div class="kd-half kd-dn"><div class="kd-side">' +
      '<div class="kd-bota">' + botFace(k) + '</div>' +
      '<div class="kd-botb">' + botFace(k) + '</div>' +
      '</div></div>' +
      '<div class="kd-flap"><div class="kd-side kd-front">' + topFace(k) + '</div>' +
      '<div class="kd-side kd-back"></div></div></div>';
  }
  /* v2.22.0：淘宝常驻卡——读到的淘宝身份码一直摆在这里，翻到拼多多/京东也不消失。 */
  function pinHTML() {
    const pin = (pinTb && (pinTb.code || pinTb.barcode)) ? pinTb : null;
    const code = pin && pin.code ? esc(pin.code) : '翻到淘宝身份码，点「获取身份码」读一次，就会常驻在这里';
    const ph = pin && pin.code ? '' : ' ph';
    const bar = pin && pin.barcode ? '<img src="' + esc(pin.barcode) + '" alt="淘宝身份码条码">' : '';
    return '<div class="kd-pin"><div class="kd-pin-h"><span class="kd-dot kd-tb"></span>' +
      '<b>淘宝身份码 · 常驻</b><span class="kd-live">' +
      (pin ? (pin.updated ? '更新于 ' + hhmm(pin.updated) : '已读取') : '未读取') + '</span></div>' +
      (bar ? '<div class="kd-bar" style="min-height:48px">' + bar + '</div>' : '') +
      '<div class="kd-pin-code' + ph + '">' + code + '</div>' +
      '<div class="kd-actbar">' +
      '<button class="kd-chip kd-go" data-kd-go="tb">读淘宝身份码</button>' +
      '<button class="kd-chip" data-kd-copy="' + esc(pin && pin.code ? pin.code : '') + '">复制</button>' +
      '</div></div>';
  }

  /* scope: 'cur' = 当前身份码平台那一份；'all' = 全部平台汇总（待取 + 在途）。 */
  function listHTML(scope) {
    const isAll = (scope === 'all');
    const keys = isAll ? ALL_KEYS : [(PLAT[scope] ? scope : cur)];
    const k0 = keys[0];
    const title = isAll ? '全部平台 · 快递汇总' : '快递 · ' + PLAT[k0].name;
    let pending = [], transit = [];
    /* v2.22.7：已归档（点了「已取」）的不再出现在待取/在途里。 */
    keys.forEach(k => (d(k).parcels || []).forEach(it => {
      const row = Object.assign({ plat: k }, it);
      if (isDone(row)) return;
      (row.status === 'transit' ? transit : pending).push(row);
    }));
    /* v2.22.2：取件短信聚合——平台为空(纯快递公司短信)归到通用，用公司名当标题。
     * 同一取件码若官方页已读到，就不再重复列（按 code 去重）。 */
    if (isAll) {
      const seen = {};
      pending.concat(transit).forEach(function (r) { if (r.code) seen[String(r.code)] = 1; });
      smsRows.forEach(function (s) {
        if (!s) return;
        const row = {
          plat: s.plat || 'other', courier: s.courier || '',
          place: s.place || s.courier || '取件短信', desc: '来自取件短信',
          code: s.code || '', status: 'pickup', fromSms: true, date: s.date
        };
        if (row.code && seen[row.code]) return;
        if (isDone(row)) return;
        if (row.code) seen[row.code] = 1;
        pending.push(row);
      });
    }
    const head = '<div class="kd-list-head"><span class="kd-list-t">' + esc(title) + '</span>' +
      '<span class="kd-list-n">' + pending.length + ' 件待取 · ' + transit.length + ' 件在途</span>' +
      (isAll ? '<button class="kd-chip" data-kd-refresh-all>刷新当前</button>' : '<button class="kd-chip" data-kd-refresh>刷新</button>') + '</div>';
    /* v2.22.1：官方待取包裹只在各 App 登录态下才渲染，H5 网页读不到还会顶号。
     * 所以汇总卡顶部放「去各 App 看待取快递」——一点直达官方 App，真实包裹当场可见。 */
    const appBtns = '<div class="kd-apps">' +
      '<button class="kd-appbtn kd-sms-btn" data-kd-read-sms>读本机取件短信</button>' +
      ['tb', 'pdd', 'jd'].map(function (k) {
        return '<button class="kd-appbtn" data-kd-app-parcels="' + k + '">' +
          '<span class="kd-dot ' + PLAT[k].dot + '"></span>' + PLAT[k].name + '待取</button>';
      }).join('') + '</div>' +
      '<div class="kd-apps-tip">查待取快递，最省事的是「读本机取件短信」——快递到驿站/柜子发的短信里有取件码、驿站、快递公司，一次认出所有平台，不用登录。下面三个按钮是去各自 App 直接看待取包裹。</div>';
    function rowsOf(list) {
      return list.map(it => {
        const P = PLAT[it.plat] || { dot: 'kd-dy', name: '快递公司' };
        return '<div class="kd-item" data-kd-id="' + esc(parcelId(it)) + '"><span class="kd-tag ' + P.dot + '">' +
        esc(P.name) + '</span>' +
        (it.courier ? '<span class="kd-tag kd-courier">' + esc(it.courier) + '</span>' : '') +
        '<div class="kd-item-mid"><div class="kd-item-t">' +
        esc(it.place || it.title || P.name + '包裹') + '</div><div class="kd-item-s">' +
        (it.status === 'transit' && it.eta ? '<span class="eta">预计 ' + esc(it.eta) + ' 送达</span> ' : '') +
        (it.status === 'transit' ? '<span class="st">运输中</span> ' : '') +
        esc(it.desc || '') + '</div></div><div class="kd-item-r">' +
        (it.code ? '<b>' + esc(it.code) + '</b><button class="kd-copy" data-kd-copy="' + esc(it.code) + '">复制</button>' : '') +
        '<button class="kd-done" data-kd-done="' + esc(parcelId(it)) + '">已取</button>' +
        '</div></div>';
      }).join('');
    }
    let body = appBtns;
    /* v2.22.7：把当前可见条目按 id 存索引，「已取」点击时据此取回原文归档。 */
    visibleRows = {};
    pending.concat(transit).forEach(function (r) { visibleRows[parcelId(r)] = r; });
    if (!pending.length && !transit.length) {
      body += '<div class="kd-empty"><b>' + (isAll ? '本机还没读到取件码' : '这个平台还没读到取件码') + '</b>' +
        '网页读码会顶掉手机 App 的登录、而且身份码页不列包裹。请点上面按钮去对应 App 看待取快递；' +
        '在 App 里看到的取件码，可用下面的「从官方页读取身份码」补录进这张卡。' +
        '<br>号码只存在这台手机上，不上传。</div>';
    } else {
      if (pending.length) body += '<div class="kd-sect-t">待取包裹 · ' + pending.length + ' 件</div>' + rowsOf(pending);
      if (transit.length) body += '<div class="kd-sect-t">在途 · 未送达 · ' + transit.length + ' 件</div>' + rowsOf(transit);
    }
    return '<div class="card kd-list' + (isAll ? ' kd-all' : '') + '">' + head + body + '</div>';
  }
  function bindHTML() {
    const ph = getPref(K_PHONE, '');
    return '<div class="card kd-bind"><div class="kd-bind-t">收件手机号</div>' +
      '<p class="hint left tight">淘宝、拼多多、京东用同一个号码也能一起认。号码只存在这台手机上，不上传。</p>' +
      '<input class="fr-input" id="kdPhone" type="tel" inputmode="numeric" maxlength="11" placeholder="收件手机号" value="' + esc(ph) + '">' +
      '<button class="btn" data-kd-savephone>保存手机号</button>' +
      '<button class="btn ghost" data-kd-refresh>从官方页读取身份码</button></div>';
  }

  /* v2.22.5：按快递单号查实时物流轨迹（快递100 公开接口，无需 Key）。
   * 取件短信里通常只有「尾号」，查不了轨迹，所以这里要用户粘一次完整单号；
   * 查过就记进 K_TRACE，之后每次进快递页自动刷新，实现"实时显示"。 */
  function traceHTML() {
    const ph = getPref(K_PHONE, '');
    const t = traceData();
    const rows = t.items || [];
    let list = '';
    if (rows.length) {
      list = '<div class="kd-sect-t">已查轨迹 · ' + esc(t.courier || t.num) + '</div>' +
        rows.map(function (it, i) {
          return '<div class="kd-trace-row' + (i === 0 ? ' kd-trace-new' : '') + '">' +
            '<span class="kd-trace-t">' + esc((it.time || '').slice(5, 16)) + '</span>' +
            '<span class="kd-trace-c">' + esc(it.context || '') + '</span></div>';
        }).join('');
    }
    const msg = t.why ? '<div class="kd-trace-why">' + esc(t.why) + '</div>' : '';
    return '<div class="card kd-bind kd-trace">' +
      '<div class="kd-bind-t">手机号查快递 · 一次看全部' +
      (t.at ? '<span class="kd-trace-at">' + esc(hhmm(t.at)) + ' 更新</span>' : '') + '</div>' +
      '<p class="hint left tight">想用手机号查待取包裹？快递100 没有免验证码的「输手机号列出全部待取件」接口（隐私限制，拼多多能查是因为它只查自家订单、且把取件码锁在自家 App 里）。下面按钮打开官方查件页，输手机号、收一条短信验证码登录后，能看到这个号码名下的待取包裹。登录状态会记住。</p>' +
      '<input class="fr-input" id="kdPhone2" type="tel" inputmode="numeric" maxlength="11" placeholder="收件手机号（用于官方页登录）" value="' + esc(ph) + '">' +
      '<div class="kd-trace-btns"><button class="btn" data-kd-phone-query>去查我的快递</button></div>' +
      '<div class="kd-trace-divider">或 · 按单号查单件轨迹</div>' +
      '<input class="fr-input" id="kdNum" type="text" placeholder="粘贴快递单号（如 YT4485219087115）" value="' + esc(t.num || '') + '">' +
      '<div class="kd-trace-btns">' +
      '<button class="btn ghost" data-kd-query>查单号</button>' +
      (t.num ? '<button class="btn ghost" data-kd-query-clear>清除</button>' : '') +
      '</div>' + msg + list + '</div>';
  }

  /* v2.22.7：已取历史——最多 100 条，超出自动淘汰（markDone 里已做）。 */
  function doneHTML() {
    if (!doneRows.length) return '';
    const rows = doneRows.map(function (d, i) {
      const P = PLAT[d.plat] || { dot: 'kd-dy', name: '快递公司' };
      return '<div class="kd-item kd-done-row"><span class="kd-tag ' + P.dot + '">' + esc(P.name) + '</span>' +
        (d.courier ? '<span class="kd-tag kd-courier">' + esc(d.courier) + '</span>' : '') +
        '<div class="kd-item-mid"><div class="kd-item-t">' + esc(d.place || d.code || '已取快递') + '</div>' +
        '<div class="kd-item-s">' + (d.code ? esc(d.code) + ' · ' : '') +
        '取于 ' + esc(hhmm(d.doneAt)) + (d.desc ? ' · ' + esc(d.desc) : '') + '</div></div>' +
        '<button class="kd-undone" data-kd-undone="' + i + '" title="恢复为待取">恢复</button></div>';
    }).join('');
    return '<div class="card kd-done-card"><div class="kd-list-head"><span class="kd-list-t">已取历史 · ' +
      doneRows.length + '/' + DONE_MAX + '</span>' +
      '<button class="kd-chip" data-kd-done-clear>清空</button></div>' + rows + '</div>';
  }

  /* ================= 渲染 ================= */
  /* v2.22.0：注入脚本可能回传结构化对象，也可能是官方页的整行文字。
   * 统一成 {place,desc,code,courier,status,eta}；从文字里认物流公司、在途、预计到达。 */
  function courierOf(s) {
    const t = String(s == null ? '' : s);
    const u = t.toUpperCase();
    for (let i = 0; i < COURIERS.length; i++) {
      if (u.indexOf(COURIERS[i][0].toUpperCase()) >= 0) return COURIERS[i][1];
    }
    return '';
  }
  function etaOf(s) {
    const t = String(s == null ? '' : s).replace(/\s+/g, '');
    let m = t.match(/预计((?:今天|明天|后天|\d{1,2}月\d{1,2}日|\d{1,2}[-\/]\d{1,2})(?:[上午下午]*\d{1,2}[:：]\d{2})?(?:前|送达|到达|到达时间)?)/);
    if (m) return m[1].replace(/前|送达|到达|到达时间$/, '');
    m = t.match(/(\d{1,2}月\d{1,2}日)(?:前|送达|到达)/);
    return m ? m[1] : '';
  }
  function normalizeParcels(list) {
    return (list || []).map(function (x) {
      if (x && typeof x === 'object') {
        const o = Object.assign({}, x);
        if (!o.courier) o.courier = courierOf((o.place || '') + ' ' + (o.desc || '') + ' ' + (o.title || ''));
        if (!o.eta) o.eta = etaOf((o.desc || '') + ' ' + (o.place || ''));
        if (o.status !== 'transit' && /运输中|派送中|已揽收|已发货|在路上|待发货/.test((o.desc || '') + (o.status || ''))) o.status = 'transit';
        return o;
      }
      const s = String(x == null ? '' : x).replace(/\s+/g, ' ').trim();
      // 取件码常见形如 7-2-3312 / 3-14-02 / 8821 / CS20332488535648960A
      const m = s.match(/([A-Za-z0-9]{1,4}(?:-[A-Za-z0-9]{1,6}){1,4}|[A-Za-z]{2}\d{10,})|(\b\d{4,6}\b)/);
      const code = m ? (m[1] || m[2] || '') : '';
      let place = s, desc = '';
      if (m) {
        place = s.slice(0, m.index).trim();
        desc = s.slice(m.index + m[0].length).trim();
      }
      const cut = place.indexOf('今天') >= 0 ? place.indexOf('今天')
        : place.indexOf('昨天') >= 0 ? place.indexOf('昨天') : -1;
      if (cut > 0) { desc = place.slice(cut).trim() + (desc ? ' ' + desc : ''); place = place.slice(0, cut).trim(); }
      const status = /运输中|派送中|已揽收|已发货|在路上|待发货/.test(s) ? 'transit' : 'pickup';
      return { place: place || '待取包裹', desc: desc, code: code,
        courier: courierOf(s), eta: etaOf(s), status: status };
    });
  }

  function render() {
    const sec = document.getElementById('tab-kd');
    if (!sec) return;
    /* v2.22.4：按孤汩要求撤掉「淘宝身份码常驻卡」——默认就显示淘宝身份码，
     * 旁边给一个显眼的「一键去拼多多身份码」，其余仍走翻页切换（flipTo）。 */
    const other = (cur === 'pdd') ? 'tb' : 'pdd';
    const goto = '<div class="kd-goto"><button class="kd-chip kd-goto-btn" data-kd-swap="' + other + '">' +
      (other === 'pdd' ? '一键去拼多多身份码 ›' : '回淘宝身份码 ›') + '</button></div>';
    sec.innerHTML = '<div class="kd-stack">' + flipHTML(cur, 0) + goto +
      listHTML('all') + doneHTML() + traceHTML() + bindHTML() + '</div>';
  }

  /* ================= 翻盖动画 ================= */
  function buildFlipDOM(from, to, el) {
    el.innerHTML =
      '<div class="kd-half kd-up"><div class="kd-side">' + topFace(to) + '</div></div>' +
      '<div class="kd-half kd-dn"><div class="kd-side">' +
      '<div class="kd-bota">' + botFace(from) + '</div>' +
      '<div class="kd-botb">' + botFace(to) + '</div>' +
      '</div></div>' +
      '<div class="kd-flap"><div class="kd-side kd-front">' + topFace(from) + '</div>' +
      '<div class="kd-side kd-back"></div></div>';
  }
  function flipTo(target) {
    if (!PLAT[target] || flipping || target === cur) return;
    const from = cur, el = document.getElementById('kdFlip');
    if (!el || typeof requestAnimationFrame !== 'function') { cur = target; setPref(K_PLAT, cur); render(); return; }
    flipping = true;
    buildFlipDOM(from, target, el);
    const t0 = performance.now(), DUR = 620;
    (function step(now) {
      let p = (now - t0) / DUR;
      if (p > 1) p = 1;
      const e = p < .5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;  // ease-in-out
      el.style.setProperty('--p', e);
      if (p < 1) requestAnimationFrame(step);
      else { cur = target; flipping = false; setPref(K_PLAT, cur); render(); }
    })(t0);
  }

  /* ================= 取件短信聚合 ================= */
  function readSms() {
    if (!hasHost() || typeof Host.readPickupSms !== 'function') {
      tip('读取件短信要在 App 里才能用。\n\n浏览器预览没有读短信的桥。');
      return;
    }
    toast('正在读取本机取件短信…');
    let raw;
    try { raw = Host.readPickupSms(); }
    catch (e) { tip('读短信失败\n\n' + (e && e.message ? e.message : e)); return; }
    let r;
    try { r = typeof raw === 'string' ? JSON.parse(raw) : raw; }
    catch (e) { tip('读短信结果解析失败'); return; }
    if (r && r.needPerm) return;   // 权限弹窗已弹，等 __onPickupSms 回调
    applySmsResult(r);
  }
  function applySmsResult(r) {
    if (r && r.error) { tip('读短信出错\n\n' + r.error); return; }
    const items = (r && r.items) || [];
    smsRows = items;
    setPref(K_SMS, JSON.stringify(smsRows));
    render();
    toast(items.length ? ('认出 ' + items.length + ' 条取件短信') : '最近 30 天没有读到取件短信');
  }
  /* Android 权限回调入口 */
  window.__onPickupSms = function (json) {
    let r;
    try { r = typeof json === 'string' ? JSON.parse(json) : json; }
    catch (e) { tip('读短信结果解析失败'); return; }
    if (r && r.needPerm) { tip('没给读短信权限，认不出取件快递。\n\n在系统设置里允许河医大助手读取短信，再点一次「读本机取件短信」。'); return; }
    applySmsResult(r);
  };

  /* ================= 按单号查物流（快递100） ================= */
  function traceData() {
    if (traceCache && typeof traceCache === 'object') return traceCache;
    return { num: '', items: [], ok: false, why: '', at: 0 };
  }
  function saveTrace(t) {
    traceCache = t;
    try { setPref(K_TRACE, JSON.stringify(t)); } catch (e) {}
  }
  function queryTrace(num, phone) {
    const n = String(num || '').trim();
    if (!n) { tip('先粘贴快递单号再查。\n\n单号在各平台的订单详情里能复制，也可以从取件短信里找完整那串。'); return; }
    if (!hasHost() || typeof Host.queryExpress !== 'function') {
      tip('查物流要在 App 里才能用。\n\n浏览器预览没有网络桥。');
      return;
    }
    if (querying) return;
    querying = true;
    const prev = traceData();
    saveTrace({ num: n, courier: prev.num === n ? prev.courier : '',
      items: prev.num === n ? prev.items : [], ok: prev.num === n ? prev.ok : false,
      why: '', at: prev.num === n ? prev.at : 0 });
    render();
    toast('正在查物流…');
    try {
      Host.queryExpress('kd', n, '', phone || getPref(K_PHONE, ''));
    } catch (e) {
      querying = false;
      tip('查询失败\n\n' + (e && e.message ? e.message : e));
    }
  }
  /* Android 侧查完回调：payload 是 {ok,state,com,lines} 或 {ok:false,why} */
  window.__onKdTrace = function (key, payload) {
    querying = false;
    let r = payload;
    if (typeof r === 'string') { try { r = JSON.parse(r); } catch (e) { r = null; } }
    if (!r) { tip('查询结果解析失败'); render(); return; }
    const prev = traceData();
    if (r.ok) {
      saveTrace({ num: prev.num, courier: r.com || '', items: r.lines || [],
        ok: true, why: '', at: Date.now(), state: r.state });
      render();
      toast('已更新物流轨迹');
    } else {
      saveTrace({ num: prev.num, courier: prev.courier, items: prev.items || [],
        ok: false, why: r.why || '没查到', at: prev.at || 0 });
      render();
    }
  };

  /* ================= 数据刷新 ================= */
  function refresh(force) {
    if (inflight) { if (force) toast('正在读取，等这一下跑完'); return; }
    const at = parseInt(getPref(K_AT, '0'), 10) || 0;
    if (!force && Date.now() - at < MIN_INTERVAL) { render(); return; }
    if (!hasHost() || typeof Host.openKdFor !== 'function') {
      tip('要在 App 里才能从官方身份码页读取。\n\n浏览器预览没有 WebView 桥，只能看已存的数据。');
      return;
    }
    const p = PLAT[cur];
    inflight = true;
    toast('正在打开' + p.name + '官方身份码页…');
    try { Host.openKdFor(p.url, p.name + ' · 身份码', p.mode, '__onKdDone'); }
    catch (e) { inflight = false; tip('打开官方页失败\n\n' + (e && e.message ? e.message : e)); }
  }

  /* Android 回传入口：window.__onKdDone(json) */
  window.__onKdDone = function (json) {
    inflight = false;
    let r;
    try { r = typeof json === 'string' ? JSON.parse(json) : json; } catch (e) { tip('身份码数据解析失败'); return; }
    /* v2.19.5：桥可能传两层编码（对象 → 字符串 → 字符串）。若解析出来仍是
     * 字符串，再解一次；否则 r.ok / r.diag 全是 undefined，会伪装成「官方页
     * 没读到身份码」且诊断段全空——v2.19.0~2.19.4 的假报障就是这么来的。 */
    for (let k = 0; k < 2 && typeof r === 'string'; k++) {
      try { r = JSON.parse(r); } catch (e) { break; }
    }
    if (!r || !r.ok) {
      const why = r && r.error ? r.error : (r && r.err ? r.err : '官方页没读到身份码');
      /* v2.19.3：把真机诊断摘要拼进弹窗，方便截图反馈真实页面结构。
       * 诊断字段来自注入脚本 diag() 与 WebView 拦下的 deeplink。 */
      let diagTxt = '';
      if (r && r.scheme_blocked) diagTxt += '\n【拦下的跳转】' + r.scheme_blocked;
      /* v2.19.7：页面加载轨迹。真机「三个界面反复循环跳」时，这一串地址
       * 会直接暴露是谁在跳（页面自己 reload / 我们 loadUrl / 站内重定向）。 */
      if (r && r.nav) diagTxt += '\n【加载轨迹】' + String(r.nav).slice(-320);
      if (r && r.diag) {
        const g = r.diag;
        if (g.u) diagTxt += '\n【当前页】' + String(g.u).slice(0, 90);
        if (g.title) diagTxt += '\n【标题】' + g.title;
        if (g.code) diagTxt += '\n【识别到码号】' + g.code;
        if (g.iframes && g.iframes.length) {
          diagTxt += '\n【iframe ' + g.iframes.length + '】';
          for (let i = 0; i < Math.min(3, g.iframes.length); i++)
            diagTxt += '\n  #' + i + ' 同源=' + (g.iframes[i].same ? '是' : '否') + ' src=' + String(g.iframes[i].src || '').slice(0, 60);
        } else diagTxt += '\n【iframe】无';
        if (g.imgs && g.imgs.length) diagTxt += '\n【图片 ' + g.imgs.length + '】' + g.imgs.slice(0, 6).map(x => x.w + 'px' + (x.vis ? '可见' : '')).join('、');
        if (g.nodes && g.nodes.length) diagTxt += '\n【相关节点 ' + g.nodes.length + '】' + g.nodes.slice(0, 4).map(x => x.c.slice(0, 22)).join('、');
        if (g.body) diagTxt += '\n【正文】' + String(g.body).replace(/\s+/g, ' ').slice(0, 120);
      }
      if (r && r.need_bind) {
        /* v2.19.6：拼多多 /mdkd/package 会先弹「绑定手机号」白框，
         * 没绑手机号就不发身份码。这不是我们读错了，得让用户知道该干什么。 */
        tip('官方页要你先绑定手机号\n\n'
          + '在那个页面的「绑定手机号」框里填手机号 → 点「获取验证码」→ 填收到的验证码 → 点「验证并绑定」。\n'
          + '绑完之后身份码就会出来，再点下面的「刷新」就能读到。' + diagTxt);
      } else if (r && r.pending) {
        /* v2.19.6：页面上写着「身份码生成中」——这时会有一张占位条码图，
         * 不能把它当真码回传，等它生成完再读。 */
        tip('官方页正在生成身份码\n\n'
          + '页面显示「身份码生成中」，通常几秒就好。等一下再点「刷新」。' + diagTxt);
      } else if (r && r.on_login) {
        /* v2.20.4：真机登录页只有「打开拼多多APP」+「手机登录」两个按钮，没有扫码
         * （扫码入口受灰度控制，该账号没开）。而且短信验证码登录会被拼多多判成
         * 「其他设备登录」顶掉手机 App 的登录态。所以正路是跳到拼多多 App 看码。 */
        tip('拼多多要看身份码\n\n'
          + '这个登录页没有扫码入口，用短信验证码登录还会顶掉你手机上拼多多的登录。\n'
          + '最稳的办法：点身份码卡上的主按钮「打开拼多多 · 看身份码」——直接进拼多多 App 看当前码，当场亮给驿站扫，不顶号。' + diagTxt);
      } else if (r && r.login_loop) {
        /* v2.20.0：把「拉回身份码页」的次数上限用完了还没拿到码。
         * 注意——v2.19.9 那个「转成带返回地址的官方登录页」的动作已经删掉了：
         * 实测 login.html / native_login.html / index.html 的响应头会下发三条
         * 清登录态的 Set-Cookie（PDDAccessToken= / pdd_user_id= / pdd_user_uin=，
         * Expires 1970），跳过去一次就等于把刚登录的 Cookie 删一次，
         * 这才是「登录完又弹回登录页」的机制级病根。
         * v2.20.1：这一支现在只在「已登录成功过、页面却停在登录页」时才可能触发。 */
        tip('拼多多没读到身份码\n\n'
          + '在 App 里登录过、又一直读不到，多半是动态签名过不了。\n'
          + '直接点身份码卡上的主按钮「打开拼多多 · 看身份码」最稳：打开拼多多 App 的身份码页，当场亮码给驿站扫。' + diagTxt);
      } else if (r && r.stuck) {
        /* v2.20.0：拼多多的 native_login.html 会 302 到 portal.html ——
         * 那是「正在跳转...」的 App 唤起门户页，页面在等 pinduoduo:// 交给系统。
         * 我们拦掉 scheme 之后它会永远等在那儿，所以注入脚本一判到就拉回身份码页。 */
        tip('官方页卡在「正在跳转...」\n\n'
          + '那一页是拼多多用来唤起 App 的过渡页，在网页里永远跳不完。\n'
          + '已经自动帮你拉回身份码页了。要是还卡住，点主按钮「打开拼多多 · 看身份码」直接去拼多多 App 看码最稳。' + diagTxt);
      } else if (r && r.login_required) {
        tip('官方页还在登录界面\n\n先在这个页面登录' + (r.plat ? PLAT[r.plat].name : '') + '，再点下面的刷新。' + diagTxt);
      } else {
        tip('没读到身份码\n\n' + why + '\n\n可以点「刷新」再试一次，或到官方页确认已登录。' + diagTxt);
      }
      render();
      return;
    }
    const mode = r.mode || 'cainiao';
    const key = mode === 'pdd' ? 'pdd' : mode === 'jd' ? 'jd' : mode === 'douyin' ? 'dy' : 'tb';
    data[key] = {
      code: r.code || '', barcode: r.barcode || '', phone: r.phone || '',
      updated: r.updated || hhmm(''), parcels: normalizeParcels(r.parcels)
    };
    if (r.phone) setPref(K_PHONE, String(r.phone).replace(/\*/g, '').slice(0, 11) === r.phone ? r.phone : getPref(K_PHONE, ''));
    /* v2.22.0：淘宝身份码单独常驻一份，翻平台/读失败都不清掉。 */
    if (key === 'tb' && (data.tb.code || data.tb.barcode)) {
      pinTb = { code: data.tb.code, barcode: data.tb.barcode, phone: data.tb.phone, updated: data.tb.updated };
      setPref(K_PIN, JSON.stringify(pinTb));
    }
    setPref(K_CACHE, JSON.stringify(data));
    setPref(K_AT, String(Date.now()));
    if (mode === 'douyin') toast('抖音没有稳定的官方身份码页，已打开官方订单页');
    else toast((PLAT[key].name || '平台') + '身份码已更新');
    render();
  };

  /* ================= 复制 / 提亮 / 放大 ================= */
  function copyCode(code) {
    if (!code) return;
    if (hasHost() && Host.clip) { Host.clip(code); toast('已复制 ' + code); }
    else {
      try { navigator.clipboard.writeText(code); toast('已复制 ' + code); }
      catch (e) { tip('长按下面的内容手动复制：\n\n' + code); }
    }
  }
  function toggleLight(el) {
    const bar = el.closest('.kd-flip');
    if (!bar) return;
    bar.style.filter = bar.style.filter ? '' : 'brightness(1.35) contrast(1.25)';
  }
  function zoomCard() {
    const sec = document.getElementById('tab-kd');
    if (!sec) return;
    const flip = document.getElementById('kdFlip');
    if (!flip) return;
    const on = flip.style.transform.indexOf('scale') >= 0;
    flip.style.transform = on ? '' : 'scale(1.06)';
    flip.style.transition = 'transform .2s';
  }

  /* ================= 涟漪进入「我的」 ================= */
  function rippleToMe(btn) {
    const me = document.getElementById('tab-me');
    const main = $('main');
    if (!me || !main || typeof requestAnimationFrame !== 'function') {
      if (typeof switchTab === 'function') switchTab('me');
      return;
    }
    const r = btn.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const w = window.innerWidth, h = main.clientHeight || window.innerHeight;
    const maxR = Math.sqrt(Math.pow(Math.max(cx, w - cx), 2) + Math.pow(Math.max(cy, h - cy), 2));
    if (typeof switchTab === 'function') switchTab('me');
    me.classList.add('rip');
    me.style.setProperty('--rx', cx + 'px');
    me.style.setProperty('--ry', cy + 'px');
    const veil = document.createElement('div');
    veil.className = 'rip-veil';
    main.appendChild(veil);
    const t0 = performance.now(), DUR = 420;
    (function step(now) {
      let p = (now - t0) / DUR; if (p > 1) p = 1;
      me.style.setProperty('--rr', (maxR * p) + 'px');
      me.style.setProperty('--rp', p);
      veil.style.setProperty('--rp', p);
      if (p < 1) requestAnimationFrame(step);
      else { me.classList.remove('rip'); veil.remove(); }
    })(t0);
  }

  /* ================= 事件（委托，绑一次） ================= */
  function bindEvents() {
    const nav = document.getElementById('tabs');
    if (nav && !nav.dataset.kdBound) {
      nav.dataset.kdBound = '1';
      // 「我的」那格已被换成快递，另给顶栏圆钮绑涟漪
    }
    document.addEventListener('click', function (e) {
      const t = e.target;
      if (!t || !t.closest) return;
      const swap = t.closest('[data-kd-swap]');
      if (swap) { flipTo(swap.getAttribute('data-kd-swap')); return; }
      const go = t.closest('[data-kd-go]');
      if (go) {
        const target = go.getAttribute('data-kd-go');
        if (PLAT[target] && target !== cur) flipTo(target);
        refresh(true);
        return;
      }
      if (t.closest('[data-kd-refresh-all]')) { refresh(true); return; }
      if (t.closest('[data-kd-refresh]')) { refresh(true); return; }
      if (t.closest('[data-kd-read-sms]')) { readSms(); return; }
      /* v2.22.7：已取归档 / 恢复 / 清空 */
      const doneBtn = t.closest('[data-kd-done]');
      if (doneBtn) {
        const id = doneBtn.getAttribute('data-kd-done');
        const row = visibleRows[id];
        if (row) { markDone(row); render(); toast('已归档，可在「已取历史」查看或恢复'); }
        return;
      }
      const undoneBtn = t.closest('[data-kd-undone]');
      if (undoneBtn) {
        const i = parseInt(undoneBtn.getAttribute('data-kd-undone'), 10);
        if (!isNaN(i) && doneRows[i]) {
          doneRows.splice(i, 1); saveDone(); render(); toast('已恢复到待取');
        }
        return;
      }
      if (t.closest('[data-kd-done-clear]')) {
        if (!window.confirm('清空全部已取历史？此操作不可恢复。')) return;
        doneRows = []; saveDone(); render(); toast('已取历史已清空');
        return;
      }
      if (t.closest('[data-kd-phone-query]')) {
        const el = document.getElementById('kdPhone2');
        const num = el ? String(el.value || '').replace(/\D/g, '') : '';
        if (!/^1\d{10}$/.test(num)) { tip('先填 11 位手机号'); return; }
        setPref(K_PHONE, num);
        if (!hasHost() || typeof Host.openKuaidi100 !== 'function') {
          tip('手机号查件要在 App 里才能用。\n\n浏览器预览没有这个能力。');
          return;
        }
        try { Host.openKuaidi100(num); } catch (e) { tip('打不开查件页：' + (e && e.message ? e.message : e)); }
        return;
      }
      if (t.closest('[data-kd-query]')) {
        const el = document.getElementById('kdNum');
        queryTrace(el ? el.value : '', getPref(K_PHONE, ''));
        return;
      }
      if (t.closest('[data-kd-query-clear]')) {
        traceCache = null;
        try { setPref(K_TRACE, 'null'); } catch (e) {}
        render();
        toast('已清除物流记录');
        return;
      }
      const ap = t.closest('[data-kd-app-parcels]');
      if (ap) {
        const kind = ap.getAttribute('data-kd-app-parcels');
        const nm = PLAT[kind] ? PLAT[kind].name : '官方';
        let ok = false;
        try { ok = hasHost() && Host.openKdApp && Host.openKdApp(kind); } catch (e) {}
        if (!ok) tip('没能拉起' + nm + ' App。\n\n确认手机上装了' + nm + '并登录，然后到 App 里的「待取快递 / 取快递」查看包裹。');
        else toast('正在打开' + nm + '待取快递…');
        return;
      }
      if (t.closest('[data-kd-app]')) {
        let ok = false;
        try { ok = hasHost() && Host.openPddApp && Host.openPddApp(); } catch (e) {}
        if (!ok) tip('没能拉起拼多多 App。\n\n确认手机上装了拼多多，然后到取件点打开 App 里的「身份码」给驿站扫。');
        else toast('正在打开拼多多身份码…');
        return;
      }
      const cp = t.closest('[data-kd-copy]');
      if (cp) { copyCode(cp.getAttribute('data-kd-copy')); return; }
      if (t.closest('[data-kd-light]')) { toggleLight(t); return; }
      if (t.closest('[data-kd-zoom]')) { zoomCard(); return; }
      if (t.closest('[data-kd-savephone]')) {
        const inp = document.getElementById('kdPhone');
        const v = (inp && inp.value || '').replace(/\D/g, '');
        if (!/^1\d{10}$/.test(v)) { tip('手机号要填 11 位数字，1 开头。'); return; }
        setPref(K_PHONE, v);
        toast('手机号已存到本机');
        render();
        return;
      }
      if (t.closest('#meBtn')) { rippleToMe(t.closest('#meBtn')); return; }
    }, true);
    // 进快递 tab 的自动拉取由 app.js 的 switchTab 钩子负责（KD.refresh 自带单飞+最小间隔），
    // 这里不再包装 window.switchTab，避免和 app.js 的钩子重复触发。
  }

  /* ================= 初始化 ================= */
  function init() {
    injectCss();
    if (typeof PAGE_HEAD !== 'undefined' && PAGE_HEAD) PAGE_HEAD.kd = ['快递', '身份码 · 待取'];
    // 底栏「我的」已被 index.html 换成快递；补顶栏圆钮
    if (!document.getElementById('meBtn')) {
      const acts = document.querySelector('.top-acts');
      if (acts) acts.insertAdjacentHTML('beforeend',
        '<button id="meBtn" class="me-btn" aria-label="我的">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
        '<circle cx="12" cy="8.2" r="3.4"/><path d="M4.8 20c.7-3.6 3.7-5.6 7.2-5.6s6.5 2 7.2 5.6"/></svg></button>');
    }
    render();
    bindEvents();
    /* v2.22.1：删掉原来的 60s 自动 refresh。
     * 它会在用户停留快递 tab 时反复 Host.openKdFor 打开官方身份码页，
     * 未登录就弹淘宝/拼多多登录页——「每次点快递就弹登录，很烦人」的真凶之一。
     * 现在读取完全由用户点卡片按钮触发，App 绝不主动弹官方登录页。 */
    /* v2.22.5：已有的单号轨迹可以静默刷新——这是快递100 公开查询，
     * 不碰任何平台登录态，不会弹登录页。给个 10 分钟最小间隔，别每次切页都打。 */
    try {
      const t = traceData();
      if (t.num && (Date.now() - (t.at || 0)) > 10 * 60 * 1000
          && hasHost() && typeof Host.queryExpress === 'function') {
        querying = true;
        Host.queryExpress('kd', t.num, t.courier || '', getPref(K_PHONE, ''));
      }
    } catch (e) {}
  }

  window.KD = {
    init: init,
    refresh: refresh,
    flipTo: flipTo,
    openOfficial: function () { const p = PLAT[cur]; if (hasHost() && Host.openKdFor) Host.openKdFor(p.url, p.name, p.mode, '__onKdDone'); },
    /* v2.22.0：纯函数测试钩子（tools/test_kd.js 离线断言用，运行时无副作用）。 */
    _test: {
      normalizeParcels: normalizeParcels,
      courierOf: courierOf,
      etaOf: etaOf,
      listHTML: listHTML,
      pinHTML: pinHTML,
      setPin: function (p) { pinTb = p; },
      setSms: function (rows) { smsRows = rows || []; },
      applySmsResult: applySmsResult,
      traceHTML: traceHTML,
      doneHTML: doneHTML,
      setDone: function (rows) { doneRows = rows || []; },
      getDone: function () { return doneRows; },
      markDone: markDone,
      parcelId: parcelId,
      setTrace: function (t) { traceCache = t; },
      queryTrace: queryTrace,
      setData: function (d) {
        data = {};
        Object.keys(d).forEach(function (k) {
          data[k] = Object.assign({}, d[k], { parcels: normalizeParcels(d[k].parcels) });
        });
      }
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
