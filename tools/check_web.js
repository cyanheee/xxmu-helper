/* 打包前的静态体检（不依赖 Android 工具链，1 秒跑完）。
 *
 *   node tools/check_web.js
 *
 * 查三类事：
 *   1. web/ 与 android/assets/ 逐字节一致（sync_assets 漏文件是白屏的头号原因）
 *   2. 三处版本号（manifest / about.js / index.html）互相一致
 *   3. 中文没被写坏 —— v1.1.2 曾用 PowerShell 改中文源文件，把 index.html
 *      整个写成乱码，字节数还变大了，肉眼扫 diff 完全看不出来
 *
 * 以前只 print 不打分，出问题要靠人看；现在任一条不过就 exit 1。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');

let bad = 0;
function fail(msg) { bad++; console.log('  [FAIL] ' + msg); }

function read(p) { return fs.readFileSync(path.join(root, p), 'utf8'); }

const mani = read('android/AndroidManifest.xml');
const vm = /android:versionName="([^"]+)"/.exec(mani);
const vc = /android:versionCode="([^"]+)"/.exec(mani);
const lb = /android:label="([^"]+)"/.exec(mani);
console.log('manifest: label=' + lb[1] + ' versionName=' + vm[1] + ' versionCode=' + vc[1]);
if (lb[1] !== '河医大助手') fail('manifest 的 android:label 不是「河医大助手」（中文被写坏？）');

/* 清单原来写死，新增一个 web/*.js 忘了加进来就等于没检查 ——
 * v1.1.11 加 disc.js 时才发现。现在以 web/ 目录为准全量扫，
 * 写死的名字只用来排序（让输出顺序稳定、好看的排前面）。 */
const KNOWN_ORDER = ['index.html', 'app.js', 'about.js', 'license.js', 'sync.js', 'water.js',
  'auth.js', 'wiki.js', 'guide.js', 'jsQR.js', 'onboard.js', 'disc.js', 'tut.js',
  'chaoxing.js', 'data.js', 'homework.js', 'mytodo.js', 'focus.js', 'reminder.js', 'elec.js',
  'free.js', 'theme.js', 'nova-skin.js', 'nova-organs.js', 'lesson-cmd.js', 'grades.js',
  'app.css', 'nova-skin.css', 'nova-organs.css'];
const webDir = path.join(root, 'web');
const names = fs.readdirSync(webDir)
  .filter(f => /\.(html|js|css)$/i.test(f) && fs.statSync(path.join(webDir, f)).isFile())
  .sort((a, b) => {
    const ia = KNOWN_ORDER.indexOf(a), ib = KNOWN_ORDER.indexOf(b);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.localeCompare(b);
  });
for (const n of names) {
  const wp = path.join(root, 'web', n);
  const w = fs.readFileSync(wp);
  const ap = path.join(root, 'android', 'assets', n);
  const a = fs.existsSync(ap) ? fs.readFileSync(ap) : null;
  const same = a && Buffer.compare(w, a) === 0;
  console.log('  ' + n.padEnd(12) + ' web=' + String(w.length).padStart(7) + ' assets=' +
    (a ? String(a.length).padStart(7) : '   MISS') + ' identical=' + same);
  /* assets 是 web 的副本，改了 web 还没重新出包时这里就会 false。
   * 出包前必须为 true —— 否则包里带的是上一版的页面。 */
  if (!same) fail(n + ' 与 assets 不一致（先跑 tools/build_apk.py）');
}

const app = read('web/app.js');
const lic = read('web/license.js');
const idx = read('web/index.html');
const about = read('web/about.js');
const cx = read('web/chaoxing.js');

console.log('\ncheckpoints:');
const refs = (hay, needle) => (hay.match(new RegExp(needle, 'g')) || []).length;
console.log('  app.js  kbMismatchAck       =', refs(app, 'kbMismatchAck'), 'refs');
console.log('  app.js  kbMismatchToastShown=', refs(app, 'kbMismatchToastShown'), 'refs');
/* 这两个 flag 至少要各出现 3 次（声明 / 置位 / 判定），只出现在注释里说明
 * 代码没接上 —— v1.1.2 之前就是这样：注释写得头头是道，flag 一个都没用。 */
if (refs(app, 'kbMismatchAck') < 3) fail('app.js 里 kbMismatchAck 只出现 ' + refs(app, 'kbMismatchAck') + ' 次，像是没接上');
if (refs(app, 'kbMismatchToastShown') < 2) fail('app.js 里 kbMismatchToastShown 出现次数过少，像是没接上');
console.log('  license looksLikeAccount    =', /function looksLikeAccount/.test(lic));
console.log('  license PLACEHOLDER_WORDS   =', /const PLACEHOLDER_WORDS = \[/.test(lic));
console.log('  license clearCheck          =', /function clearCheck/.test(lic));
console.log('  license clearCheck 已导出   =', /^\s+clearCheck,\s*$/m.test(lic));
console.log('  about.js #btnClearCheck     =', /\$\('btnClearCheck'\)/.test(about));
console.log('  index.html #btnClearCheck   =', /id="btnClearCheck"/.test(idx));

/* ---- v1.1.5 作业状态解析 ----
 *
 * 这一批的失败方式全是「静默」：解析不到就 status=''，然后被当成「已完成」，
 * 不报错、不报警、日志里也看不出来。所以每一处关键改动都得有个静态锚点，
 * 防止有人后来「顺手简化」把它改回去。 */
console.log('  chaoxing pickStatus         =', /function pickStatus/.test(cx));
console.log('  chaoxing wordIn             =', /function wordIn/.test(cx));
console.log('  chaoxing status_known       =', refs(cx, 'status_known'), 'refs');
console.log('  app.js   status_known       =', refs(app, 'status_known'), 'refs');
console.log('  app.js   isDoneStatus       =', /function isDoneStatus/.test(app));
console.log('  app.js   状态未知 角标       =', refs(app, '状态未知'), 'refs');
if (!/function pickStatus/.test(cx)) fail('chaoxing.js 里没有 pickStatus（状态提取被改回去了？）');
if (refs(cx, 'status_known') < 2) fail('chaoxing.js 里 status_known 次数过少');
if (refs(app, 'status_known') < 1) fail('app.js 里没用上 status_known');
if (!/function isDoneStatus/.test(app)) fail('app.js 里没有 isDoneStatus（分桶会退回「读不到=已完成」）');
/* 「—」是这次 bug 的视觉指纹：角标取不到状态就印一个短横，
 * 用户看到以为没事。必须确保它不在角标路径上出现。 */
if (/\?\?\s*'—'|status\s*\|\|\s*'—'/.test(app)) fail('app.js 里还有把空状态渲染成「—」的地方');
/* 「未批阅」必须在完成侧：它和「待批阅」是同一件事的两种写法，
 * 判成待做会让用户以为还要再交一次。 */
if (!/DONE_WORDS\s*=[^\n]*未批阅/.test(cx)) fail('chaoxing.js 的 DONE_WORDS 里没有「未批阅」');
if (/OPEN_WORDS\s*=[^\n]*未批阅/.test(cx)) fail('chaoxing.js 的 OPEN_WORDS 里还留着「未批阅」（会和完成侧打架）');
/* ---- v1.1.24 未开始单独一组 ----
 * 用户要求「未开始不归到未完成里，重新列一组」。锚点：
 * ① classify 必须返回 notstart（且「未开始」不能还留在 OPEN_WORDS 里）；
 * ② renderHw 必须单独渲染「未开始」组。 */
if (!/NOTSTART_WORDS/.test(cx)) fail('chaoxing.js 里没有 NOTSTART_WORDS（未开始无法单独归类）');
if (!/return 'notstart'/.test(cx)) fail('chaoxing.js 的 classify 没有返回 notstart');
if (/OPEN_WORDS\s*=[^\n]*未开始/.test(cx)) fail('chaoxing.js 的 OPEN_WORDS 里还留着「未开始」（应归 notstart）');
if (!/notStart/.test(app)) fail('app.js 里没有 notStart 标志（未开始无法单独分组）');
if (!/'未开始 · '/.test(app)) fail('app.js renderHw 没有「未开始」分组标题');
/* v1.1.28：分组顺序改为 待完成 → 未开始（先看要动的，未开始反正做不了）。
 * 锚点：renderHw 里 open 的组头渲染必须出现在 notstart 组头之前。 */
const iOpenSec = app.indexOf("'待完成 · ' + open.length");
const iNsSec = app.indexOf("'未开始 · ' + notstart.length");
console.log('  待完成组排在未开始组之前        =', iOpenSec > 0 && iNsSec > 0 && iOpenSec < iNsSec);
if (!(iOpenSec > 0 && iNsSec > 0 && iOpenSec < iNsSec))
  fail('renderHw 分组顺序应为 待完成 → 未开始（v1.1.28 用户要求）');
console.log('  about.js #btnShowHwRaw      =', /\$\('btnShowHwRaw'\)/.test(about));
console.log('  index.html #btnShowHwRaw    =', /id="btnShowHwRaw"/.test(idx));
if (!/\$\('btnShowHwRaw'\)/.test(about)) fail('about.js 没有「查看作业状态原文」按钮的绑定');
if (!/id="btnShowHwRaw"/.test(idx)) fail('index.html 没有「查看作业状态原文」按钮');

/* ---- v1.1.6 教程 / 校园图片 / 留言板 / 审核 ----
 *
 * 这一批全是「新的东西」，最怕的是「写了代码但没接上入口」：
 * 页面里有 DOM 却没人 render、按钮有绑定但依赖的文件没加载、
 * 上传链路少一环（前端调了不存在的方法）。逐条钉住。 */
const tut = read('web/tut.js');
const wiki = read('web/wiki.js');
const auth = read('web/auth.js');
console.log('\nv1.1.6 checkpoints:');
console.log('  tut.js PAGES                =', refs(tut, 'ttl:'), 'pages');
console.log('  index.html #tut             =', /id="tut"/.test(idx));
console.log('  index.html rowTut           =', /id="rowTut"/.test(idx));
console.log('  index.html tut.js 已加载    =', /src="tut\.js"/.test(idx));
console.log('  app.js Tut.init             =', refs(app, 'Tut.init()'), 'refs');
console.log('  about.js Tut.afterUnlock    =', refs(about, 'Tut.afterUnlock'), 'refs');
if (refs(tut, 'ttl:') < 5) fail('tut.js 的 PAGES 少于 5 页，教程被删短了？');
if (!/id="tut"/.test(idx)) fail('index.html 没有教程层 #tut');
if (!/id="rowTut"/.test(idx)) fail('index.html「我的」没有「使用教程」入口');
if (!/src="tut\.js"/.test(idx)) fail('index.html 没加载 tut.js（教程永远不出现）');
if (refs(app, 'Tut.init()') < 2) fail('app.js 里 Tut.init() 少于 2 处（__onUnlocked 与末尾各一次）');
if (refs(about, 'Tut.afterUnlock') < 2) fail('about.js 里没接 Tut.afterUnlock（教程不会在解锁后弹出）');

console.log('  wiki photosSection          =', /function photosSection/.test(wiki));
console.log('  wiki fbSection              =', /function fbSection/.test(wiki));
console.log('  wiki startUpload            =', /function startUpload/.test(wiki));
console.log('  wiki composeFeedback        =', /function composeFeedback/.test(wiki));
console.log('  wiki __onPhotoUploaded      =', /__onPhotoUploaded/.test(wiki));
console.log('  auth Photos/Feedback        =', /const Photos =/.test(auth) && /const Feedback =/.test(auth));
console.log('  auth 已导出 Photos/Feedback =', /Admin, Photos, Feedback,/.test(auth));
console.log('  index.html #revPhotoList    =', /id="revPhotoList"/.test(idx));
console.log('  index.html #revFbList       =', /id="revFbList"/.test(idx));
console.log('  app.js loadRevPhotos        =', /function loadRevPhotos/.test(app));
console.log('  app.js loadRevFb            =', /function loadRevFb/.test(app));
if (!/function photosSection/.test(wiki)) fail('wiki.js 没有 photosSection（校园图片墙）');
if (!/function fbSection/.test(wiki)) fail('wiki.js 没有 fbSection（留言板）');
if (!/function startUpload/.test(wiki)) fail('wiki.js 没有 startUpload（传图入口）');
if (!/__onPhotoUploaded/.test(wiki)) fail('wiki.js 没有 __onPhotoUploaded（上传结果回不来，按钮会永久卡住）');
if (!(/const Photos =/.test(auth) && /const Feedback =/.test(auth))) fail('auth.js 没有 Photos/Feedback 导出');
if (!/Admin, Photos, Feedback,/.test(auth)) fail('auth.js 的 return 里没带 Photos/Feedback（外部拿不到）');
if (!/id="revPhotoList"/.test(idx)) fail('index.html 管理端没有图片审核列表');
if (!/id="revFbList"/.test(idx)) fail('index.html 管理端没有留言列表');
if (!/function loadRevPhotos/.test(app) || !/function loadRevFb/.test(app)) fail('app.js 审核面板逻辑缺失');

/* prompt() 在 Android WebView 里默认返回 null（onJsPrompt 默认不实现）。
 * v1.1.6 已经在 MainActivity.Chrome 里接管了，但 wiki 这种长输入的入口
 * 改成了页面内表单 —— 如果 wiki.js 又冒出 prompt()，说明有人改回去了。
 *
 * 注意要先剥注释再数：wiki.js 里明明有几段注释在讲「prompt() 为什么是死的」，
 * 直接数会把说明文字当成调用（第一次跑就是这样假报的）。 */
function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}
const wikiPrompt = (stripComments(wiki).match(/\bprompt\s*\(/g) || []).length;
console.log('  wiki.js prompt() 调用       =', wikiPrompt);
if (wikiPrompt > 0) fail('wiki.js 里又出现 prompt()（WebView 里拿不到输入，要用页面内表单）');

/* ---- v1.1.7 限流事故 / XSS / 诊断接口 ----
 *
 * 这一批修的三个东西都极难靠「点一遍」发现：
 *   1. 限流键用了 IP —— 单机怎么测都在阈值内，全校一起用就是第 21 个人被 429
 *   2. innerHTML 拼错误信息 —— 平时只是显示难看，遇到恶意内容才是注入
 *   3. 边缘缓存要显式调 caches.default —— 只写 cache-control 头等于没做
 * 所以每一处都要有静态锚点。 */
const worker = read('server/worker.js');
const pagesW = read('server/pages/dist/_worker.js');
const authSrc = auth;
console.log('\nv1.1.7 checkpoints:');
console.log('  worker x-xxmu-via            =', /xxmu-pages-proxy-v1/.test(worker));
console.log('  worker rlKey(fp)             =', /function rlKey\(req, prefix, fp\)/.test(worker));
console.log('  worker /v1/_diag             =', /p === '\/v1\/_diag'/.test(worker));
console.log('  pages  转发真实 IP           =', /headers\.set\('x-xxmu-ip', ip\)/.test(pagesW));
console.log('  app.js errText/hintInto      =', /function errText/.test(app) && /function hintInto/.test(app));
console.log('  app.js 残留 innerHTML 注入   =',
  (app.match(/innerHTML\s*=\s*'<p class="hint">'\s*\+/g) || []).length);if (!/xxmu-pages-proxy-v1/.test(worker)) fail('worker.js 里没有 PROXY_TAG（拿不到真实 IP，限流会按全校共享）');
if (!/function rlKey\(req, prefix, fp\)/.test(worker)) fail('worker.js 里没有 rlKey（限流键退回按 IP）');
if (!/function clientIp\(req\)/.test(worker)) fail('worker.js 里没有 clientIp');
if (!/headers\.set\('x-xxmu-ip', ip\)/.test(pagesW)) fail('pages 代理没把真实 IP 转发给上游（限流退化成全校共享一个桶）');
if (!/function errText/.test(app) || !/function hintInto/.test(app)) fail('app.js 缺 errText/hintInto（错误信息又会被拼进 innerHTML）');
/* 这个正则是「把动态内容拼进 innerHTML 的 hint 段落」的字面指纹。
 * 允许纯字符串字面量（如 innerHTML = '<p class="hint">读取中…</p>'），
 * 只禁止带 + 拼接的写法。 */
if (/innerHTML\s*=\s*'<p class="hint">'\s*\+/.test(app)) fail('app.js 还在把动态内容拼进 innerHTML（XSS / 显示错乱）');
if (!/fp:\s*f/.test(authSrc)) fail('auth.js 的 feedbackPost 没带 fp（限流会退回按 IP，全校共享额度）');

/* ---- v1.1.8 审计修复 ----
 *
 * 这一批来自两份审计报告（docs/audit-frontend.md 27 条、docs/audit-backend.md 28 条），
 * 全都是「点一遍看不出来」的那一类：静默失败、状态机不一致、契约错位。
 * 每一条都留一个静态锚点 —— 只要有人后来把它「顺手简化」掉，这里就红。
 *
 * 分成三组钉：
 *   A. 前端静默失败类 —— errText/hintInto 用得对不对、状态窗口有没有复位
 *   B. 契约/状态类     —— 服务端 idxApply、sha256 校验、幂等守卫
 *   C. 显示类          —— 不许再把 undefined / 「—」/「已过期但显示有效」印上屏
 */
const syncJs = read('web/sync.js');
const onboardJs = read('web/onboard.js');
console.log('\nv1.1.8 checkpoints:');

/* A. 前端 */
console.log('  onboard 转发 chk 参数       =', /window\.__onLoginSuccess = function \(chk\)/.test(onboardJs));
console.log('  onboard 转发旧回调          =', /oldKb\(chk\)/.test(onboardJs));
console.log('  onboard cx 转发 r           =', /oldCx\(r\)/.test(onboardJs));
if (!/window\.__onLoginSuccess = function \(chk\)/.test(onboardJs)) fail('onboard.js 又把 __onLoginSuccess 包成无参函数（学号核对会被吞掉，第一次登录就放行）');
if (!/oldKb\(chk\)/.test(onboardJs)) fail('onboard.js 包装里没把 chk 传下去（同上）');

console.log('  sync parseWeeks 降级        =', refs(syncJs, 'parseWeeks'), 'refs');
console.log('  sync showable               =', /showable:/.test(syncJs));
console.log('  sync bad_weeks              =', /bad_weeks:/.test(syncJs));
if (refs(syncJs, 'parseWeeks') < 2) fail('sync.js 的 parseWeeks 只出现一次（降级链被删短了？）');
if (!/showable:/.test(syncJs)) fail('sync.js 的 buildSchedule 没返回 showable（同步完成时会谎报门数）');
if (!/bad_weeks:/.test(syncJs)) fail('sync.js 的 buildSchedule 没返回 bad_weeks（周次没读懂时无从排查）');

console.log('  app crowded 叠放            =', refs(app, 'crowded'), 'refs');
console.log('  app blocksOf 不再 return 丢课 =', /s = g\.min;/.test(app));
console.log('  app SYNCING 重入锁          =', refs(app, 'SYNCING'), 'refs');
console.log('  app __x 挂在卡片上          =', /it\.__x = x/.test(app));
console.log('  app 定时器只改文本          =', /lf\.textContent = txt/.test(app));
if (refs(app, 'crowded') < 3) fail('app.js 里 crowded 出现次数过少（排不下的课会被静默丢掉）');
if (!/s = g\.min;/.test(app)) fail('app.js 的 blocksOf 又直接 return 丢课了');
if (refs(app, 'SYNCING') < 3) fail('app.js 的 syncSchedule 没有重入锁（并发点击会互相提前解锁）');
if (!/it\.__x = x/.test(app)) fail('app.js 的 cardOf 没把数据挂到 DOM（每分钟定时器会重建整个列表）');
if (!/lf\.textContent = txt/.test(app)) fail('app.js 的倒计时定时器又在整页重画了');

console.log('  app saveKey 回滚内存口令    =', /AUTH\.Admin\.setKey\(prev/.test(app));
if (!/AUTH\.Admin\.setKey\(prev/.test(app)) fail('app.js 的 saveKey 验证失败后没回滚内存里的口令');

console.log('  wiki PHOTO_ERR              =', /PHOTO_ERR/.test(wiki));
console.log('  wiki FB_ERR                 =', /FB_ERR/.test(wiki));
console.log('  wiki 单飞 INFLIGHT          =', refs(wiki, 'INFLIGHT'), 'refs');
if (!/PHOTO_ERR/.test(wiki)) fail('wiki.js 图片拉取失败时不再保留错误态（会退化成「暂无图片」，把网络问题说成没内容）');
if (!/FB_ERR/.test(wiki)) fail('wiki.js 留言板同样缺 FB_ERR');
if (refs(wiki, 'INFLIGHT') < 4) fail('wiki.js 的图片/留言请求没有单飞（一次启动会打三遍服务器）');

console.log('  tut replayMode              =', refs(tut, 'replayMode'), 'refs');
console.log('  tut init 幂等守卫           =', /if \(inited\) return;/.test(tut));
if (refs(tut, 'replayMode') < 3) fail('tut.js 的 replay 又去覆盖翻页回调了（重看一遍教程后永远进不了登录引导）');
if (!/if \(inited\) return;/.test(tut)) fail('tut.js 的 init 没有幂等守卫（双跑会叠两份监听器）');

/* ---- v1.1.42：教程必须跟着功能走（用户原话「每次版本更新，如果有功能性变化这个也需要更新」） ----
 * 只在这里钉「排版防线」，功能覆盖/口径/新鲜度由 check_tutorial.js 真跑一遍内容来验：
 * 契约表（docs/handoff/tutorial-contract.json）↔ tut.js 的 TUT_FEATURES/covers/since。
 * 用 child_process 同步调用，任一处不一致 check_web 就 exit 1，
 * release_all.py 的预检也会再跑一次，发版时绕不过去。 */
console.log('\nv1.1.42 checkpoints（教程排版 + 内容跟着功能走）:');
/* 注意：这段插在 has() / cssTxt 定义（本文件更下面）之前，
 * 不能引用任何后置 const —— TDZ 会让整份体检在第一行就抛 ReferenceError。
 * 所以这里自己按需读一次文件，只依赖本段之前就有的 read()/fail()。 */
const tutCss = read('web/app.css');
const tutHas = (needle, label) => {
  const ok = tut.indexOf(needle) >= 0 || tutCss.indexOf(needle) >= 0;
  console.log('  ' + String(label).padEnd(30) + '=', ok);
  if (!ok) fail('缺少 ' + label + '（' + needle + '）');
};
tutHas("className = 'tut-view'", 'tut.js 把 strip 装进 .tut-view（修真机相邻页漏字）');
tutHas('view.appendChild(strip)', 'strip 真的被 append 进裁切层');
tutHas('TUT_CONTENT_VER', '教程有内容版本号');
tutHas('TUT_FEATURES', '教程声明了覆盖的功能清单');
tutHas('covers:', '每页标了自己讲哪些功能');
tutHas('since:', '每页标了最后更新版本');
tutHas('.tut-view{', 'app.css 有 .tut-view 裁切层');
if (/will-change:\s*transform/.test(tutCss)) fail('tut-strip 上还有 will-change（合成层会绕开祖先裁切）');
if (!/\.tut-view\{[^}]*padding:0/s.test(tutCss)) fail('.tut-view 自己不该有 padding');
if ((tut.match(/ttl:/g) || []).length < 6) fail('教程页数变少了（内容被删短？）');
/* 过时文案的硬判据：结算早删了、学期设置早搬走了，教程不许再教。
 * ★ 必须剥掉注释再查 —— 文件头说明里就写了「v1.1.16 已删结算」，
 *   直接 indexOf 会被自己写的修复说明命中（本项目第二次栽在这上面）。 */
const tutCode = tut.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
if (/结束并结算/.test(tutCode)) fail('教程还在教「结束并结算」（v1.1.16 已删结算）');
if (/「我的 → 学期设置」/.test(tutCode)) fail('教程还在指向「我的 → 学期设置」（v1.1.40 已搬进设置页）');
{
  const cp = require('child_process');
  const r = cp.spawnSync(process.execPath,
    [path.join(root, 'tools', 'check_tutorial.js')],
    { encoding: 'utf8' });
  const tail = ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-4).join(' | ');
  console.log('  教程契约检查          =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('教程契约检查未通过：' + tail);
}

/* B. 契约 / 状态 */
console.log('  license isActivated 校验格式 =', /function whoami\(\)[\s\S]{0,200}\^\\d\{6,20\}\$/.test(lic));
console.log('  license whoami 已收紧       =', /\^\\d\{6,20\}\$/.test(lic));
if (!/\^\\d\{6,20\}\$/.test(lic)) fail('license.js 里没有学号格式校验（谁都能往 pref 里塞个「账号」当学号）');

console.log('  auth HARD/KEEP 分档         =', /const HARD =/.test(auth) && /const KEEP =/.test(auth));
console.log('  auth activate 记住旧学号    =', /const prevId = LICENSE\.whoami\(\)/.test(auth));
if (!/const HARD =/.test(auth)) fail('auth.js 又把所有失败一律当「被停用」处理（一次限流就把本地登记清空）');
if (!/const prevId = LICENSE\.whoami\(\)/.test(auth)) fail('auth.js 的 activate 没记住原学号，失败后无法回滚');

console.log('  worker idxApply             =', /function idxApply\(/.test(worker));
console.log('  worker idx 损坏不重建       =', /拒绝自动重建/.test(worker));
console.log('  worker constEq 口令比较     =', /function constEq\(/.test(worker));
console.log('  worker 孤儿图清理           =', /act === 'orphan'/.test(worker));
console.log('  worker 子请求分页           =', /const PAGE = 40;/.test(worker));
if (!/function idxApply\(/.test(worker)) fail('worker.js 没有 idxApply（每次激活都整表重写，一天能磨光 KV 写额度）');
if (!/拒绝自动重建/.test(worker)) fail('worker.js 的 getIdx 又会用空数组覆盖真实名单（一次 KV 读失败就永久清空）');
if (!/function constEq\(/.test(worker)) fail('worker.js 的管理员口令又不是定长比较了');
if (!/act === 'orphan'/.test(worker)) fail('worker.js 没有孤儿图清理入口');
if (!/const PAGE = 40;/.test(worker)) fail('worker.js 的管理列表没有分页（留言超 40 条就会撞免费版子请求上限）');

const httpJava = read('android/src/com/xxmu/helper/Http.java');
const mainJava = read('android/src/com/xxmu/helper/MainActivity.java');
console.log('  Http.sha256                 =', /static String sha256\(java\.io\.File/.test(httpJava));
console.log('  MainActivity 校验安装包     =', /Http\.sha256\(out\)/.test(mainJava));
console.log('  MainActivity 域名白名单     =', /allowedCookieHost/.test(mainJava));
console.log('  MainActivity 路径白名单     =', /insideAppDirs/.test(mainJava));
if (!/static String sha256\(java\.io\.File/.test(httpJava)) fail('Http.java 没有 sha256（下载装了一半的包也会被判成功）');
if (!/Http\.sha256\(out\)/.test(mainJava)) fail('MainActivity 下载后没校验 sha256');
if (!/allowedCookieHost/.test(mainJava)) fail('MainActivity 的 httpGet 没有域名白名单（会带着教务 Cookie 访问任意 URL）');
if (!/insideAppDirs/.test(mainJava)) fail('MainActivity 的 uploadApk 没有路径白名单（JS 能把 pref 文件外传）');

/* C. 显示类 */
console.log('  about 过期显示「已过期」    =', /已过期，重新登录一次/.test(about));
console.log('  app 尺寸未知                =', /尺寸未知/.test(app));
console.log('  app 重新上架                =', /重新上架/.test(app));
if (!/已过期，重新登录一次/.test(about)) fail('about.js 过期后还显示「有效 · 剩 0 天」');
if (!/尺寸未知/.test(app)) fail('app.js 审核页又会在没读到图片尺寸时印「0×0」');
if (!/重新上架/.test(app)) fail('app.js 审核页没有「重新上架」（下架成了不可逆操作）');
/* undefined 上屏：v1.1.8 修的就是这个 —— 作息串没有 `~` 时
 * `.split('~')[1]` 是 undefined，卡片上直接印出来。 */
if (/split\('~'\)\[1\]/.test(app)) fail('app.js 还在用 t.split(\'~\')[1]（无分隔符时会把 undefined 印上屏）');
if (!/function firstTime/.test(app) || !/function lastTime/.test(app)) fail('app.js 缺 firstTime/lastTime（作息串解析没有兜底）');

/* ---- v1.1.9 自毁类加固 ----
 *
 * 这一批全部来自「读失败之后还继续往下写」这一类：出错本身不可怕，
 * 可怕的是把出错的结果当成事实存回去，事后再也分不清哪些是真的。
 * 每条都钉一个锚点。
 */
const pagesJs = read('server/pages/dist/_worker.js');
console.log('\nv1.1.9 checkpoints:');

console.log('  worker IDX_CAP              =', /const IDX_CAP = \d+;/.test(worker));
console.log('  worker 名单上限跳过新增     =', /idx\.length >= IDX_CAP/.test(worker));
if (!/const IDX_CAP = \d+;/.test(worker)) fail('worker.js 没有名单条数上限（假学号可以无限新增、无限写 KV）');
if (!/idx\.length >= IDX_CAP/.test(worker)) fail('worker.js 的 idxApply 没做上限判断');

console.log('  worker cfg 坏值不缓存       =', /cfg 解析失败，本次不缓存/.test(worker));
if (!/cfg 解析失败，本次不缓存/.test(worker)) fail('worker.js 的 getCfg 又把「解析失败」的默认值缓存了（公告会莫名消失 60 秒）');

console.log('  worker 激活口令走 constEq   =', /!constEq\(ak, want\)/.test(worker));
if (!/!constEq\(ak, want\)/.test(worker)) fail('worker.js 的 handleActivate 又用短路字符串比较口令了');

console.log('  pages 读 body 兜住          =', /init\.body = await request\.arrayBuffer\(\);/.test(pagesJs) && /catch \(e\) \{[\s\S]{0,200}413/.test(pagesJs));
if (!/413/.test(pagesJs)) fail('pages 代理读 body 失败时又会回平台默认 500 HTML（客户端会把它当网络不通）');

console.log('  chaoxing cached 记原因      =', /LAST_READ_ERR/.test(cx));
console.log('  chaoxing 导出 readErr       =', /readErr: \(\) => LAST_READ_ERR/.test(cx));
if (!/LAST_READ_ERR/.test(cx)) fail('chaoxing.js 的 cached() 又把「缓存坏了」静默当成「没同步过」');
if (!/readErr: \(\) => LAST_READ_ERR/.test(cx)) fail('chaoxing.js 没导出 readErr，界面拿不到失败原因');

console.log('  app 读 CX.readErr           =', /CX\.readErr\(\)/.test(app));
if (!/CX\.readErr\(\)/.test(app)) fail('app.js 的 renderHomework 没读 CX.readErr()（作业页会把缓存损坏显示成没数据）');

/* v1.1.10：抗打三条。这三条失效时全都不报错，只是「缓存悄悄不生效、
 * 请求悄悄进 Worker」，所以必须钉死在静态体检里。 */
console.log('\nv1.1.10 checkpoints:');
console.log('  edgeCache 支持 ignoreQuery  =', /ignoreQuery/.test(worker));
if (!/ignoreQuery/.test(worker)) fail('worker.js 的 edgeCache 又不认 ignoreQuery（随机 query 能绕过缓存打穿 KV 额度）');
console.log('  config/photos/feedback 忽略 query =',
  (worker.match(/ignoreQuery: true/g) || []).length >= 3);
if ((worker.match(/ignoreQuery: true/g) || []).length < 3) {
  fail('worker.js 里 ignoreQuery 少于 3 处（/v1/config、/v1/photos、/v1/feedback 都要用）');
}
console.log('  edgeCache 支持 negTtl       =', /negTtl/.test(worker));
if (!/negTtl/.test(worker)) fail('worker.js 的 edgeCache 不支持 404 负缓存（/v1/photo?k=随机 每次都读 ph:idx）');
console.log('  edgeCache 支持 costLimit    =', /costLimit/.test(worker));
if (!/costLimit/.test(worker)) fail('worker.js 的 edgeCache 没做回源限额（换着 key 刷负缓存救不了）');
console.log('  全局兜底限流 all:ip:        =', /all:ip:/.test(worker));
if (!/all:ip:/.test(worker)) fail('worker.js 没有全局兜底限流（未匹配路由的请求可以无限打）');
const allIdx = worker.indexOf("all:ip:");
const firstRoute = worker.indexOf("if (p === '/v1/config')");
console.log('  兜底限流在路由之前          =', allIdx > 0 && firstRoute > 0 && allIdx < firstRoute);
if (!(allIdx > 0 && firstRoute > 0 && allIdx < firstRoute)) {
  fail('全局兜底限流不在所有路由之前（写在后面等于没写）');
}

// ---- v1.1.11：首次打开的「使用声明」 ----
const disc = read('web/disc.js');
console.log('\nv1.1.11 checkpoints:');
const has = (hay, needle, label) => {
  const ok = hay.indexOf(needle) >= 0;
  console.log('  ' + String(label).padEnd(28) + '=', ok);
  if (!ok) fail('缺少 ' + label + '（' + needle + '）');
  return ok;
};
has(disc, "const K = 'xxmu_disc_done';", 'disc.js pref 键');
has(disc, 'function afterUnlock()', 'disc.js afterUnlock');
has(disc, 'function replay()', 'disc.js replay');
has(disc, 'let replayMode = false;', 'disc.js replayMode');
has(idx, 'id="disc"', 'index.html 声明层');
has(idx, 'id="discOk"', 'index.html 已知晓按钮');
has(idx, 'id="discX"', 'index.html 关闭按钮');
has(idx, 'id="rowDisc"', '我的页声明入口');
has(idx, 'id="discCard"', '关于页完整声明卡');
has(idx, '<script src="disc.js"></script>', 'disc.js 已引入');
has(about, "typeof Disc !== 'undefined'", 'about.js 转交 Disc');
has(app, "Disc.init()", 'app.js 调 Disc.init');
/* 顺序硬约束：声明必须排在教程之前。写在后面等于被连点跳过。 */
const di = about.indexOf("Disc !== 'undefined'");
const ti = about.indexOf("Tut !== 'undefined'");
console.log('  声明在教程之前              =', di > 0 && ti > 0 && di < ti);
if (!(di > 0 && ti > 0 && di < ti)) fail('about.js 里 Disc 必须排在 Tut 之前（顺序错了声明会被连点跳过）');
/* done() 的兜底方向必须和 tut 相反：声明读不到 pref 要当「没看过」。 */
const discDone = /function done\(\)\s*\{[\s\S]{0,320}?catch \(e\) \{ return false; \}/.test(disc);
console.log('  disc.done() 读不到当未看过   =', discDone);
if (!discDone) fail('disc.js 的 done() 读不到 pref 时必须返回 false（声明不能因为 pref 抽风被永久跳过）');

// ---- v1.1.12：管理员口令保存链路 ----
/* 这一批全是「看起来在跑、其实一个字都没执行」的类型，静态锚点是唯一能
 * 在没有真机的情况下守住它们的手段。auth 在上面 114 行已读过了。 */
console.log('\nv1.1.12 checkpoints:');
/* 必须剥掉注释再查：v1.1.12 的修复说明里就引用了 `AUTH.Admin.key()` 这个
 * 错误写法，不剥注释会把自己的注释当成违规命中。 */
function stripComments(s) {
  return String(s)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}
const keyCall = /Admin\.key\s*\(\s*\)/.test(stripComments(app)) || /Admin\.key\s*\(\s*\)/.test(stripComments(auth));console.log('  Admin.key 未被当函数调用      =', !keyCall);
if (keyCall) fail('有 Admin.key() 调用 —— Admin.key 是字符串属性，调用它会抛 TypeError，整个保存口令流程会静默中断');
/* 2) 保存口令前必须把输入里的空白全去掉（复制口令最常带进来的是换行）。 */
has(app, '.replace(/\\s+/g, \'\')', 'app.js 口令去空白');
/* 3) 失败提示要同时写两个位置，不能只写一个（用户看的是概览条）。 */
const bothMsg = /setMsg\(msg, why\);[\s\S]{0,120}?setMsg\(statMsg, why\);/.test(app);
console.log('  口令失败两处都提示            =', bothMsg);
if (!bothMsg) fail('saveKey 失败时必须在 #admKeyMsg 和 #admStatMsg 都写提示（原来只有一处，另一处残留旧错误）');
/* 4) 输入框要关掉自动大写/自动纠错，否则手机键盘会把口令首字母改成大写。 */
const noCap = /id="admKey"[\s\S]{0,200}?autocapitalize="off"/.test(idx);
console.log('  口令框关掉自动大写            =', noCap);
if (!noCap) fail('index.html 的 #admKey 必须带 autocapitalize="off" 与 autocorrect="off"');

// ---- v1.1.13：课表空态与解析器 ----
/* 这一批守的是「课表一片空白但界面一个字不说」这种失败方式：
 * ①状态说明必须排在网格上方（原来排在 14 行网格下面，手机滚不到）；
 * ②节次要能读两位（第 10 节及以后是 k110 / k111，旧正则只认一位）；
 * ③课程块 div 的属性顺序不能被写死（学校调一下顺序就整块失配）；
 * ④必须留诊断出口，否则下次还得靠猜。 */
console.log('\nv1.1.13 checkpoints:');
has(idx, 'id="kbBar"', 'index.html 课表状态条');
has(idx, 'id="kbBarT"', 'index.html 状态条标题');
has(idx, 'id="kbBarS"', 'index.html 状态条正文');
has(idx, 'id="kbBarSync"', 'index.html 状态条同步按钮');
has(idx, 'id="kbBarDiag"', 'index.html 状态条诊断按钮');
has(idx, 'id="btnShowKbRaw"', 'index.html 查看课表原文按钮');
has(app, 'function paintKbBar(', 'app.js paintKbBar');
has(app, 'function kbWeekStats(', 'app.js kbWeekStats');
has(app, 'function kbDiagText(', 'app.js kbDiagText');
has(syncJs, 'function diagReset(', 'sync.js diagReset');
has(syncJs, 'function keepSample(', 'sync.js keepSample');
has(about, 'btnShowKbRaw', 'about.js 绑定查看课表原文');
has(about, 'version: () => APP_VERSION', 'about.js 导出 version（诊断要版本号）');

/* 状态条必须排在 #grid 之前 —— 这是整个 v1.1.13 的核心修复，位置写错等于没修。 */
const kbBarPos = idx.indexOf('id="kbBar"');
const gridPos = idx.indexOf('id="grid"');
const barBeforeGrid = kbBarPos >= 0 && gridPos >= 0 && kbBarPos < gridPos;
console.log('  kbBar 排在 grid 之前          =', barBeforeGrid);
if (!barBeforeGrid) fail('index.html 的 #kbBar 必须排在 #grid 之前（排到网格下面就又滚不到了）');

/* 节次正则必须是 \d{1,2}，写成 \d 会静默丢掉第 10 节及以后的所有课。 */
const cellRe2 = syncJs.indexOf('k(\\d)(\\d{1,2})') >= 0;
console.log('  cellRe 节次认两位             =', cellRe2);
if (!cellRe2) fail('sync.js 的 cellRe 节次必须是 (\\d)(\\d{1,2})，只认一位会静默丢第 10 节以后的课');

/* 课程块正则必须用两个前瞻：串联的 [^>]* 只放宽了空格和引号，没放宽属性顺序。 */
const cReOrderFree = syncJs.indexOf('(?=[^>]*padding-bottom:\\s*5px)(?=[^>]*clear:\\s*both)') >= 0;
console.log('  课程块正则顺序无关            =', cReOrderFree);
if (!cReOrderFree) fail('sync.js 的课程块正则要用两个前瞻断言（padding-bottom 与 clear 各一个），串联写法换个属性顺序就失配');

// ---- v1.1.23：详情改成 #sheet 半屏弹窗（用户要求） ----
/* v1.1.14 那版是「内嵌卡片 + scrollIntoView」，用户看了真实效果说
 * 「点详情能不能弹一个半框页面显示，而不是加载在上面」——卡片把名单
 * 顶出一整屏的体验不对。现在详情走全局 #sheet（和考试/作业详情同一组件）：
 * 打开只加 .on，名单滚动位置不动；关闭走 sheet 自己的 closeSheet。
 * 这一批守的是「别再退回内嵌卡片」：①不能再出现 admDetailCard；
 * ②showDetail 必须写 sh-name/sh-body 并给 #sheet 加 on。 */
console.log('\nv1.1.23 checkpoints:');
const noCard = idx.indexOf('admDetailCard') < 0;
console.log('  不再有内嵌详情卡              =', noCard);
if (!noCard) fail('index.html 里还留着 #admDetailCard —— 详情已改成 #sheet，不要退回内嵌卡片');

has(app, 'function showDetail(id)', 'app.js showDetail 改为 sheet 版签名');
has(app, "name.textContent = '详情 · ' + id", 'app.js 详情标题写进 sh-name');
has(app, "document.getElementById('sheet').classList.add('on');", 'app.js 打开详情弹 #sheet');
const detailWritesBody = app.indexOf("const body = $('sh-body');") > 0
  && app.indexOf('function showDetail(id)') > 0
  && app.indexOf("const body = $('sh-body');") - app.indexOf('function showDetail(id)') < 600;
console.log('  详情内容写进 sh-body           =', detailWritesBody);
if (!detailWritesBody) fail('showDetail 开头必须把 body 指到 #sh-body（sheet 版详情）');
const noInline = app.indexOf('admDetailCard') < 0 && app.indexOf('admDetailBody') < 0;
console.log('  app.js 不再引用详情卡          =', noInline);
if (!noInline) fail('app.js 里还有 admDetailCard/admDetailBody 引用，详情已改走 #sheet');

// ---- v1.1.15：静默失败与资源泄漏（两轮审计剩下的「轻微」项里真会咬人的那批） ----
/* 这一批的共同点是「出错时界面不说、运行久了才炸」，所以更要静态锚点：
 * 它们全都只在异常路径上出问题，正常点一遍永远看不出来。 */
console.log('\nv1.1.15 checkpoints:');

/* ① Java 侧读文件必须能区分「读失败」和「没有数据」。
 * MainActivity.readFileIfBig 现在失败返回 null、没文件返回 ""。
 * 反过来的后果是：读失败被当成「没有外部课表」，一路退到内置
 * window.SCHEDULE —— 学生看到上一学期甚至别人的课表，界面写着「已同步」。 */
const mact = read('android/src/com/xxmu/helper/MainActivity.java');
has(mact, 'return null;', 'Java readFileIfBig 失败回 null');
has(mact, 'if (f == null || !f.exists()) return "";', 'Java 没文件仍回空串');
has(mact, 'try (FileInputStream in = new FileInputStream(f))', 'Java 读流 try-with-resources');
has(mact, 'try (FileOutputStream out = new FileOutputStream(f))', 'Java 写流 try-with-resources');
/* 前端四个读入口都必须显式判 null，否则 Java 改了等于白改。 */
has(app, '外部课表读取失败', 'app.js 外部课表判 null');
has(app, '本地课表缓存读取失败', 'app.js 课表缓存判 null');
has(app, '外部作业读取失败', 'app.js 外部作业判 null');
has(app, '本地作业缓存读取失败', 'app.js 作业缓存判 null');

/* ② 上传的 OutputStream 必须进 finally。弱网下上传失败很常见，
 * 不关写端会留半开连接，重试几次后 fd 耗尽，整个 App 的网络与文件一起失效。 */
const httpJ = read('android/src/com/xxmu/helper/Http.java');
const osFinally = (httpJ.match(/if \(os != null\) \{ try \{ os\.close\(\); \}/g) || []).length;
console.log('  Http os.close 进 finally 处数  =', osFinally);
if (osFinally < 2) fail('Http.uploadFile / uploadRaw 的 OutputStream 都要在 finally 里关（当前 ' + osFinally + ' 处）');
has(httpJ, 'OutputStream os = null;', 'Http os 提到 try 外');

/* ③ onJsPrompt 弹框前必须判 Activity 是否已销毁。
 * 否则 show() 抛 BadTokenException 被兜成 result.cancel()，
 * 现象正是「点『+ 补一条』什么都没发生」。 */
has(mact, 'if (isFinishing() || isDestroyed()) {', 'Java prompt 前判 Activity 存活');

/* ④ 公开留言板不再拼学号后 4 位；_diag 的三项自检收进管理员。 */
has(worker, "from: r.id ? '同学' : '匿名'", 'worker 留言不露学号后 4 位');
const leakTail = /from: r\.id \? \('同学' \+ String\(r\.id\)\.slice\(-4\)\)/.test(worker);
console.log('  留言板不再拼学号后 4 位        =', !leakTail);
if (leakTail) fail('worker.js 的公开留言板又拼了学号后 4 位');
/* _diag 的公开分支只能回 ok/ver，详细自检必须在 isAdmin 后面。 */
const diagPub = worker.indexOf("if (p === '/v1/_diag')");
const diagAdmin = worker.indexOf('if (!isAdmin(req, env)) return json({ ok: true, ver: 4 });');
const diagFlag = worker.indexOf('ipLooksInternal:');
console.log('  _diag 详细自检仅管理员        =',
  diagPub > 0 && diagAdmin > diagPub && diagFlag > diagAdmin);
if (!(diagPub > 0 && diagAdmin > diagPub && diagFlag > diagAdmin)) {
  fail('/v1/_diag 的 viaProxy/ipForwarded/ipLooksInternal 必须排在 isAdmin 判断之后');
}

/* ⑤ handleSetCfg：noticeAt 只认 0，maxDev 非法值直接拒。
 * 前者「配了公告写不进 KV」、后者「想设 0 台却静默回退」，都是保存成功但没生效。 */
has(worker, "if (b.noticeAt !== undefined && (parseInt(b.noticeAt, 10) || 0) === 0)", 'cfg noticeAt 只认清空');
const naiveNotice = /if \(b\.noticeAt !== undefined\) \{\s*noticeAt = parseInt\(b\.noticeAt, 10\) \|\| 0;/.test(worker);
console.log('  noticeAt 不再无条件采用        =', !naiveNotice);
if (naiveNotice) fail('handleSetCfg 又把 b.noticeAt 无条件采用了（整包回写会让新公告对所有人不可见）');
has(worker, "if (n < 1 || n > 10) return bad('设备上限要在 1-10 之间');", 'cfg maxDev 非法值直接拒');
const naiveMax = /maxDev: b\.maxDev === undefined \? cur\.maxDev : \(parseInt\(b\.maxDev, 10\) \|\| cur\.maxDev\)/.test(worker);
console.log('  maxDev 不再静默回退            =', !naiveMax);
if (naiveMax) fail('handleSetCfg 的 maxDev 又写成 parseInt(...) || cur.maxDev（无法设 0 / NaN 静默回退）');

/* ⑥ 管理台节流下沉 + 名单保留滚动位置。
 * 前者：连续审核十几个人会连发十几次全量 list()；后者：每次重画都跳回顶部。 */
has(app, 'function refreshStats(force)', 'app.js refreshStats 带 force');
has(app, 'if (!force && STATS_AT && Date.now() - STATS_AT < 3000) return;', 'app.js stats 3 秒节流');
const forcedCount = (app.match(/refreshStats\(true\)/g) || []).length;
console.log('  操作成功后强制刷新处数        =', forcedCount);
if (forcedCount < 4) fail('停用/解封/清设备/踢单台/粘贴口令/面板初始化都该传 refreshStats(true)（当前 ' + forcedCount + ' 处）');
has(app, 'const keepTop = box.scrollTop;', 'app.js renderList 记滚动位置');
has(app, 'box.scrollTop = keepTop;', 'app.js renderList 还滚动位置');

/* ⑦ 明文流量：Manifest 不再全局放开，改白名单。
 * 判定要连 xml 文件本身一起查 —— 只删 manifest 里那行、不留配置文件，
 * 在 API 24+ 上等于默认拒绝一切明文，异常域直接白屏。 */
has(mani, 'android:networkSecurityConfig="@xml/network_security_config"', 'Manifest 指向白名单配置');
/* 必须剥掉 XML 注释再查 —— 修复说明的注释里就原样引用了
 * `android:usesCleartextTraffic="true"` 这个旧写法，
 * 不剥会自己命中自己（HA ND OFF 坑 32 记过同一件事）。 */
const maniBare = String(mani).replace(/<!--[\s\S]*?-->/g, '');
const globalClear = /android:usesCleartextTraffic="true"/.test(maniBare);
console.log('  Manifest 不再全局放开明文      =', !globalClear);
if (globalClear) fail('Manifest 仍然 usesCleartextTraffic="true"（全局放开明文）');
const nsc = (() => { try { return read('android/res/xml/network_security_config.xml'); } catch (e) { return ''; } })();
has(nsc, '<base-config cleartextTrafficPermitted="false">', '白名单默认拒明文');
has(nsc, '<domain includeSubdomains="true">xxmu.edu.cn</domain>', '白名单含学校域');
has(nsc, '<domain includeSubdomains="true">qiekj.com</domain>', '白名单含胖乖生活');
has(nsc, '<domain includeSubdomains="true">chaoxing.com</domain>', '白名单含学习通');

/* ⑧ WebActivity 的混合内容不再 ALWAYS_ALLOW。 */
const wact = read('android/src/com/xxmu/helper/WebActivity.java');
const alwaysMix = /setMixedContentMode\(WebSettings\.MIXED_CONTENT_ALWAYS_ALLOW\)/.test(wact);
console.log('  混合内容不再 ALWAYS_ALLOW      =', !alwaysMix);
if (alwaysMix) fail('WebActivity 又把 MIXED_CONTENT_ALWAYS_ALLOW 放回来了');

// ---- v1.1.16：结算整块移除、改成放水/停止 + 定量放水、开阀失败自动重绑 ----
/* 这一批的失败方式特别隐蔽：删掉结算之后，只要还有任何一处代码引用
 * openSettle / settleMode / endWaterAndSettle，运行到那一步就是 TypeError，
 * 而「水能解锁成功」这一段是好的 —— 用户会以为只是某个按钮坏了。
 * 所以这里做的是**反向断言**：这些符号必须一个都不剩（剥注释后再查）。 */
console.log('\nv1.1.16 checkpoints:');

const water = read('web/water.js');
const appBare = stripComments(app);

/* ---- v1.1.21：我们并不知道 amount 的单位，界面不许写死「毫升」---- */
/* 用户实机：接约 250ml，界面显示「已出 0」，结算后账单是 32。
 * 三个数对不上。查官方 h5，`amount` 只被拿去做 `> 0` 判断、从不显示，
 * 所以**没有任何可参照的单位来源**。猜一个写死在界面上比不写更糟：
 * 它会让人以为「到了 200ml」，而实际停在哪并不确定。
 * 这条锚点守两件事：
 *   ① 界面文案不得把 amount 当毫升（不许出现「毫升」「ml」与目标值拼接）；
 *   ② 必须保留「单位以账单为准」这句免责，以及原始回报的展示。 */
const appTextBare = stripComments(app);
const claimsMl = /已出\s*'?\s*\+\s*s\.amount\s*\+\s*'?\s*(ml|毫升)/.test(appTextBare)
  || /本次\s*'?\s*\+\s*\(r\.amount[^)]*\)\s*\+\s*'?\s*(ml|毫升)/.test(appTextBare);
console.log('  界面不把 amount 当毫升         =', !claimsMl);
if (claimsMl) fail('界面又把 amount 直接拼成「毫升」了 —— 单位未经证实，必须写「以账单为准」');
const hasUnitDisclaimer = appTextBare.indexOf('单位以胖乖账单为准') >= 0
  || appTextBare.indexOf('单位以账单为准') >= 0;
console.log('  保留「单位以账单为准」说明      =', hasUnitDisclaimer);
if (!hasUnitDisclaimer) fail('放水结束/说明里要写明「单位以胖乖账单为准」，不能让人以为是毫升');

/* 到量后必须继续盯一段，把停阀后结算的用量取回来。
 * 否则 resolve 时 r.amount 还是停止前的旧值，界面和账单对不上。 */
has(water, 'const SETTLE_GAP = 5000;', 'water.js 停止后仍有观察窗口');
const settleGate = /const settlePending = stopSent && settleUntil && Date\.now\(\) < settleUntil/.test(water);
console.log('  status 3/5 先到也不提前收工     =', settleGate);
if (!settleGate) fail('watchVolume 必须在发停止后继续盯 SETTLE_GAP，不能一看到 status 3/5 就 resolve');

/* 用量只增不减：平台偶尔回旧的 0，不能把界面数字打回去 */
const monotonic = /if \(s\.amount > lastAmount\) lastAmount = s\.amount/.test(water);
console.log('  用量单调递增（不回退）          =', monotonic);
if (!monotonic) fail('watchVolume 要保证 amount 不回退（平台可能回旧的 0）');

const waterBare = stripComments(water);

/* ① 结算的界面函数必须彻底消失（剥注释后 0 命中）。 */
['openSettle', 'endWaterAndSettle', 'settleMode', 'setSettleMode', 'paintMode']
  .forEach(name => {
    const hit = appBare.indexOf(name) >= 0;
    console.log('  app.js 已无 ' + name.padEnd(18) + '=', !hit);
    if (hit) fail('app.js 里还残留 ' + name + '（结算已整块移除，留着运行到就是 TypeError）');
  });
/* createOrder 在 water.js 里刻意保留（协议记录），但界面绝不能调用它。 */
const uiCallsOrder = /AUTH[^;]*createOrder|WATER\.createOrder/.test(appBare);
console.log('  界面不再调 createOrder        =', !uiCallsOrder);
if (uiCallsOrder) fail('app.js 还在调 WATER.createOrder（结账要签约支付宝免密，已按用户要求移除）');

/* ② 新语义必须写对：unlock 不是开阀，文案不能说「正在出水 / 已开阀」。 */
has(app, '已解锁。现在去机器出水口按一下', 'app.js 文案说明要去机器上按');
has(water, '请在出水口处点按开始接水', 'water.js 记录了官方原文依据');
const badClaim = /已开阀，可以接水了|已经开启了.*正在出水/.test(appBare);
console.log('  不再声称「已开阀/正在出水」  =', !badClaim);
if (badClaim) fail('app.js 又出现「已开阀 / 正在出水」的文案（手机只能解锁，出水要人在机器上按）');

/* ③ v1.1.60 诚实版：防忘关 guard、停止只用 goodsId、绝不换算毫升。 */
has(water, 'function watchVolume(', 'water.js watchVolume');
has(water, 'function endWaterTarget(', 'water.js 停止发命令');
has(water, "return call('goods/endWater', { goodsId: String(goodsId) });", '停止用 goodsId');
has(app, 'WATER.watchVolume(', 'app.js 用 watchVolume');
has(idx, 'id="waterTarget"', 'index.html 最长放水 chips');
has(water, "const K_GUARD = 'xxmu_water_guard';", 'water.js 防忘关 pref 键');
has(water, 'function guardSec()', 'water.js guardSec');
has(water, 'function setGuardSec(', 'water.js setGuardSec');
has(water, 'function startClock()', 'water.js 防忘关起表');
has(water, 'elapsedMs >= guardMs', 'water.js 防忘关超时主触发');
has(water, 'setTimeout(tick, FIRST_GAP)', 'water.js 轮询循环');
has(app, '我已按下出水键', 'app.js 手动起表兜底按钮');
has(idx, 'data-sec="0"', 'index.html 档位是秒而非毫升');
/* 云端实锤放水途中无实时量、无定量入参：假系数 / 计时换算 / 到量自停全部退役
   （用户 m14830 禁止由 400↔1600 反推系数）。 */
['AMOUNT_ML', 'volumePlan', 'PRICE_HOT', 'PRICE_PURE', 'targetMl', 'setTargetMl',
 'flowRate', 'setFlowRate', 'unitYuan', 'K_RATE', 'K_UNIT', 'K_TARGET'].forEach(name => {
  const hit = waterBare.indexOf(name) >= 0;
  console.log('  water.js 已无 ' + name.padEnd(14) + '=', !hit);
  if (hit) fail('water.js 还残留 ' + name + '（v1.1.60 已删假系数/计时换算）');
});
['到量会自动停', '计时估算', 'WATER.volumePlan(', 'WATER.targetMl('].forEach(t => {
  const hit = appBare.indexOf(t) >= 0;
  console.log('  app.js 已无 ' + t.padEnd(18) + '=', !hit);
  if (hit) fail('app.js 还残留「' + t + '」（v1.1.60 不再承诺按量自停）');
});

/* ④ 自动重绑：只在明确的平台拒绝时重试，余额/签约类错误不许重试。 */
has(water, 'function unlockWithRebind(', 'water.js unlockWithRebind');
has(water, "const RETRY_CODES = ['-1', '-19'];", 'water.js 重试码表');
const retryGuarded = waterBare.indexOf('RETRY_CODES.indexOf(code) >= 0') > 0;
console.log('  重试只认明确拒绝码          =', retryGuarded);
if (!retryGuarded) fail('unlockWithRebind 必须按 RETRY_CODES 白名单判断，不能任何错误都重试');
/* 重绑后按**同名出水口**取新 skuId，不能按数组下标（冷/热顺序会变）。 */
const byName = waterBare.indexOf("fns.filter(x => x.name === wantName)[0]") > 0;
console.log('  重绑后按同名口取 skuId      =', byName);
if (!byName) fail('重绑后必须按出水口名字匹配（按顺序会开到另一个口）');

/* ⑤ 老 pref 要主动清掉，不能让 one/two 一直躺在存储里。 */
has(water, 'function clearLegacyMode()', 'water.js clearLegacyMode');
has(app, 'WATER.clearLegacyMode', 'app.js 主动清老 pref');

// ---- v1.1.17：换成自有域名 www.xxmuhelper.top ----
/* 换域名这一批的风险是「改漏一处」：BASE 有五个入口（前端两处 + Java 一处 +
 * 两个 tools 脚本），漏掉任何一处，就会出现「App 能连、但图片裂/公告发不出去」
 * 这种半残状态，而每一处单独看都是好的。
 *
 * 还有一条更危险的：域名没签发就出包 = 全校连不上。所以这里同时守
 * 「新域名用对了」和「旧域名没被误删成回滚口」两件事。 */
console.log('\nv1.1.17 checkpoints:');

/* v1.1.17 改为双入口 + 自动回退（不是把 BASE 换成一个新域名）。
 *
 * 为什么不再是「五处都写同一个新域名」：2026-11-04 真实事故——新域名证书、
 * 服务器、公共 DNS 全绿，但学生校园网 DNS（111.6.174.198）当时还查不到，
 * 更新了的学生一联网全部连不上。现在两个地址都试，谁通走谁。 */
const NEWHOST = 'https://www.xxmuhelper.top';
const OLDHOST = 'https://xxmu-auth.pages.dev';
const authJs = read('web/auth.js');
const authJsBare = stripComments(authJs);
has(authJsBare, "const HOSTS = ['" + NEWHOST + "', '" + OLDHOST + "']", 'auth.js 双入口 HOSTS');
has(authJsBare, 'function fetchAny(', 'auth.js fetchAny');
has(authJsBare, "return typeof raw === 'string' && raw.indexOf('ERR:') === 0;", 'auth.js isNetFail 判定');
has(authJsBare, 'function baseNow()', 'auth.js baseNow');
/* 反向：不许再出现「只写一个新域名、没有回退」的老形态。 */
const singleHost = /const BASE = 'https:\/\/www\.xxmuhelper\.top';/.test(authJsBare);
console.log('  auth.js 不再是单域名常量          =', !singleHost);
if (singleHost) fail('auth.js 又退回单域名常量了（换域名必须带 pages.dev 回退）');

/* BASE 必须是 getter：app.js 有 5 处 `AUTH.BASE` 属性用法，
 * 改成函数会在业务逻辑之前抛 TypeError（v1.1.12 事故）。 */
const baseGetter = /Object\.defineProperty\(api,\s*'BASE'/.test(authJsBare);
console.log('  AUTH.BASE 是 getter 属性          =', baseGetter);
if (!baseGetter) fail('AUTH.BASE 必须是 getter 属性，不能改成函数');
const baseAsFn = /AUTH\.BASE\s*\(\s*\)/.test(authJsBare);
console.log('  auth.js 无 AUTH.BASE() 调用       =', !baseAsFn);
if (baseAsFn) fail('auth.js 里出现 AUTH.BASE() —— 属性被当函数调');

/* 图片地址必须走 AUTH.Photos.url（内部用 baseNow），不能写死域名，
 * 否则校园 DNS 没刷到的学生会看到一整面裂图。 */
has(stripComments(read('web/wiki.js')), 'AUTH.Photos.url(', 'wiki.js 图片走 AUTH');

/* Java 侧同样要双入口。 */
has(mact, 'private static final String[] BASES', 'MainActivity 双入口 BASES');
has(mact, 'private String uploadAny(', 'MainActivity uploadAny');
const javaSingle = /private static final String BASE = "https/.test(mact);
console.log('  Java 不再是单域名常量              =', !javaSingle);
if (javaSingle) fail('MainActivity 又退回单域名 BASE（必须双入口 + uploadAny 回退）');
/* 回退判据必须和 JS 同源：只有 ERR: 前缀才换。 */
const javaErrGate = /!out\.startsWith\("ERR:"\)/.test(mact);
console.log('  Java 只用 ERR: 前缀判网络失败      =', javaErrGate);
if (!javaErrGate) fail('MainActivity 的回退判据必须是 "ERR:" 前缀，不能见错就换');

/* 回滚口必须写明：pages.dev 是 Pages 自带子域，永远有效。 */
const rollbackOk = /pages\.dev/.test(read('HANDOFF.md'));
console.log('  HANDOFF 里留了回滚说明              =', rollbackOk);
if (!rollbackOk) fail('HANDOFF.md 里要写明「pages.dev 永远可用，是回滚口」');

// ---- v1.1.18：官网（Pages 静态页）+ API 代理共存 ----
/* 这一批的核心风险是「路由分离被改回去」。
 * _worker.js 原来会接管**所有**请求一律转发到 workers.dev，
 * 那样 dist/index.html 永远不会被访问到 —— 浏览器打开首页拿到的是 JSON。
 * 这个错误不会报错，只会让人以为「部署没生效」。 */
console.log('\nv1.1.18 checkpoints:');

const pageWorker = read('server/pages/dist/_worker.js');
const pageWorkerBare = stripComments(pageWorker);
const site = (() => {
  try { return read('server/pages/dist/index.html'); } catch (e) { return ''; }
})();

has(pageWorkerBare, "p.indexOf('/v1/') === 0", 'worker 只把 /v1/ 当接口');
has(pageWorkerBare, 'env.ASSETS.fetch(request)', 'worker 静态资源走 ASSETS');
/* 反向：不许再出现「无条件把所有请求都转发」的老形态。 */
const blindProxy = /const target = UPSTREAM \+ u\.pathname \+ u\.search;/.test(pageWorkerBare)
  && !/if \(!apiPath\)/.test(pageWorkerBare);
console.log('  worker 不是无条件全量代理        =', !blindProxy);
if (blindProxy) fail('_worker.js 又变成把所有请求都转发到上游了（官网首页会被抢走）');
/* 404 那条：不存在的路径不能回落成 200。 */
has(pageWorkerBare, "status: 404", 'worker 不存在的静态路径回 404');
const isHomeGate = /const isHome = \(p === '\/' \|\| p === '\/index\.html'\)/.test(pageWorkerBare);
console.log('  worker 区分首页与深层路径        =', isHomeGate);
if (!isHomeGate) fail('_worker.js 要把 / 和 /index.html 当首页，其它路径回落 HTML 时判 404');

/* 官网本体：必须存在、必须有下载入口、且零外部依赖。 */
console.log('  index.html 体积                  =', site.length);
if (site.length <= 8000) fail('server/pages/dist/index.html 不存在或太小（' + site.length + ' 字节）');
has(site, 'id="dlBtn"', '官网有下载按钮');
has(site, 'href="/v1/apk"', '下载指向 /v1/apk');
has(site, '1097668324', '官网写了 QQ 群号');
has(site, 'id="mVer"', '官网版本号由接口填充');
/* 版本号不许写死：写死就会出现「官网说旧版本、实际已更新」。 */
const hardVer = /id="mVer">v[\d.]+</.test(site);
console.log('  官网版本号没有写死                =', !hardVer);
if (hardVer) fail('官网把版本号写死了（必须由 /v1/config 填充，否则发版后会两处数字不一致）');
/* 零外部依赖：不引 CDN / 外链字体 / 外链图标。断网也要能打开。
 *
 * 判据必须区分两类：
 *   · `src=` 与 `<link href=>` —— 页面**运行时要去取**的资源，断网就坏，一律禁。
 *   · 普通 `href=` —— 只是超链接，点了才请求；指 GitHub / QQ 是正常的，
 *     断网也不会让页面坏掉，反而漏掉这些才是问题（v1.1.20 加了联系方式卡）。
 * 上一版把两类混为一谈，加了 GitHub 链接就误报「引用了外部资源」。 */
const resRefs = site.match(/(?:src|<link[^>]*href)\s*=\s*["']https?:\/\/[^"']+/gi) || [];
console.log('  官网外链资源引用数                =', resRefs.length);
if (resRefs.length) fail('官网用 src/link 引了外部资源（断网会坏、也可能被墙）：'
  + resRefs.slice(0, 3).join(', '));
/* 超链接白名单：只允许指向自有站点、GitHub、QQ、邮箱、mailto。 */
const badLinks = (site.match(/href\s*=\s*["'](https?:\/\/[^"']+)/gi) || [])
  .map(s => s.replace(/^href\s*=\s*["']/i, ''))
  .filter(u => !/^https?:\/\/(?:www\.)?(?:xxmuhelper\.top|xxmu-auth\.pages\.dev|github\.com|qm\.qq\.com|wpa\.qq\.com)/.test(u));
console.log('  超链接均指向白名单域名            =', badLinks.length === 0);
if (badLinks.length) fail('官网有不认识的超链接：' + badLinks.slice(0, 3).join(', '));

/* 官网与 App 同源验收（v1.1.56 改版）。
 * 旧判据要求官网和 web/app.css 共用「西部涂鸦 --paper/--ink/--red/--mist」；
 * 这一版按 YG 指令把官网也重做成 NOVA「万象舱」，经典皮肤仍留在 app.css 里
 * 给用户切回去，所以两边不再是同一套旧令牌。
 * 新判据 = 官网真源 site-style.css 与 NOVA 覆盖层 nova-skin.css 共用同一套
 * 冷瓷白/舷窗/霓虹令牌，且内联样式与真源逐字一致（tools/apply_site_style.py）。 */
const appCss = read('web/app.css');
const novaCss = read('web/nova-skin.css');
const siteCss = read('design/sketch/site-style.css');
const tokOf = (src, name) => {
  const m = src.match(new RegExp(name.replace(/[-]/g, '\\-') + '\\s*:\\s*([^;}]+)'));
  return m ? m[1].trim() : null;
};
/* 官网真源用 --shell/--glass/--cyan，App 覆盖层用 --n-shell/--n-glass/--n-cyan，
 * 名称带前缀但值必须逐字相同，这才叫同源。 */
const NOVA_PAIRS = [['--shell', '--n-shell'], ['--glass', '--n-glass'],
  ['--cyan', '--n-cyan'], ['--coral', '--n-coral'], ['--violet', '--n-violet'],
  ['--coin', '--n-coin'], ['--brass', '--n-brass'], ['--tape', '--n-tape']];
const novaDiff = NOVA_PAIRS.filter(([a, b]) => {
  const x = tokOf(siteCss, a), y = tokOf(novaCss, b);
  return !x || !y || x.toLowerCase() !== y.toLowerCase();
});
const sameSkin = novaDiff.length === 0;
console.log('  官网与 App 共用同一套 NOVA 令牌  =', sameSkin,
  novaDiff.length ? ('差: ' + novaDiff.map(p => p[0]).join(',')) : '');
if (!sameSkin) fail('官网与 NOVA 覆盖层令牌不同源（对不上：' + novaDiff.map(p => p[0]).join(', ') + '）');
/* 真源注释里含字面量 "<style>…</style>"，按 <head> 内首尾标签取整段 */
const headHtml = site.slice(0, site.toLowerCase().indexOf('</head>'));
const sOpen = headHtml.toLowerCase().indexOf('<style>');
const sClose = headHtml.toLowerCase().lastIndexOf('</style>');
const siteInline = sOpen >= 0 && sClose > sOpen ? headHtml.slice(sOpen + 7, sClose).trim() : '';
const siteSame = siteInline === siteCss.trim();
if (!siteSame) fail('官网内联样式与 design/sketch/site-style.css 真源不一致（跑 tools/apply_site_style.py）');
console.log('  官网内联样式 = 真源逐字一致        =', siteSame);
/* 经典皮肤必须还在，否则用户切不回去 */
if (!/--paper\s*:/.test(appCss)) fail('app.css 的经典皮肤令牌被误删，用户切不回经典');
console.log('  经典皮肤可回退（--paper 仍在 app.css）=', /--paper\s*:/.test(appCss));

/* ---- 官网深色档（紫夜舱）必须与 App 深色档同源 ----
 * 官网跟 App 一样有浅/深两档。浅色档已由上面的 NOVA_PAIRS 验过，
 * 这里再验深色档：App 的 html[data-skin="nova"][data-theme="dark"] 块
 * 与官网的 @media (prefers-color-scheme:dark) 块令牌必须逐字相同，
 * 否则官网深色会长成另一套颜色，跟 App 对不上。 */
const darkSeg = (src, marker) => {
  const i = src.indexOf(marker);
  return i < 0 ? '' : src.slice(i, i + 2000);
};
const tokMap = (src) => {
  const out = {};
  const re = /(--[a-z0-9-]+)\s*:\s*([^;}]+)/g;
  let m;
  while ((m = re.exec(src))) out[m[1]] = m[2].trim().toLowerCase();
  return out;
};
const appDarkTok = tokMap(darkSeg(novaCss, 'html[data-skin="nova"][data-theme="dark"]{\n'));
const siteDarkTok = tokMap(darkSeg(siteCss, '@media (prefers-color-scheme:dark)'));
const DARK_PAIRS = [['--n-shell', '--shell'], ['--n-shell-2', '--shell2'],
  ['--n-glass', '--glass'], ['--n-glass-deep', '--glass-deep'],
  ['--n-ink', '--ink'], ['--n-ink-2', '--ink2'], ['--n-ink-3', '--ink3'],
  ['--n-coral', '--coral'], ['--n-cyan', '--cyan'], ['--n-violet', '--violet'],
  ['--n-coin', '--coin'], ['--n-grass', '--grass'], ['--n-orange', '--orange'],
  ['--n-brass', '--brass'], ['--n-brass-2', '--brass2'], ['--n-mist', '--mist'],
  ['--n-tape', '--tape'], ['--n-tape-2', '--tape2'], ['--n-tape-ink', '--tape-ink']];
const darkDiff = DARK_PAIRS.filter(([a, b]) => !appDarkTok[a] || !siteDarkTok[b]
  || appDarkTok[a] !== siteDarkTok[b]);
const sameDark = darkDiff.length === 0;
console.log('  官网深色档 = App 紫夜舱同源       =', sameDark,
  darkDiff.length ? ('差: ' + darkDiff.map(p => p[0]).join(',')) : '');
if (!sameDark) fail('官网深色档与 App 深色档不同源（对不上：' + darkDiff.map(p => p[0]).join(', ') + '）');
/* 深色档不许纯黑，也不许掉回旧深棕紫 */
if (!siteDarkTok['--shell'] || siteDarkTok['--shell'] === '#000000') fail('官网深色档底色是纯黑');
if (!siteDarkTok['--shell'] || siteDarkTok['--shell'] === '#3b3225') fail('官网深色档掉回旧深棕紫');
if (!siteDarkTok['--cyan'] || siteDarkTok['--cyan'] !== '#9e8cff') fail('官网深色档主光不是紫罗兰');

// ---- v1.1.19：微信内置浏览器的下载提示 ----
/* 真机实测：微信里点下载会被拦截，但会弹「在浏览器中打开」。
 * 拦截是微信自身的策略，绕不过去；能做的是把「点哪里」写在页面上，
 * 免得新生以为打不开就退出。
 * 三条硬约束：
 *   ① 说明只能对微信显示（ua 判 micromessenger/wxwork），普通浏览器不许看到；
 *   ② 不许为了「绕过」去改下载链接——/v1/apk 在微信里也照样跳，
 *      假装能绕过去只会让人点到更奇怪的地方；
 *   ③ 文案里必须出现「在浏览器中打开」这几个字，那是用户唯一要点的东西。 */
console.log('\nv1.1.19 checkpoints:');
const siteBare = stripComments(site);
const hasWxBlock = /id="wxTip"/.test(site);
console.log('  官网有微信环境提示块              =', hasWxBlock);
if (!hasWxBlock) fail('官网缺 #wxTip：微信里点下载会被拦，页面上要告诉用户点哪里');
const wxHidden = /#wxTip\{[^}]*display:none/.test(siteBare);
console.log('  提示默认隐藏（非微信看不到）      =', wxHidden);
if (!wxHidden) fail('#wxTip 默认必须 display:none，否则普通浏览器用户也会看到一段和他们无关的话');
const wxUa = /micromessenger\|wxwork/i.test(siteBare);
console.log('  用 UA 判微信环境                  =', wxUa);
if (!wxUa) fail('要用 /micromessenger|wxwork/i 判环境（企业微信也要算，它也拦 APK）');
const wxShow = /wxTip\.className = 'show'/.test(siteBare);
console.log('  命中才加 .show                    =', wxShow);
if (!wxShow) fail('微信环境检测命中后要 wxTip.className = \'show\'');
const wxWords = site.indexOf('在浏览器中打开') >= 0;
console.log('  文案写明「在浏览器中打开」        =', wxWords);
if (!wxWords) fail('提示里要出现「在浏览器中打开」，那是用户唯一需要点的东西');
/* 反向：不许为了绕微信去改下载链接（/v1/apk 必须保持原样）。 */
const dlOk = /<a class="btn" id="dlBtn" href="\/v1\/apk"/.test(site);
console.log('  下载链接没有被改成「微信专用版」  =', dlOk);
if (!dlOk) fail('下载按钮保持 href="/v1/apk"；微信拦不拦是它的事，我们不去猜绕过链接');

// ---- v1.1.20：官网改版（界面示意图 + 联系方式） ----
/* 这一批的风险是「图片 404」和「联系方式漏写 https://」。
 * 图片 404 在本地看不见（文件在），部署后路径不对就是一片破图；
 * 联系方式写成相对路径，用户点进去会跳到自家域名下 404。
 * 两者都不报错，只能靠静态断言 + 逐文件存在性检查挡住。 */
console.log('\nv1.1.20 checkpoints:');

const IMG_DIR = 'server/pages/dist/img';
const IMG_FILES = ['logo.svg', 'shot-kb.svg', 'shot-learn.svg', 'shot-water.svg'];
IMG_FILES.forEach(n => {
  const p = path.join(root, IMG_DIR, n);
  const exists = fs.existsSync(p) && fs.statSync(p).size > 200;
  console.log('  ' + n.padEnd(16) + ' 存在且非空 =', exists);
  if (!exists) fail(IMG_DIR + '/' + n + ' 不存在或太小（官网会显示破图）');
});

/* 页面里引用的每个示意图路径都必须真的存在 —— 少一个就是破图。
 * v1.1.54c：三张示意图内联进 index.html（首页请求数 5→2，解决跨洋往返）；
 * v1.1.56 NOVA 换肤时改成外链 img/shot-*.svg（相对路径，file:// 本地渲染
 * 与 Pages 线上都成立），所以断言要同时认绝对 /img/ 与相对 img/。
 * 注：内联的旧版 <svg class="shot"> 已由 tools/apply_site_shots.py 换成外链。 */
const imgRefs = [...new Set((site.match(/[a-z0-9-]+\.svg/g) || [])
  .map(n => (site.includes('img/' + n) ? 'img/' + n : n)))]
  .filter(n => /img\//.test(n));
const inlineShots = (site.match(/<svg class="shot"/g) || []).length;
console.log('  官网引用图片数                    =', imgRefs.length + '（外链） / ' + inlineShots + '（内联）');
if (inlineShots < 3 && imgRefs.length < 3) fail('官网至少应有三张界面示意图（内联或 /img/ 外链均可）');
imgRefs.forEach(r => {
  const p = path.join(root, IMG_DIR, r.replace(/^.*img\//, ''));
  if (!fs.existsSync(p)) fail('官网引用了不存在的图片 ' + r);
});

/* SVG 必须是合法 XML 结构 —— 曾因 defs 写在 <svg> 外面导致整张图
 * 报「error on line 1 at column 572: Unexpected token: <」，页面上是空白。 */
IMG_FILES.forEach(n => {
  const s = fs.readFileSync(path.join(root, IMG_DIR, n), 'utf8').trim();
  const opens = (s.match(/<svg/g) || []).length;
  const headOk = s.startsWith('<svg');
  console.log('  ' + n.padEnd(16) + ' 单个 svg 根元素 =', opens === 1 && headOk);
  if (opens !== 1 || !headOk) fail(IMG_DIR + '/' + n + ' 必须以单个 <svg> 开头（defs 要放在 svg 内部）');
});

/* 联系方式：QQ 号、GitHub 必须是完整的 https 绝对链接。 */
has(site, '692962849', '官网写了作者 QQ');
has(site, 'https://github.com/cyanheee/xxmu-helper', '官网写了 GitHub 绝对链接');
has(site, '1097668324', '官网写了群号');
const relGh = /href="(?!https?:\/\/)github\.com/.test(site);
console.log('  没有相对的 github.com 链接        =', !relGh);
if (relGh) fail('官网里出现 href="github.com/..."（缺 https:// 前缀，点进去会 404）');

/* 图片必须如实标明是示意图，不许暗示是真机截图。 */
const honestShot = site.indexOf('示意图') >= 0;
console.log('  图片标注为「示意图」              =', honestShot);
if (!honestShot) fail('界面图是代码绘制的示意图，页面必须如实标注，不能写成真机截图');

// ---- v1.1.22：我的待办（自建，纯本地） ----
/* 这一批的失败方式同样是静默的：脏数据把整份清空、读失败显示成「你没有待办」、
 * 日期只校验格式不校验真实性。三条都在 tools/test_mytodo.js 里有行为断言，
 * 这里再加静态锚点，防止以后「顺手简化」把它们改回去。 */
console.log('\nv1.1.22 checkpoints:');

const mytodo = read('web/mytodo.js');
has(mytodo, 'function safeDue(', 'mytodo 日期真实性校验');
/* 反向断言：不许再出现「只靠正则就认日期」的写法。
 * 这正是 test_mytodo 的 [2] 组抓出来的那个洞（2026-13-45 能存进去）。 */
const looseDue = /due:\s*\/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\/\.test/.test(mytodo);
console.log('  没有「只验格式」的日期校验      =', !looseDue);
if (looseDue) fail('mytodo.js 又用纯正则验日期了（2026-13-45 会存进去，排序会 NaN）');
has(mytodo, 'LAST_ERR', 'mytodo 读失败原因');
has(mytodo, 'function readErr()', 'mytodo readErr 导出');
/* 脏数据只丢单条：norm 返回 null 时 continue，不 return [] */
const dropAll = /for \(const x of arr\) \{\s*const n = norm\(x\);\s*if \(!n\) return \[\];/.test(mytodo);
console.log('  脏记录不会清空整份              =', !dropAll);
if (dropAll) fail('mytodo.js 里一条脏记录就 return []，会把用户记的东西全丢掉');

has(idx, 'id="myTodoCard"', 'index.html 待办卡');
has(idx, 'id="myTodoAdd"', 'index.html 加一条按钮');
has(idx, 'id="myTodoList"', 'index.html 待办列表容器');
has(idx, 'id="myTodoCount"', 'index.html 待办计数');
has(idx, 'src="mytodo.js"', 'index.html 引入 mytodo.js');
/* 顺序：mytodo.js 必须在 app.js 之前 —— app.js 末尾 init 时要用它。 */
const iTodo = idx.indexOf('src="mytodo.js"');
const iApp = idx.indexOf('src="app.js"');
console.log('  mytodo.js 排在 app.js 之前      =', iTodo > 0 && iApp > 0 && iTodo < iApp);
if (!(iTodo > 0 && iApp > 0 && iTodo < iApp)) fail('mytodo.js 必须写在 app.js 前面（app.js 末尾会调 MYTODO.init）');
has(app, "if (typeof MYTODO !== 'undefined') MYTODO.init();", 'app.js 初始化 MYTODO');
/* 待办卡 v1.1.28 起改为「点头部小按钮 → 半框弹窗」承载：
 * 卡片 DOM 常驻 #toolPark（display:none），openToolCard 把它搬进 #sheet。
 * 位置断言从「排在 hwlist 之前」改成「toolPark 存在 + 入口按钮存在」。 */
const iHw = idx.indexOf('id="hwlist"');
const iCard = idx.indexOf('id="myTodoCard"');
const hasToolPark = idx.indexOf('id="toolPark"') >= 0;
const hasEntry = idx.indexOf('id="todoEntry"') >= 0 && idx.indexOf('id="focusEntry"') >= 0;
console.log('  待办/番茄钟停车场+入口按钮      =', hasToolPark && hasEntry && iCard > 0 && iHw > 0);
if (!hasToolPark) fail('index.html 缺 #toolPark（v1.1.28 半框承载的卡片住处）');
if (!hasEntry) fail('index.html 缺待办/番茄钟入口按钮（todoEntry/focusEntry）');
has(app, 'function openToolCard(', 'app.js 有 openToolCard');
has(app, 'function parkTools()', 'app.js 有 parkTools');
has(app, 'function paintToolEntries()', 'app.js 有入口状态字');
has(app, "openToolCard('myTodoCard')", '待办入口绑了 openToolCard');
has(app, "openToolCard('focusCard')", '番茄钟入口绑了 openToolCard');
/* closeSheet 必须负责把卡搬回停车场，否则下次打开 sheet 会把卡留在里面 */
const csIdx = app.indexOf('function closeSheet()');
const csChunk = app.slice(csIdx, csIdx + 300);
has(csChunk, 'parkTools()', 'closeSheet 里调 parkTools');
/* styles：三态视觉必须能区分（未完成 / 已完成删除线 / 过期红） */
const cssTxt = read('web/app.css');
has(cssTxt, '.mtd.done .mtd-text', '已完成有删除线样式');
has(cssTxt, '.mtd-due.red', '过期日期有红色样式');
has(cssTxt, '.mtd-cb.on', '勾选态有样式');

// ---- v1.1.26：专注计时（纯本地 + Web Audio 白噪音） ----
console.log('\nv1.1.26 checkpoints:');
const focus = read('web/focus.js');
has(idx, 'id="focusCard"', 'index.html 专注计时卡');
has(idx, 'src="focus.js"', 'index.html 引入 focus.js');
has(focus, 'const FOCUS = (() => {', 'focus.js 模块包裹');
/* 计时必须用「结束时间戳」而不是每秒 +1，锁屏/切后台回来才准。 */
has(focus, 'RT.endAt', 'focus 番茄钟用结束时间戳');
has(focus, 'RT.startAt', 'focus 正计时用开始时间戳');
has(focus, 'function makeNoiseBuffer(', 'focus 白噪音合成 buffer');
has(focus, "AudioContext || window.webkitAudioContext", 'focus 用 Web Audio，不引音频文件');
has(focus, 'function stats(', 'focus 专注统计');
has(app, "if (typeof FOCUS !== 'undefined') FOCUS.init();", 'app.js 初始化 FOCUS');
/* v1.1.28：入口小字需要 remain/fmt/load，focus 必须导出 remain */
has(focus, 'remain,', 'focus.js 导出 remain');
/* 顺序：focus.js 在 app.js 之前（app.js 末尾 init 要用）。 */
const iFocus = idx.indexOf('src="focus.js"');
console.log('  focus.js 排在 app.js 之前        =', iFocus > 0 && iApp > 0 && iFocus < iApp);
if (!(iFocus > 0 && iApp > 0 && iFocus < iApp)) fail('focus.js 必须写在 app.js 前面（app.js 末尾会调 FOCUS.init）');
/* 白噪音必须合成，不许引外部音频文件（零外部依赖红线）。 */
const extAudio = /\.(mp3|wav|ogg|m4a)["']/.test(focus);
console.log('  没有引外部音频文件              =', !extAudio);
if (extAudio) fail('focus.js 引了外部音频文件（白噪音应 Web Audio 合成）');

// ---- v1.1.27：课程提醒（课前 N 分钟本地通知，Java AlarmManager） ----
console.log('\nv1.1.27 checkpoints:');
const reminder = read('web/reminder.js');
has(idx, 'id="remindCard"', 'index.html 课程提醒卡');
has(idx, 'id="remindSet"', 'index.html 提醒设置按钮');
has(idx, 'src="reminder.js"', 'index.html 引入 reminder.js');
has(reminder, 'const REMINDER = (() => {', 'reminder.js 模块包裹');
has(reminder, 'Host.scheduleReminders', 'reminder 调 Java scheduleReminders');
has(reminder, 'Host.cancelReminders', 'reminder 调 Java cancelReminders');
has(reminder, 'courseDate(', 'reminder 有课程时间计算');
has(reminder, 'startTimeOf(', 'reminder 有作息起点解析');
has(app, "if (typeof REMINDER !== 'undefined') REMINDER.init();", 'app.js 初始化 REMINDER');
has(app, "if (typeof REMINDER !== 'undefined') REMINDER.refresh();", 'app.js load() 后重挂提醒');
/* 顺序：reminder.js 在 app.js 之前（app.js 末尾 init 要用）。 */
const iRemind = idx.indexOf('src="reminder.js"');
console.log('  reminder.js 排在 app.js 之前     =', iRemind > 0 && iApp > 0 && iRemind < iApp);
if (!(iRemind > 0 && iApp > 0 && iRemind < iApp)) fail('reminder.js 必须写在 app.js 前面（app.js 末尾会调 REMINDER.init）');
/* 提醒必须由系统闹钟（Java）触发，前端只算时间戳，不做 setInterval 轮询。 */
if (/setInterval\s*\(/.test(reminder)) fail('reminder.js 不该用 setInterval 轮询（闹钟在 Java 侧挂）');

// ---- v1.1.29：开关切换后入口行状态要刷新 ----
/* 用户报障：点开启后「外面还是显示未开启」。根因是 sw.onchange / sel.onchange
 * 只调 apply() 没调 paint()，入口行的 #remindStat 不刷新。锚点：两个 onchange
 * 里必须各有一句 paint()。 */
console.log('\nv1.1.29 checkpoints:');
const swChunk = reminder.slice(reminder.indexOf('sw.onchange'), reminder.indexOf('sw.onchange') + 220);
const selChunk = reminder.slice(reminder.indexOf('sel.onchange'), reminder.indexOf('sel.onchange') + 220);
has(swChunk, 'paint()', '开关 onchange 里刷新入口状态');
has(selChunk, 'paint()', '提前量 onchange 里刷新入口状态');
has(reminder, 'if (typeof parkTools === \'function\') parkTools();', 'reminder 设置前先 parkTools');

// ---- v1.1.30：宿舍空调剩余度数（完美校园零鉴权接口） ----
console.log('\nv1.1.30 checkpoints:');
const elec = read('web/elec.js');
has(idx, 'id="elecCard"', 'index.html 宿舍空调独立入口卡');
has(idx, 'src="elec.js"', 'index.html 引入 elec.js');
has(elec, 'const ELEC = (() => {', 'elec.js 模块包裹');
has(elec, "CUSTOMER_CODE = '709'", 'elec 学校代码 709');
has(elec, 'getbindroom', 'elec 调 getbindroom');
has(elec, 'h5_getstuindexpage', 'elec 调 h5_getstuindexpage');
has(elec, 'findAircon', 'elec 有筛空调房间');
has(elec, 'function goPay(', 'elec 有去缴费入口');
has(elec, "Host.openApp('com.newcapec.mobile.ncp')", 'elec 按包名拉起完美校园 App');
if (elec.indexOf('openUrl(PAY_URL)') >= 0 || elec.indexOf('window.open(PAY_URL') >= 0) fail('elec.js 不得再跳缴费 H5 PAY_URL（浏览器里是空白页）');
/* v1.1.36 起不再有「没查到绑定的宿舍房间」这句：没记住房间时直接进四级选择器。 */
has(app, "if (typeof ELEC !== 'undefined') ELEC.init();", 'app.js 初始化 ELEC');
/* 边界：不在 App 内做支付，只有「去缴费」跳官方。反向断言防改成内嵌支付。 */
if (/createOrder|orderNo|afterPay|paymentOrder/i.test(elec)) fail('elec.js 里出现支付/下单逻辑（应只跳官方，不在 App 内支付）');
/* 只读自己的学号，不提供输别人学号查的入口（account 只从 xxmu_user / 手填兜底读） */
if (/prompt\(/.test(elec)) fail('elec.js 不该用 prompt 输学号（只查软件登记的学号）');

// ---- v1.1.31：宿舍空调入口提为独立醒目卡（用户要求「放显眼一点」） ----
console.log('\nv1.1.31 checkpoints:');
has(idx, 'id="elecCard"', 'index.html 有 elecCard 入口卡');
has(idx, 'elec-entry-title', 'index.html 入口卡有标题区');
has(elec, "$('elecCard')", 'elec.js 绑定新入口卡 elecCard');
if (/id="rowElec"/.test(idx)) fail('index.html 里不该再保留旧的 rowElec 入口行');
if (!/elec-entry\{/.test(cssTxt)) fail('app.css 缺少 elec-entry 醒目卡样式');

// ---- v1.1.32：去缴费改拉起完美校园 App + 未绑房间指引（用户报「跳转完是空白网页」） ----
console.log('\nv1.1.32 checkpoints:');
has(elec, '打开完美校园 App', 'elec 缴费指引有「打开完美校园 App」按钮');
has(elec, "openApp('com.newcapec.mobile.ncp')", 'elec 走 Host.openApp 按包名拉起');
if (/intent:\/\/com\.newcapec|openapp:\/\//.test(elec)) fail('elec.js 不应再用 intent:// scheme（真机落空报「没有可用的浏览器」）');
has(elec, '浏览器里没有登录态', 'elec 空白页根因写进用户文案');
if (elec.indexOf('window.open(PAY_URL') >= 0 || elec.indexOf("openUrl(PAY_URL)") >= 0) fail('elec.js 不得再以任何方式打开 PAY_URL');
has(elec, '不退回第一个', 'findAircon 不再把普通电表当空调显示');
const mact32 = read('android/src/com/xxmu/helper/MainActivity.java');
has(mact32, 'getLaunchIntentForPackage', 'MainActivity 有 openApp 桥（按包名拉起 App）');

// ---- v1.1.35：课程提醒的 Java 侧链路（v1.1.27 起一直是死的，静态体检没拦住） ----
/* 事故复盘：reminder.js 写得完整、scheduleReminders/cancelReminders 桥也都在，
 * 但 AndroidManifest.xml 里没有 <receiver>，POST_NOTIFICATIONS 也没声明。
 * 于是 AlarmManager 到点广播无人接收、Android 13+ 连权限都拿不到，
 * 而这个文件当时只断言了「前端有没有写」，全是 true —— 全 PASS 的死功能。
 * 教训：跨语言链路必须两端都断言。断在 Java/manifest 那头，前端写再全也没用。 */
console.log('\nv1.1.35 checkpoints（提醒链路必须两端都在）:');
has(mani, 'android:name=".ReminderReceiver"', 'manifest 注册了 ReminderReceiver');
has(mani, 'android.permission.POST_NOTIFICATIONS', 'manifest 声明 POST_NOTIFICATIONS');
has(mani, 'android.permission.SCHEDULE_EXACT_ALARM', 'manifest 声明 SCHEDULE_EXACT_ALARM');
/* exported 必须是 false：提醒接收者只该由系统闹钟投递，外部 App 不许伪造课表通知 */
const rcvChunk = mani.slice(mani.indexOf('.ReminderReceiver') - 200, mani.indexOf('.ReminderReceiver') + 200);
if (!/android:exported="false"/.test(rcvChunk)) fail('ReminderReceiver 必须 android:exported="false"（否则外部 App 可伪造通知）');
/* Receiver 类文件本身要在 */
const rcvSrc = read('android/src/com/xxmu/helper/ReminderReceiver.java');
has(rcvSrc, 'extends BroadcastReceiver', 'ReminderReceiver 继承 BroadcastReceiver');
has(rcvSrc, 'createNotificationChannel', 'ReminderReceiver 建通知 channel（API 26+ 不建就静默不弹）');
/* Java 侧：精确闹钟被系统拒绝时要有非精确兜底，不然整批提示一条都挂不上。
 * 调度逻辑已抽到 ReminderScheduler（MainActivity 与 BootReceiver 共用一份），
 * 所以这两条断言看的是 ReminderScheduler 而不是 MainActivity。 */
const schedSrc = read('android/src/com/xxmu/helper/ReminderScheduler.java');
has(schedSrc, 'canScheduleExactAlarms', 'scheduleReminders 处理 Android 12+ 精确闹钟权限');
has(schedSrc, 'setAndAllowWhileIdle', 'scheduleReminders 有非精确兜底');
/* 重启后闹钟会被系统清空：必须有开机重挂链路，否则「头几天响，重启后再不响」 */
has(mani, 'RECEIVE_BOOT_COMPLETED', 'manifest 声明 RECEIVE_BOOT_COMPLETED');
has(mani, 'android:name=".BootReceiver"', 'manifest 注册 BootReceiver');
has(mani, 'android.intent.action.BOOT_COMPLETED', 'BootReceiver 监听开机广播');
has(mani, 'MY_PACKAGE_REPLACED', 'BootReceiver 监听自更新换包');
has(schedSrc, 'static void restore', 'ReminderScheduler 有重启重挂');
has(schedSrc, 'KEY_LIST', 'ReminderScheduler 把提醒列表落盘');
/* 调度只能有一份实现：MainActivity 里不许再自己构造闹钟 PendingIntent */
if (/getBroadcast\(\s*MainActivity\.this,\s*i\s*\+\s*1/.test(mact32)) fail('MainActivity 里还有第二份闹钟构造（应与 ReminderScheduler 共用）');
has(mact32, 'ReminderScheduler.schedule', 'MainActivity 调 ReminderScheduler.schedule');
has(mact32, 'ReminderScheduler.cancelAll', 'MainActivity 调 ReminderScheduler.cancelAll');

// ---- v1.1.36：宿舍空调只选一次房（用户：「每次点进去都要一遍遍选校区公寓楼层宿舍，很麻烦」） ----
/* 事故/体验背景：完美校园的 h5_getstuindexpage 只要服务端没有 bindroom，
 * 传 roomverify 也好、传完整四级参数也好，一律回「未绑定房间」——
 * 已实测 4 种参数形态都是这个结果，没有「只读按房间号查」的口子。
 * 于是改成：只让学生选一次，选完本地记住（xxmu_elec_room），之后点开直出度数；
 * 服务端登记丢了就按记住的房间自动重登记一次。 */
console.log('\nv1.1.36 checkpoints（宿舍空调只选一次）:');
/* 四级列表的接口和参数名是硬事实：buildid / floorid 小写，写错服务端会返回全校数据 */
has(elec, "'getzonelist'", 'elec 调 getzonelist 取校区');
has(elec, "'getbuildlist'", 'elec 调 getbuildlist 取公寓');
has(elec, 'buildid: buildid', 'elec getfloorlist 用 buildid（小写，写错会返回全校 221 条）');
has(elec, 'floorid: floorid', 'elec getroomnumlist 用 floorid');
/* roomverify 是 5 段 zoneid-buildid-unitid-floorid-roomnum，第 3 段为空 */
has(elec, "sel.z + '-' + sel.b + '--' + sel.f + '-' + sel.r", 'rvOf 拼 5 段 roomverify（第 3 段空）');
has(elec, 'function parseRv', 'parseRv 能从 roomverify 反解四级');
if (/sel\.z \+ '-' \+ sel\.b \+ '-' \+ sel\.f/.test(elec)) fail('elec.js 的 roomverify 拼错了段数（必须 5 段、第 3 段空）');
/* bindroom 六个参数缺一不可（实测少一个就报「必要请求参数缺失」） */
const bindChunk = elec.slice(elec.indexOf("cmd: 'bindroom'") - 120, elec.indexOf("cmd: 'bindroom'") + 260);
for (const p of ['account', 'roomverify', 'zoneid', 'buildid', 'floorid', 'roomnum']) {
  has(bindChunk, p + ':', 'bindroom 带上 ' + p);
}
/* 记住房间 → 下次不再问 */
has(elec, "K_ROOM = 'xxmu_elec_room'", 'elec 把选过的房间存本地（只选一次）');
has(elec, 'function savedRoom', 'elec 有读取已记住房间');
has(elec, 'if (saved) showRoom(acct, saved);', 'elec 有记住的房间就直查');
has(elec, 'else autoPick(acct);', 'elec 没记住房间才进选择器');
/* 服务端登记丢了要自动补，而不是把学生丢回选择器 */
has(elec, 'e.unbound', 'fetchRoom 能识别「未绑定房间」');
has(elec, '正在重新登记房间', '登记丢了自动重登记一次（不用重选）');
/* 楼层只列空调分表：照明表和空调用电不是一回事，混着列会误导 */
has(elec, 'function airconFloors', 'elec 楼层只留空调分表');
has(elec, 'elec-change', 'elec 有「换房间」入口');
/* 选择器 UI 与样式 */
has(idx, 'id="sh-body"', '选择器复用全局半框 #sh-body');
if (!/\.pick-grid\{/.test(cssTxt)) fail('app.css 缺少四级选择器样式 .pick-grid');
if (!/\.pick-cell\{/.test(cssTxt)) fail('app.css 缺少选择器单元格样式 .pick-cell');
if (!/\.elec-change\{/.test(cssTxt)) fail('app.css 缺少「换房间」小按钮样式');
/* 红线不变：仍然只读、仍然不在 App 内支付 */
if (/createOrder|orderNo|afterPay|paymentOrder/i.test(elec)) fail('elec.js 出现支付/下单逻辑（应只跳官方）');
if (/unbindroom'[\s\S]{0,200}for\s*\(/.test(elec)) fail('elec.js 不该批量解绑（只解绑自己刚换掉的那一间）');

// ---- v1.1.37：度数直接印在入口卡上 + 10 分钟自刷 + 手动刷新 ----
/* 用户原话：「可以把这个剩余度数显示在这个按钮的右边，然后再每过十分钟自动刷新，
 * 再加个手动刷新按钮」。这张卡在「校园事务」最上面，是学生最高频的一眼。
 * 要点：卡上的数字必须是「记住的那间房」的，换了房间不能还贴着旧度数（会算错电费）。 */
console.log('\nv1.1.37 checkpoints（空调度数印在入口卡上）:');
has(idx, 'id="elecEntryOdd"', '入口卡上有度数字段 #elecEntryOdd');
has(idx, 'id="elecEntrySub"', '入口卡上有副标题 #elecEntrySub');
has(idx, 'id="elecRefresh"', '入口卡上有手动刷新按钮 #elecRefresh');
has(idx, 'class="elec-entry-main"', '入口卡左半边（标题/副标题）');
has(idx, 'class="elec-entry-right"', '入口卡右半边（数字+刷新）');
has(idx, 'class="elec-entry-num"', '数字与「度」同排');
has(elec, 'function paintEntry', 'elec 有 paintEntry（把数字贴到入口卡）');
has(elec, 'function entryRefresh', 'elec 有 entryRefresh（只刷卡、不动半框）');
has(elec, "const AUTO_MS = 10 * 60 * 1000", '入口卡 10 分钟自刷');
has(elec, 'entryRefresh, paintEntry', 'paintEntry/entryRefresh 已导出');
has(elec, 'c.rv === cur.rv', '只在数字属于当前房间时才显示（换房不贴旧数）');
has(elec, "num.textContent = '--'", '没数据时显示 -- 而不是 0');
if (/setInterval\s*\([^)]*showRoom/.test(elec)) fail('elec.js 的定时器调了 showRoom（会打断用户正在看的半框）');
if (!/if \(document\.hidden\) return;/.test(elec)) fail('elec.js 定时器没判页面可见就刷（后台白刷学校接口）');
if (!/\.elec-entry-num\{/.test(cssTxt)) fail('app.css 缺少入口卡数字样式 .elec-entry-num');
if (!/\.elec-entry-refresh\{/.test(cssTxt)) fail('app.css 缺少入口卡刷新按钮样式 .elec-entry-refresh');
if (!/\.elec-entry-right\{/.test(cssTxt)) fail('app.css 缺少入口卡右侧布局 .elec-entry-right');

/* ---- v1.1.62：空调房绑定防呆 + 套间 AB ----
 * 真机两件事：①有人绑到别校区，度数看着「不对」其实是另一间房的真数；
 * ②南校区 2 公寓套间 AB 房（22514B）选房页找不到。官方接口实测 AB 房
 * 是返回的、但追加在列表末尾，老 Number(name) 排序得 NaN 沉底。 */
console.log('\nv1.1.62 checkpoints（空调房绑定防呆 + 套间 AB）:');
has(idx, 'id="elecEntryRoom"', '入口卡印出当前绑定哪间房 #elecEntryRoom');
if (!/\.elec-entry-room\{/.test(cssTxt)) fail('app.css 缺少入口卡房间名样式 .elec-entry-room');
has(elec, "const num = $('elecEntryOdd'), sub = $('elecEntrySub'), room = $('elecEntryRoom')",
  'paintEntry 取到了 #elecEntryRoom');
has(elec, 'roomBrief(cur.name)', '入口卡房间名走 roomBrief 压短');
has(elec, 'function roomSort', 'elec 有房间自然排序 roomSort');
has(elec, 'function roomKey', 'elec 有房间排序键 roomKey（主号+字母后缀）');
if (elec.indexOf('/^(\\d+)([A-Za-z]*)$/') < 0)
  fail('roomKey 没用「数字+字母后缀」拆 AB 房号（/^(\\d+)([A-Za-z]*)$/ 不在了）');
has(elec, '.then(roomSort)', '四级选择器房间列表走 roomSort（AB 紧跟主号）');
has(elec, 'function airconRooms', 'elec 有 airconRooms（列全多间空调房）');
has(elec, 'if (ac.length > 1) { chooseRoom(acct, ac, t); return; }',
  'autoPick 登记多间房时不再盲选第一间，交给学生自己认');
has(elec, 'function chooseRoom', 'elec 有 chooseRoom 多房点选');
has(elec, "'pick-cell' + (k === 'r' && /[A-Za-z]/.test(nm) ? ' suite' : '')",
  'AB 房 cell 带 suite 高亮类');
if (!/\.pick-cell\.suite\{/.test(cssTxt)) fail('app.css 缺少 AB 房高亮样式 .pick-cell.suite');
has(elec, 'elec-checkline', '半框有「房间不对就换」明示');
has(elec, 'roomSort, roomKey, roomBrief, chooseRoom', 'v1.1.62 新函数已导出');
if (/Number\(a\.name\)\s*-\s*Number\(b2\.name\)/.test(elec))
  fail('elec.js 还在用 Number(name) 排房号（AB 房会沉底）');

// ---- v1.1.38：全校空闲教室（青果 SB12）+ 教务登录页在手机上能看见表单 + 登录状态不再误报 ----
/* 三件事都在这一版：
 * ① free.js 走「校区 → 教学楼 → 房间 → 整栋一周矩阵」，矩阵页是 GBK、<TABLE> 大写、
 *    天格里没有一个字、只能靠 style 里的 background-color:red 判有没有课；
 * ② 青果登录页是桌面布局（.login-info-div 760px），412px 视口里表单落在屏幕外，
 *    用户说的「打不开、一直加载」其实是「表单看不见」；
 * ③ 青果**未登录时也下发 43 字符的 JSESSIONID**，只看 cookie 长度的判据永远显示「已登录」。 */
console.log('\nv1.1.38 checkpoints（全校空闲教室 / 登录页 / 登录状态）:');
const free = read('web/free.js');
has(idx, 'src="free.js"', 'index.html 引了 free.js');
has(free, 'const KFREE = (() => {', 'free.js 模块包裹');
has(free, "const HOST = 'https://qgjw.hamu.edu.cn'", 'free.js 固定教务域名（新域 hamu）');
has(free, "'/frame/droplist/getDropLists.action'", 'free.js 用 droplist 接口');
has(free, "'/kbbp/dykb.fjsickkxzcjc_data.jsp'", 'free.js 用 SB12 数据页');
has(free, 'function parseMatrix', 'free.js 有 parseMatrix');
has(free, 'function matrixBody', 'free.js 有 matrixBody');
has(free, 'function reasonOf', 'free.js 有 reasonOf（把服务端 alert 原话带出来）');
has(free, 'function freeAt', 'free.js 有 freeAt');
has(free, 'function freeList', 'free.js 有 freeList');
/* 下面四条是这一版最容易写反/写错的地方，逐条钉住： */
has(free, '?=<tr', '切教室块必须用前瞻（普通 split 会吃掉开标签，第 1 节永远查不到）');
has(free, 'background-color', '判占用靠 style 里的背景色（天格里没有文字）');
if (!/<table/i.test(free)) fail('free.js 判表格没忽略大小写（青果是 <TABLE> 大写）');
has(free, "xq_m", 'free.js 的 xq_m 字段（学期编码：年,0 = 第一学期）');
has(free, 'applyDefault', '缓存命中时也要补默认教学楼（否则 selLF 为空会查到全校）');
if (/xnxq=2026,1/.test(free)) fail('free.js 把第一学期写成了 2026,1（应为 2026,0）');
has(app, 'function markLoginOk', 'app.js 有 markLoginOk（真的拿到教务数据才算登录成功）');
has(app, "'未验证'", '登录状态有「未验证」这一档（只有 cookie 不算登录成功）');
has(app, 'const LOGIN_OK_KEY', 'app.js 有 LOGIN_OK_KEY');
has(app, 'KFREE.open()', '入口按钮走 KFREE.open()');
has(app, 'function openFreeLocal', '本机课表推算保留为 openFreeLocal（降级方案）');
/* 反向：入口到「空教室」这件事，只能有一个真入口。
 * app.js 里若还留着 openFreeSheet 这个名字，说明改名没改全，会有一处指向不存在的函数。 */
if (/function openFreeSheet/.test(app)) fail('app.js 还留着 openFreeSheet（v1.1.38 起叫 openFreeLocal）');
if (!/\.room-grid\{/.test(cssTxt)) fail('app.css 缺少 .room-grid');
if (!/\.room-card\{/.test(cssTxt)) fail('app.css 缺少 .room-card');
if (!/\.room-f\{/.test(cssTxt)) fail('app.css 缺少 .room-f');
/* v2.23.0：按节看全楼 + 单间一周课表（用户：只能看上午/下午太不方便） */
has(free, 'function periodBoard', 'free.js 有 periodBoard（按节看全楼）');
has(free, 'function roomWeek', 'free.js 有 roomWeek（单间一周课表）');
has(free, 'function paintGrid', 'free.js 有 paintGrid 视图');
has(free, 'function paintRoom', 'free.js 有 paintRoom 视图');
has(free, 'function viewBar', 'free.js 有视图切换条');
if (!/\.free-pcell\{/.test(cssTxt)) fail('app.css 缺少 .free-pcell（按节全楼的教室格）');
if (!/\.free-wkcell\{/.test(cssTxt)) fail('app.css 缺少 .free-wkcell（单间一周的格）');
if (/\.free-pcell\{[^}]*#[0-9a-fA-F]{3,6}/.test(cssTxt)) fail('free 新样式里不许写裸色值（深色会花）');
/* v2.23.1：课表点某一节看空教室 / 选教室看一周 / 学习通重新登录入口 */
has(app, 'KFREE.openAt(d, p)', 'app.js 课表格点击调 KFREE.openAt');
has(app, "getElementById('roomEntry')", 'app.js 绑定「选教室看课表」按钮');
has(free, 'function openAt', 'free.js 有 openAt（从课表点某一节）');
has(free, 'function openPicker', 'free.js 有 openPicker（选教室看一周）');
has(free, 'function paintPicker', 'free.js 有 paintPicker 视图');
has(idx, 'id="roomEntry"', 'index.html 有选教室看课表按钮');
has(idx, 'id="btnCxRelogin"', 'index.html 有重新登录学习通按钮');
has(app, 'btnCxRelogin', 'app.js 绑定重新登录学习通');
has(cx, 'K_DEAD', 'chaoxing.js 有登录失效标记 K_DEAD');
has(cx, 'markDead', 'chaoxing.js 有 markDead');
has(app, 'function login', 'CxUI 有 login');
const webAct = read('android/src/com/xxmu/helper/WebActivity.java');
has(webAct, 'FIT_JS', 'WebActivity 有 FIT_JS（把桌面布局缩进手机视口）');
has(webAct, 'v.evaluateJavascript(FIT_JS', 'WebActivity 在 onPageFinished 里真调了 FIT_JS');

// ---- v1.1.39：主题系统（三档：跟随系统 / 浅色 / 深色）----
/* 这一版有四端必须同时在：head 里先跑的 theme.js、app.css 的深色变量块、
 * 「我的」页的入口、Java 侧的状态栏/系统夜间模式接线。缺任何一端都表现为
 * 「切了没反应」或「深色下白卡片花脸」，而静态体检全绿照样可能全没生效 ——
 * v1.1.35 课程提醒就是这样空转了八个版本，所以这里按「链路每一端」钉。 */
console.log('\nv1.1.39 checkpoints（主题系统 / 深色模式）:');
const theme = read('web/theme.js');
const themeCss = read('web/app.css');
const mainTheme = read('android/src/com/xxmu/helper/MainActivity.java');
const webActTheme = read('android/src/com/xxmu/helper/WebActivity.java');

/* ① head 顺序：theme.js 必须在 app.css 之前，否则首屏先画浅色再变深（闪白）。 */
const iThemeScript = idx.indexOf('src="theme.js"');
const iCssLink = idx.indexOf('href="app.css"');
has(idx, 'src="theme.js"', 'index.html 引了 theme.js');
if (iThemeScript >= 0 && iCssLink >= 0 && iThemeScript > iCssLink) {
  fail('theme.js 排在 app.css 之后（深色用户冷启动会先闪一帧白）');
}
if (!/THEME\.init\(\)/.test(idx)) fail('index.html 没有调 THEME.init()（入口行与系统变化不生效）');
/* v1.1.40 起外观三档直接铺进独立设置页，id="rowTheme" 那一行已删。
 * 旧的入口行锚点必须跟着删 —— 「删功能忘了删锚点」会让检查永远红。 */
has(idx, 'id="themeInline"', '设置页有外观三档容器');
has(idx, 'data-theme-state', '状态字用 data-theme-state 批量同步');

/* ② theme.js 三档判定：auto 存空串、resolve 是纯函数、系统真值走 Java。 */
has(theme, "var KEY = 'xxmu_theme'", '主题 pref 键');
has(theme, 'function resolve(m, sys)', 'resolve 纯函数（三档 × 系统亮暗）');
has(theme, "Host.isSystemDark", '系统夜间模式读 Java 的 uiMode（不靠 prefers-color-scheme）');
has(theme, "Host.setAppTheme(dark)", '切主题时通知 Java 改状态栏/底色');
has(theme, "setAttribute('data-theme', t)", '把 data-theme 写到 <html>');
has(theme, "window.__onThemeSys = function", '暴露 __onThemeSys 供 onConfigurationChanged 回调');
has(theme, 'var prev = window.__onResume;', '__onResume 链式保留 elec.js（不能整个覆盖）');
has(theme, "if (prev) prev();", '链式真的调了前一个 __onResume');
has(theme, "/* 首屏：立刻生效，不等 DOMContentLoaded，不等 app.js。 */\n  apply();",
  'theme.js 首屏立即 apply（不等 DOMContentLoaded）');
has(theme, "document.addEventListener('DOMContentLoaded'",
  'DOM 就绪后补画入口状态字（head 阶段 #themeState 还不存在）');
has(theme, 'paint: paint,', 'paint 已导出（测试能单独验补画）');
/* 反向：绝不能退回「只靠 prefers-color-scheme」——定制 ROM 上它经常不跟系统走。
 * 判据是 sysDark() 函数体里 Host.isSystemDark 必须出现在 matchMedia **之前**
 * （matchMedia 允许作为浏览器兜底存在，所以不能用「出现 matchMedia 就 FAIL」）。 */
const sysFn = theme.slice(theme.indexOf('function sysDark()'),
                          theme.indexOf('function current()'));
if (sysFn.indexOf('Host.isSystemDark') < 0 ||
    sysFn.indexOf('Host.isSystemDark') > sysFn.indexOf('window.matchMedia')) {
  fail('theme.js 的 sysDark 没优先用 Host.isSystemDark（matchMedia 只能当兜底）');
}

/* ③ app.css：深色块 + 变量收敛。深色只换变量，组件规则不许另写一整套。 */
has(themeCss, 'html[data-theme="dark"]{', 'app.css 有深色变量块');
has(themeCss, 'color-scheme:dark;', '深色块声明 color-scheme（表单/滚动条跟着变深）');
has(themeCss, '--paper:#241E1A;', '深色有独立底色（沙漠夜空）');
has(themeCss, '.th-opt{', 'app.css 有外观选项样式');
/* 白名单外的中性硬编码若残留在组件里，深色下会变成「白卡片浮在深底上」。
 * 变量定义行（--xxx:#yyy;）不算，注释里提到颜色也不算。 */
const NEUTRAL_OK = new Set([
  '#fff', '#2563eb', '#3b82f6', '#4f46e5', '#60a5fa', '#4b7bec', '#2f5fe0',
  '#ea580c', '#f59e0b', '#e8f0fe', '#16233a', '#4a5666', '#5b6884',
]);
let stray = [];
themeCss.split(/\r?\n/).forEach((ln, i) => {
  const l = ln.trim();
  if (/^--[\w-]+\s*:/.test(l) || l.startsWith('/*') || l.startsWith('*')) return;
  (l.match(/#[0-9a-fA-F]{3,8}\b/g) || []).forEach(c => {
    if (!NEUTRAL_OK.has(c.toLowerCase())) stray.push((i + 1) + ':' + c);
  });
});
if (stray.length) fail('app.css 组件里残留中性硬编码（深色会花脸）：' + stray.slice(0, 8).join(' '));

/* ④ Java 侧：桥 + 首屏底色 + 系统变化 + 关掉 WebView 自动反色。 */
has(mainTheme, 'public boolean isSystemDark()', 'MainActivity 有 isSystemDark（uiMode 真值）');
has(mainTheme, 'public void setAppTheme(final boolean dark)', 'Host 有 setAppTheme 桥');
has(mainTheme, 'private void applyAppTheme(boolean dark)', 'MainActivity 有 applyAppTheme（改状态栏/底色）');
has(mainTheme, 'applyAppTheme(themeDarkNow());', 'onCreate 在 loadUrl 之前按已存主题设首屏底色');
has(mainTheme, 'public void onConfigurationChanged(', 'MainActivity 处理系统夜间模式变化');
has(mani, 'keyboardHidden|uiMode', 'manifest 的 configChanges 含 uiMode（切系统主题不重建丢状态）');
has(mainTheme, 's.setAlgorithmicDarkeningAllowed(false)', 'MainActivity 关掉 WebView 自动反色（33+）');
has(mainTheme, 's.setForceDark(WebSettings.FORCE_DARK_OFF)', 'MainActivity 关掉 WebView 自动反色（29~32）');
has(webActTheme, 'setAlgorithmicDarkeningAllowed(false)', 'WebActivity 也关掉自动反色（教务登录页不被反色）');

// ---- v1.1.40：独立设置页 + 6 套图标方案 ----
console.log('\nv1.1.40 checkpoints（设置页 / 图标方案）:');
const genIcons = read('tools/gen_icons.py');
const applyIcon = read('tools/apply_icon.py');

/* ① 设置页是二级页：DOM、层级、返回、入口，四处缺一就是「点不动或退不回来」。 */
has(idx, '<section id="tab-settings" class="tab">', '有独立设置页 section');
has(idx, 'id="rowSettings"', '「我的」页有设置入口');
has(idx, 'id="settingsBack"', '设置页有返回按钮');
has(idx, 'id="themeInline"', '设置页里有外观三档容器');
has(app, "settings: 'me'", 'TAB_PARENT 把 settings 挂到 me（返回键/底栏自动接管）');
has(app, "settings: ['设置'", 'PAGE_HEAD 有设置页标题');
has(app, "switchTab('settings')", '入口真的跳设置页');
has(app, "switchTab('me')", '返回箭头回「我的」');
/* ② 被搬走的 DOM 只留一份：既要在 settings 段里，又不能还留在 me 段里。 */
const meSeg = idx.slice(idx.indexOf('id="tab-me"'), idx.indexOf('id="tab-settings"'));
const setSeg = idx.slice(idx.indexOf('id="tab-settings"'), idx.indexOf('id="tab-guide"'));
[['id="setStart"', '学期设置'], ['id="rowUpd"', '检查更新'],
 ['id="resync"', '重读数据'], ['id="themeInline"', '外观三档']].forEach(pair => {
  if (setSeg.indexOf(pair[0]) < 0) fail(pair[1] + '没搬进设置页');
  if (meSeg.indexOf(pair[0]) >= 0) fail(pair[1] + '还留在「我的」页（出现两份）');
});
if (/id="rowTheme"/.test(idx)) fail('还留着重复的外观行（设置页里已直接铺开三档）');
has(idx, 'data-theme-state', '状态字用 data-theme-state 批量同步');
has(theme, 'function mount(containerId)', 'theme.js 能把三档直接铺进设置页');
has(theme, 'function dropTransient()', '半框重开只丢临时组（不弄丢设置页常驻三档）');
has(theme, 'transient: !!transient', 'register 区分常驻/临时两组');
if (/\.th-inline\{/.test(themeCss) === false) fail('app.css 缺 .th-inline（设置页三档样式）');

/* ③ 图标方案：只生成给用户挑，不擅自换 android/res。 */
has(genIcons, 'SCHEMES = [', 'gen_icons.py 有 6 套方案表');
has(genIcons, 'launcher-%d.png', '生成多尺寸 launcher');
has(genIcons, 'icon.svg', '生成 SVG 源');
has(genIcons, '_总览.png', '生成总览图');
has(genIcons, 'thumb_rgba', '总览按 alpha 合成（四角不留黑块）');
has(applyIcon, 'def backup()', '换图标前先备份');
has(applyIcon, 'if a != b:', '替换后逐字节 hash 校验');
has(applyIcon, '--restore', '支持从备份回滚');
/* 反向：生成方案时绝不能碰 res（用户还没选）。 */
if (/os\.path\.join\(RES/.test(genIcons)) fail('gen_icons.py 碰了 android/res（用户还没选，不许擅自换）');
/* 只禁止「真的往 res 里写文件」，不禁止注释里提到 ic_launcher 这个词
 * —— 上一版把注释也算进去，误报过一次。 */
if (/shutil\.copyfile\([^)]*RES/.test(genIcons)) fail('gen_icons.py 往 android/res 写了文件');
const iconDir = path.join(root, 'design', 'icons');
if (!fs.existsSync(path.join(iconDir, '_总览.png'))) fail('design/icons/_总览.png 不存在（先跑 gen_icons.py）');
for (let i = 1; i <= 6; i++) {
  const pre = String(i).padStart(2, '0') + '_';
  if (!fs.readdirSync(iconDir).some(n => n.startsWith(pre))) fail('缺第 ' + i + ' 套图标方案目录');
}
/* v2.0.0：图标换成 07_ink（墨迹），方案目录搬到 design/icons_v2。
 * 老规则（F 号 06_夜空河字）整套作废 —— 那套是蓝紫渐变，跟 NOVA 的
 * 深青/暖纸白/青绿没有一个共同色值。现在的口径是：
 *   1) design/icons/CURRENT.txt 里写的 slug 必须存在（apply_icon.py 写的）
 *   2) design/icons_v2/<slug>/ 下五档 launcher-N.png 都在
 *   3) android/res 里五档与源图逐字节一致
 * 只验「文件存在」不够 —— 换了方案忘了跑 build 就会包里还是旧图标。 */
console.log('\nv2.0.0 checkpoints（当前图标方案 G = 07_ink）:');
const curIcon = fs.existsSync(path.join(iconDir, 'CURRENT.txt'))
  ? read('design/icons/CURRENT.txt') : '';
const curSlug = (/当前图标方案[：:]\s*([0-9A-Za-z_]+)/.exec(curIcon) || [])[1] || '';
has(curSlug, '07_ink', 'CURRENT.txt 声明当前用的是 G 号（07_ink 墨迹）');
const v2Dir = path.join(root, 'design', 'icons_v2', curSlug || '07_ink');
if (!fs.existsSync(v2Dir)) fail('design/icons_v2/' + (curSlug || '07_ink') + ' 不存在（先跑 gen_final.py）');
[['mipmap-mdpi', 48], ['mipmap-hdpi', 72], ['mipmap-xhdpi', 96],
 ['mipmap-xxhdpi', 144], ['mipmap-xxxhdpi', 192]].forEach(pair => {
  const rp = 'android/res/' + pair[0] + '/ic_launcher.png';
  const sp = 'design/icons_v2/' + (curSlug || '07_ink') + '/launcher-' + pair[1] + '.png';
  if (!fs.existsSync(path.join(root, rp))) { fail('缺 ' + rp); return; }
  if (!fs.existsSync(path.join(root, sp))) { fail('缺源图 ' + sp); return; }
  const a = fs.readFileSync(path.join(root, rp));
  const b = fs.readFileSync(path.join(root, sp));
  if (Buffer.compare(a, b) !== 0) fail(rp + ' 与 G 号源图不一致（换完方案没同步？）');
});
console.log('  5 档密度与 G 号源图逐字节一致 = true');
has(read('tools/apply_icon.py'), 'V2_DIRS', 'apply_icon.py 支持 --v2 <slug>');
has(read('tools/verify_apk.py'), 'def check_launcher(apk)', 'verify_apk 有图标逐像素校验');
// ---- v1.1.41：课程提醒方式三档（响铃 / 静默 / 短信草稿）----
/* 用户原话「不一定非要是闹钟，可以只设置一条短信，因为有的人不喜欢闹钟提醒」。
 * 四端都要在：前端三档状态机、build() 带 mode、Java 双 channel、
 * 短信只开编辑页不自动发。少一端就表现为「选了静默照样响」或「选了短信没反应」，
 * 而静态体检全绿照样可能全没生效。 */
console.log('\nv1.1.41 checkpoints（课程提醒三档）:');
const rmJava = read('android/src/com/xxmu/helper/ReminderReceiver.java');
const rmSched = read('android/src/com/xxmu/helper/ReminderScheduler.java');
const rmMain = read('android/src/com/xxmu/helper/MainActivity.java');

has(reminder, "const KEY_MODE = 'xxmu_remind_mode'", 'reminder.js 有 mode 的 pref 键');
has(reminder, "MODES = ['alarm', 'silent', 'sms']", '三档顺序固定');
has(reminder, 'function mode(m)', 'mode() 纯函数（脏值回落 alarm）');
has(reminder, 'mode: md', 'build() 每项带 mode（重启重挂不退回响铃）');
has(reminder, 'function buildModes(onPick)', '有方式三档按钮');
has(reminder, "tryBtn.id = 'rmPreview'", '有「试一下」按钮');
has(reminder, 'Host.previewReminder', '非短信档调 Java 预览通知');
has(reminder, 'Host.openSmsDraft', '短信档调 Java 拉起编辑页');
has(reminder, "MODE_LABEL[mode()]", '状态字写明当前方式');
has(reminder, '不读通讯录', '文案写明不读通讯录');
if (/setInterval\s*\(/.test(reminder)) fail('reminder.js 出现 setInterval（闹钟必须在 Java 侧）');

/* 双 channel：importance 创建后改不了，静默必须另开一个。 */
has(rmJava, 'CHANNEL_SILENT = "xxmu_class_reminder_silent"', '静默有独立 channel id');
has(rmJava, 'NotificationManager.IMPORTANCE_LOW', '静默 IMPORTANCE_LOW');
has(rmJava, 'NotificationManager.IMPORTANCE_HIGH', '响铃 IMPORTANCE_HIGH');
has(rmJava, 'getStringExtra("mode")', 'Receiver 读广播里的 mode');
has(rmJava, 'public static String norm(String m)', '脏 mode 在 Java 侧也回落 alarm');
has(rmJava, 'Intent.ACTION_SENDTO', '短信用 ACTION_SENDTO（系统编辑页）');
has(rmJava, 'Uri.parse("smsto:")', 'smsto: 不带号码（收件人空着）');
has(rmJava, 'sms_body', '只预填正文');
has(rmJava, 'PendingIntent.getActivity(context', '短信 PendingIntent 指向 Activity');
has(rmJava, 'static void openSmsDraft', '「试一下」能直接开短信编辑页');
has(rmSched, 'putExtra("mode", o.optString("mode", ReminderReceiver.MODE_ALARM))',
  'Scheduler 把 mode 原样落盘（缺字段回落 alarm）');
has(rmMain, 'public void previewReminder(', 'MainActivity 有 previewReminder 桥');
has(rmMain, 'public void openSmsDraft(', 'MainActivity 有 openSmsDraft 桥');
has(cssTxt, '.rm-mode{', 'app.css 有方式三档样式');
has(idx, 'id="remindSet"', '课程提醒设置入口仍在');

/* 反向断言：这几条是边界，不是功能点。 */
if (/SmsManager|sendTextMessage|sendMultipartTextMessage/.test(rmJava)) {
  fail('ReminderReceiver 里出现自动发短信的 API（App 只开编辑页，不该代发）');
}
if (/android\.permission\.SEND_SMS/.test(mani)) fail('manifest 申请了 SEND_SMS（不该）');
if (/READ_CONTACTS|WRITE_CONTACTS/.test(mani)) fail('manifest 申请了通讯录权限（不该）');
if (/putExtra\("address"/.test(rmJava)) fail('短信预填了收件人（不该）');
/* 静默不能和响铃共用一个 channel 再动态改 importance —— 系统会忽略，
 * 表现是「选了静默照样响」且没有任何报错。 */
const chOne = /CHANNEL_ALARM\s*=\s*"([^"]+)"/.exec(rmJava);
const chTwo = /CHANNEL_SILENT\s*=\s*"([^"]+)"/.exec(rmJava);
if (!chOne || !chTwo || chOne[1] === chTwo[1]) fail('静默与响铃共用了同一个通知 channel');
if ((rmJava.match(/new NotificationChannel\(/g) || []).length !== 1) {
  fail('NotificationChannel 构造应只在一处（靠变量选 id/重要性），两处各写一遍容易改岔');
}

/* ---- v1.1.44：APK 版本化缓存 + 官网静态缓存（用户报「下载慢/官网慢」） ----
 * 详细行为测试在 tools/test_apk_cache.js（33 项，check_web 会同步调）。
 * 这里钉住「两层缓存都在 + cfg.latest.url 带 ?v= + 老 URL 仍可用」四端。 */
console.log('\nv1.1.44 checkpoints（下载/官网性能）:');
const wrk = read('server/worker.js');
const pgw = read('server/pages/dist/_worker.js');
const pyp = read('tools/publish_apk.py');
const pys = read('tools/set_latest.py');
has(wrk, "u.searchParams.get('v')", 'Worker 读版本化 query');
has(wrk, 'cache.match(cacheKey)', 'Worker handleApk 真调 Cache API');
has(wrk, 'function apkResponse(req, buf, meta, versioned)', 'Range 从全量切片（单一实现）');
has(wrk, "'no-cache'", '老 URL 仍 no-cache（不缓存旧包）');
has(pgw, 'versionedApk', 'Pages 层有版本化 APK 缓存分支');
has(pgw, "'&r=' + encodeURIComponent(rv)", '缓存键带 Range（4 段不互相覆盖）');
has(pgw, "x-pages-cache', 'hit'", 'Pages 层有命中标记，线上可验');
/* v1.1.54c：卡顿根因是跨洋往返次数，不是字节数。首页 TTL 300→86400、
 * 并给 Worker 缓存键加 BUILD 版本号（改 BUILD 即整批失效），所以这里不再要求 300。 */
has(pgw, 'HOME_TTL = 86400', '官网首页长 TTL（86400）');
has(pgw, 'const BUILD =', '缓存键带 BUILD 版本号（改皮肤即整批失效）');
has(pyp, "'/v1/apk?v=' + sha[:12]", 'publish_apk 生成版本化 URL');
has(pys, "'?v=' + facts['sha256'][:12]", 'set_latest 也补 ?v=');
has(app, 'url.indexOf(self) === 0', 'App 内下载仍前缀匹配（带 query 不外链）');
if (!fs.existsSync(path.join(root, 'server', 'pages', 'dist', '_headers')))
  fail('缺 dist/_headers（官网静态缓存规则）');
{
  const cp = require('child_process');
  const r = cp.spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_apk_cache.js')], { encoding: 'utf8' });
  console.log('  APK 缓存契约检查      =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('APK 缓存契约未通过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-3).join(' | '));
}

// ---- v1.1.45：管理名单按收录时间从新到老（v2.16.0 起不再标异常号）----
console.log('\nv1.1.45 checkpoints（名单排序）:');
has(worker, 'if (a.at !== b.at) return b.at - a.at', '后端按 at 降序（不是 id 字典序）');
has(worker, 'return a.id.localeCompare(b.id)', '同 at 按 id 稳定排序');
has(app, 'function listNewFirst(a, b)', '前端有同款排序函数');
has(app, 'LIST.slice().sort(listNewFirst)', 'renderList 真的用它排了');
if (app.includes('function looksOddId')) fail('前端不该再有 looksOddId（v2.16.0 手填号不进名单）');
if (app.includes('格式异常（手填）')) fail('前端不该再有「格式异常（手填）」标签');
has(app, "'adm-at'", '行里显示收录时间');
has(worker, "return bad('学号格式不对')", '激活判据没被改成拦异常号');
if (/rows\.sort\(\(a, b\) => a\.id\.localeCompare\(b\.id\)\)/.test(worker)) {
  fail('后端名单又退回按学号字典序（12026 会重新霸占第一）');
}
{
  const cp = require('child_process');
  const r = cp.spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_admin_list.js')], { encoding: 'utf8' });
  console.log('  名单排序行为测试        =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('名单排序行为测试未通过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-3).join(' | '));
}

// ---- v1.1.63：使用名单只认教务绑定号（v1.1.64 升级为双号三态） ----
{
  const cp = require('child_process');
  const r = cp.spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_kb_bind.js')], { encoding: 'utf8' });
  console.log('  教务绑定名单契约测试    =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('教务绑定名单契约测试未通过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-4).join(' | '));
}

// ---- v2.16.0：名单只记教务网登录成功的真号（手填无效号不记录）----
{
  console.log('\nv2.16.0 checkpoints（只认真号 / 无三态 / 无校准菜单）:');
  const idx2 = read('web/index.html');
  // 服务端：真号主键 + byReal 去重 + oddRows 恒空 + 三态计数归零
  has(worker, 'function isKbId(id)', '后端教务真号判据 isKbId');
  has(worker, 'function kbRealOf(e)', '后端双号归一 kbRealOf（兼容升级用）');
  has(worker, 'async function bindKbRow(', '后端 bindKbRow 以真号为主键');
  has(worker, 'const byReal = new Map()', 'handleList 按真号 Map 去重');
  has(worker, 'kb: real', '名单行主键/真号一律 real');
  has(worker, 'const oddRows = []', 'handleList 不再回传异常行');
  has(worker, 'pendingCount: 0, conflictCount: 0', '待补录/冲突计数归零');
  if (worker.includes("const bound = tagged.filter(")) fail('后端不该再有三态 confirmed 补集');
  if (worker.includes("const odd = tagged.filter(")) fail('后端不该再有三态 odd 集合');
  if (worker.includes("reason: kbClassOf(e, seen)")) fail('后端不该再有 pending/conflict reason');
  has(worker, 'async function handleKbFix(req, env)', '后端保留手动录真号 handleKbFix');
  has(worker, "if (p === '/v1/admin/kbfix' && req.method === 'POST')", '/v1/admin/kbfix 路由在鉴权块内');
  // 前端：只渲染真号行，三态/校准/开关/灰度/录真号 UI 全删
  if (app.includes('function renderOdd()')) fail('前端不该再有校准表 renderOdd');
  if (app.includes('ODD = res.oddRows')) fail('前端不该再收 oddRows');
  if (app.includes('function switchListTab')) fail('前端不该再有二级菜单切换');
  if (app.includes('admOddCnt')) fail('前端不该再有异常计数徽章');
  if (app.includes('admNormalCnt')) fail('前端不该再有正常计数徽章');
  if (app.includes('let ONLY_CONFIRMED')) fail('前端不该再有只看已确认开关状态');
  if (app.includes("r.reason === 'pending'")) fail('前端不该再合并 pending 灰度行');
  if (app.includes('function renderKbSummary')) fail('前端不该再有卡头三态汇总');
  if (app.includes('function openKbFix')) fail('前端不该再有手动录真号半框');
  has(app, 'adm-kbline', '名单行仍用 .adm-kbline 显示验证态');
  has(app, '教务网登录学号 · 已验证', '名单行统一显示「教务网登录学号 · 已验证」');
  if (app.includes('AUTH.Admin.kbFix(')) fail('app.js 不该再有手动录真号调用（校准 UI 已删）');
  has(auth, "kbFix(id, kb) { return postJson('/v1/admin/kbfix'", 'Admin.kbFix 路由出口保留');
  if (idx2.includes('id="admListTab"')) fail('名单卡不该再有二级菜单容器');
  if (idx2.includes('data-t="cal"')) fail('名单卡不该再有「校准·异常」按钮');
  if (idx2.includes('id="admOddPane"')) fail('名单卡不该再有异常 pane');
  if (idx2.includes('id="admOddList"')) fail('名单卡不该再有异常表格容器');
  if (idx2.includes('id="admKbSummary"')) fail('名单卡不该再有卡头三态汇总容器');
  if (idx2.includes('id="admOnlyConfirmed"')) fail('名单卡不该再有只看已确认开关');
  has(idx2, 'id="admListTip"', '名单卡有静态说明');
  has(idx2, 'id="admListHidden"', '名单卡有隐去计数位');
  if (!/admListCnt'\)\.textContent = LIST\.length \+ ' 人'/.test(app)) {
    fail('主列表计数不再只数 LIST（test_admin_list 依赖）');
  }
}

// ---- v1.1.65 方案 A：全员下线重绑教务网（cfg.rebindAt 可逆方案） ----
{
  console.log('\nv1.1.65 checkpoints（全员重绑 / 撤销 / 老票据判踢 / 管理台按钮）:');
  const idx3 = read('web/index.html');
  const cp = require('child_process');
  const r = cp.spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_rebind.js')], { encoding: 'utf8' });
  console.log('  全员重绑契约测试        =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('全员重绑契约测试未通过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-4).join(' | '));
  // 服务端：判据 / 两个 handler / 备份键 / 两条 admin 路由
  has(worker, 'function rebindKicks(rebindAt, exp)', '后端 rebindKicks 判据');
  has(worker, 'async function handleRebindAll(req, env)', '后端有 handleRebindAll');
  has(worker, 'async function handleRebindUndo(req, env)', '后端有 handleRebindUndo');
  has(worker, 'rebind:backup', '整键备份走 rebind:backup 单键');
  has(worker, 'rebindKicks(cfg.rebindAt, t1.exp)', 'handleCheck 老票据判踢');
  has(worker, "reason: 'bad_ticket', rebind: true", '返回 bad_ticket + rebind:true');
  has(worker, "if (p === '/v1/admin/rebind-all' && req.method === 'POST')", '/v1/admin/rebind-all 路由');
  has(worker, "if (p === '/v1/admin/rebind-undo' && req.method === 'POST')", '/v1/admin/rebind-undo 路由');
  // 客户端出口 / 二次确认半框 / 管理台按钮 / 状态位
  has(auth, "rebindAll() { return postJson('/v1/admin/rebind-all'", 'Admin.rebindAll 出口');
  has(auth, "rebindUndo() { return postJson('/v1/admin/rebind-undo'", 'Admin.rebindUndo 出口');
  has(app, 'function openRebind(all)', '前端二次确认半框 openRebind');
  has(app, 'AUTH.Admin.rebindAll()', 'openRebind 调发起');
  has(app, 'AUTH.Admin.rebindUndo()', 'openRebind 调撤销');
  has(app, "on('admRebindGo', () => openRebind(true))", 'init 绑发起按钮');
  has(app, "on('admRebindUndo', () => openRebind(false))", 'init 绑撤销按钮');
  has(idx3, 'id="admRebindGo"', '名单卡有发起按钮');
  has(idx3, 'id="admRebindUndo"', '名单卡有撤销按钮');
  has(idx3, 'id="admRebindState"', '名单卡有重绑状态位');
  // v1.1.65 两档实拍抓到的真实缺陷：.btn{width:100%} 会把 .chips 里两枚按钮
  // 各撑满整行，「撤销上次重绑」被 overflow-x:auto 挤出可视区。用 id 抬权重
  // 让两枚等分并排，浅/深/经典西部三档都生效。
  const css65 = read('web/app.css');
  has(css65, '#admRebindGo.btn,#admRebindUndo.btn{', '重绑两按钮并排（修 width 溢出）');
}

// ---- v1.1.46：更新检查提速 + 发版说明学生视角 ----
console.log('\nv1.1.46 checkpoints（检查更新 / 说明文案）:');
has(app, 'function checkUpdateOnFirstPaint()', '启动检查改成立即执行（双 rAF）');
has(app, 'window.requestAnimationFrame(() => window.requestAnimationFrame(fire))',
  '用双 rAF 等首屏画完再发，不抢渲染');
if (/setTimeout\(\(\) => UpdateUI\.check\(true\), 1500\)/.test(app)) {
  fail('还在固定白等 1500ms 才查更新（用户报「打开好久才弹」的主因）');
}
has(app, 'UpdateUI.check(true)', '仍是非阻塞的静默检查');
has(app, "updNotes').textContent = la.notes", '更新弹窗只显示 latest.notes');
has(app, "ntcBody').textContent = String(cfg.notice || '')", '公告只读 cfg.notice（与更新说明分离）');
{
  const cp = require('child_process');
  const r = cp.spawnSync(process.execPath,
    [path.join(root, 'tools', 'check_notes.js')], { encoding: 'utf8' });
  console.log('  发版说明学生视角检查  =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('发版说明里还有管理员/内部视角的话：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-4).join(' | '));
}

// ---- v1.1.47：下载 URL 跟着双入口回退走（v1.1.17 事故没补完的最后一处） ----
console.log('\nv1.1.47 checkpoints（更新下载入口归一）:');
has(auth, 'function localizeUrl(url)', 'auth.js 有统一入口归一函数');
has(auth, 'localizeUrl,', '归一函数真的导出到 AUTH（app.js 才调得到）');
has(auth, 'if (rest.indexOf(\'/v1/\') !== 0) return s', '只归一 /v1/ 接口，不碰外链与官网静态资源');
has(auth, 'tail.charAt(0) === \'/\' || tail.charAt(0) === \'?\' || tail.charAt(0) === \'#\'',
  'HOSTS 前缀比较带边界（形近域名不被当成自己人）');
has(auth, 's.indexOf(here) === 0', '同入口时原样返回（绝大多数学生零影响）');
has(app, 'AUTH.localizeUrl(rawUrl)', 'go() 用的是归一后的地址');
has(app, 'url.indexOf(self) === 0', '前缀判据仍在（?v= 版本化缓存键照样命中）');
if (/selfApkUrl\(/.test(app)) fail('app.js 里又出现第二套归一实现（逻辑只能放 auth.js 一处）');
{
  const cp = require('child_process');
  const r = cp.spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_download_host.js')], { encoding: 'utf8' });
  console.log('  下载入口归一行为测试  =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('下载入口归一未通过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-4).join(' | '));
}

// ---- v1.1.48：管理台时间全显示成 1/22（秒被当毫秒解析） ----
console.log('\nv1.1.48 checkpoints（管理台时间单位）:');
has(worker, 'function now() { return Math.floor(Date.now() / 1000); }',
  'worker.js 的 now() 仍是秒级时间戳');
has(app, 'const ms = ts < 1e11 ? ts * 1000 : ts', 'fmtDay 自己判单位（秒 / 毫秒都吃）');
if (/fmtDay\([^)]*\*\s*1000\)/.test(
  app.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''))) {
  fail('还有调用点写 fmtDay(x * 1000)：fmtDay 已判单位，再乘就是毫秒的毫秒');
}
{
  const cp = require('child_process');
  const r = cp.spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_admin_time.js')], { encoding: 'utf8' });
  console.log('  管理台时间显示行为测试  =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('管理台时间显示未通过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-4).join(' | '));
}

// ---- v1.1.49：空闲教室乱码 + 更新检查的握手开销 ----
console.log('\nv1.1.49 checkpoints（乱码兜底 + 连接复用）:');
has(free, 'function looksReadable(t)', 'free.js 有「像不像人话」判定');
has(free, 'return common / cjk >= 0.3', '判据是常用字占比，不是全角符号区（正常中文的，：也在那）');
has(free, 'if (c === 0xfffd)', 'U+FFFD 直接判死（解码器自己都说坏）');
has(free, 'c >= 0xe000 && c <= 0xf8ff', '私用区直接判死（GBK 越界映射出来的）');
has(free, '教务返回的内容看不懂，可能正在维护，稍后再试', '看不懂时给一句能照着做的');
has(free, 'if (looksReadable(t)) return t;', '看得懂才原样带出教务原话');
has(free, 'looksReadable: looksReadable,', '判定函数导出（测试才验得到）');
{
  const cp = require('child_process');
  const r = cp.spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_free.js')], { encoding: 'utf8' });
  console.log('  空闲教室行为测试  =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('空闲教室测试未通过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-4).join(' | '));
}
{
  /* Java 侧不能靠行为测试，只能钉住关键行：以前 check_web 完全不看
   * android/*.java，改错了要等真机才知道。 */
  const http = read('android/src/com/xxmu/helper/Http.java');
  has(http, 'boolean reusable = false;', 'Http.request 记「这条连接能不能复用」');
  has(http, 'reusable = true;', '读完响应才置真（异常路径仍断连）');
  has(http, 'if (c != null && !reusable) c.disconnect();',
    '成功路径不断连，keep-alive 池才留得住（TLS 握手省掉）');
  const main = read('android/src/com/xxmu/helper/MainActivity.java');
  has(main, 'warmUpConfig();', '冷启动抢跑一次 /v1/config 的握手');
  has(main, 'Http.request(url, "GET", "", "", "", null, "")', '预热走的是同一个连接池');
}

// 三处版本号必须同步，否则「我的」页显示的版本和包里写的不一致
const vIdx = /id="aboutVer">v([\d.]+)</.exec(idx);
const vAbout = /APP_VERSION = '([\d.]+)'/.exec(about);
console.log('  index.html aboutVer         =', vIdx && vIdx[1]);
console.log('  about.js APP_VERSION        =', vAbout && vAbout[1]);
if (!vIdx) fail('index.html 里找不到 id="aboutVer"');
if (!vAbout) fail('about.js 里找不到 APP_VERSION');
if (vIdx && vAbout && vIdx[1] !== vAbout[1]) fail('index.html 与 about.js 版本号不一致');
if (vIdx && vIdx[1] !== vm[1]) fail('页面版本号与 manifest versionName 不一致');
if (vAbout && vAbout[1] !== vm[1]) fail('about.js 版本号与 manifest versionName 不一致');

// 中文完整性：v1.1.2 那次事故的指纹
const cjk = (idx.match(/[\u4e00-\u9fff]/g) || []).length;
const mojibake = /[\u9000-\u9fff]鐨|鍖栧|娌冲尰|锛|銆|鈥/.test(idx)
  || /[\u9000-\u9fff]鐨|鍖栧|娌冲尰|锛|銆|鈥/.test(about);
console.log('  index.html CJK              =', cjk);
console.log('  mojibake                    =', mojibake);
if (cjk < 2000) fail('index.html 中文字符过少（' + cjk + '），可能被写坏');
if (mojibake) fail('检测到乱码指纹（曾用 PowerShell 写坏过中文源文件）');

/* ---- v1.1.55：糖梨借鉴落地的静态锚点 ----
 * 这些功能的失败方式全是静默的：脚本漏引、按钮漏绑、DSL 没叠加、小组件没注册。
 * 真机上只表现成「点了没反应」，所以出包前必须按结构钉一遍。 */
console.log('\nv1.1.55 checkpoints（糖梨借鉴：DSL / 成绩 / 小组件 / 否决清单）:');
const lcmd = read('web/lesson-cmd.js');
const grd = read('web/grades.js');
const maniNew = read('android/AndroidManifest.xml');
const widget = read('android/src/com/xxmu/helper/ClassWidget.java');
has(app, 'LessonCmd.apply', '课表 load() 叠加了 AI 改课表指令');
has(app, "getElementById('kbCmdBtn')", 'AI 改课表入口按钮已绑定');
has(app, "getElementById('gradeEntry')", '成绩入口按钮已绑定');
has(idx, '<script src="lesson-cmd.js">', 'index.html 引入 lesson-cmd.js');
has(idx, '<script src="grades.js">', 'index.html 引入 grades.js');
has(idx, 'id="kbCmdBtn"', 'index.html 有 AI 改课表按钮');
has(idx, 'id="gradeEntry"', 'index.html 有成绩按钮');
has(lcmd, 'function parse(text, c0)', 'DSL 解析器存在');
has(lcmd, 'if (errors.length) return { ops: [], errors, head: HEAD }', '任一行坏→整批拒绝');
has(lcmd, 'function contextText(', '生成给 AI 的说明文本');
has(lcmd, 'function diff(', '预览差异');
has(lcmd, 'function undo()', '可撤销');
has(grd, 'function scoreOf(v)', '成绩三态判定');
has(grd, 'function computeGpa(list)', '绩点计算');
has(grd, 'function parseImport(text)', '导入整批校验');
has(grd, '点一下翻开', '新成绩盖着翻开');
has(maniNew, 'android:name=".ClassWidget"', 'manifest 注册桌面小组件');
has(widget, 'public class ClassWidget extends AppWidgetProvider', '小组件类存在');
has(widget, 'public static void refresh(Context ctx)', '小组件定义了即时刷新入口');
has(read('android/src/com/xxmu/helper/MainActivity.java'),
  'ClassWidget.refresh(MainActivity.this)', '课表写完就重画小组件');
has(read('core/kingo.py'), 'def fetch_grades(', '成绩抓取预留（只读）');
has(read('DESIGN.md'), '用户明确否决过的设计', 'DESIGN.md 有否决清单');

/* ---- v1.1.56 小组件 NOVA 舱体：桌面上的最后一块旧皮肤 ----
 * 小组件跑在桌面，没有 App 的深浅上下文，所以只出一套中性深舱。
 * 漏改不会报错、只会「桌面上还是牛皮纸」，所以钉死颜色。 */
const wLayout = read('android/res/layout/widget_today.xml');
const wBg = read('android/res/drawable/widget_bg.xml');
const wStyle = read('android/res/values/styles.xml');
has(wBg, '#9E8CFF', '小组件底是 NOVA 紫罗兰描边');
has(wBg, '#1D1538', '小组件底是 NOVA 深紫玻璃');
has(wLayout, '#9E8CFF', '小组件标题是 NOVA 紫');
has(wStyle, '#EFE9FF', '小组件行文是 NOVA 浅紫字');
has(wStyle, 'monospace', '小组件用等宽字');
for (const [name, txt] of [['widget_bg', wBg], ['widget_today', wLayout], ['styles', wStyle]]) {
  if (/#FAF3E2|#EFE2C8|#A89070|#3B3225/.test(txt)) {
    fail(name + ' 里还残留旧西部涂鸦纸色');
  }
}
{
  const t = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_tangli.js')], { encoding: 'utf8' });
  console.log('  DSL/成绩离线测试              =', t.status === 0 ? 'PASS' : 'FAIL');
  if (t.status !== 0) fail('糖梨借鉴离线测试未通过：' + ((t.stdout || '') + (t.stderr || '')).trim().split('\n').slice(-3).join(' | '));
}

/* ---- v1.1.66：多平台作业/考试聚合的静态锚点（契约见 docs/multi-source-SPEC.md 第 9 节） ----
 * 为什么要有：这一版的失败方式全是「静默」的——脚本漏引不报错、只是没数据；
 * live() 若把 degraded/stale 并进条目，等于把失效页当真实待办；坏缓存被当成
 * 「没同步过」，用户就看不到解析失败原因。行为层已由 tools/test_sources.js 覆盖，
 * 这里把关键结构再钉一遍，防止后来「顺手简化」把诚实降级红线改回去。
 * 注意：此刻 android/assets/ 还没由 build_apk.py 同步新文件，全量跑会在 assets
 * 比对那步 FAIL，属预期；本段只追加锚点，不动 KNOWN_ORDER、不删任何旧断言。 */
console.log('\nv1.1.66 checkpoints（多平台待办聚合 / 诚实降级）:');
const srcExists = fs.existsSync(path.join(root, 'web', 'sources.js'));
console.log('  web/sources.js 存在             =', srcExists);
if (!srcExists) fail('web/sources.js 不存在（聚合器缺失）');
const srcjs = srcExists ? read('web/sources.js') : '';
has(srcjs, 'registerBuiltinChaoxing', 'sources.js 把学习通包装成 builtin');
/* 降级态必须落盘记忆 error：空格写法两种都认，别把锚点写死成单一形式 */
const srcDeg = /state:\s*'degraded'/.test(srcjs);
console.log('  sources.js 降级 state 记忆       =', srcDeg);
if (!srcDeg) fail("sources.js 里没有 state:'degraded' / state: 'degraded'（降级必须落盘原因）");
has(srcjs, 'function live', 'sources.js 定义了 live() 聚合');
has(srcjs, '!merged', 'sources.js 无并入来源时 !merged 返回 null');
has(app, 'SOURCES.live()', 'app.js 用 SOURCES.live() 取代单一来源');
has(idx, 'srcCards', 'index.html 有 srcCards 连接卡容器');
has(idx, 'srcChips', 'index.html 有 srcChips 来源筛选容器');
/* 四个新 script（chaoxing.js 之后、app.js 之前）：漏一个就等于该来源没注册 */
for (const f of ['sources.js', 'xiqueer.js', 'yuketang.js', 'zhihuishu.js']) {
  has(idx, '<script src="' + f + '">', 'index.html 引入 ' + f);
}

/* ---- v1.1.67 / v1.1.68：喜鹊考试页「诊断回传 + 真浏览器辅助发现」锚点 ----
 * 为什么改：v1.1.66 写死 7 个 jsp、v1.1.67 抓菜单挖链接逐个验真，两轮真机
 * 诊断都失败（m01034 / m01318）——V17 的业务页防裸 GET，静态 HTML 里没有
 * 真地址。v1.1.68 改成真浏览器带路 + 粘贴兜底，钉住这些符号防退回硬猜。 */
console.log('\nv1.1.67 / v1.1.68 checkpoints（喜鹊诊断回传 / 真浏览器辅助发现）:');
const xqjs = read('web/xiqueer.js');
has(xqjs, 'parseCapture', 'xiqueer.js 有考试安排解析器（卡片/表格/自由文本）');
has(xqjs, '__onXqFind', 'xiqueer.js 有 WebView 辅助发现回跳');
has(xqjs, 'diag:', 'xiqueer.js 回传定位诊断');
has(srcjs, 'function diag', 'sources.js 透出诊断文本');
has(app, 'SOURCES.diag', 'app.js 连接卡有「复制诊断」动作');
has(srcjs, 'r.synced_at || now()', 'sources.js 保留适配器回传的导入时间');
{
  const cp = require('child_process');
  const r = cp.spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_xiqueer.js')], { encoding: 'utf8' });
  console.log('  喜鹊导入解析离线测试        =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('喜鹊导入解析离线测试未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-6).join(' | '));
}

/* ---- v1.1.68：真浏览器辅助发现的 Java 桥 + 前端入口 ---- */
console.log('\nv1.1.68 checkpoints（WebView 辅助发现 / 粘贴导入兜底）:');
/* webAct 在前面的 FIT_JS 段已用 const 声明过且同一作用域，这里复用它，
 * 不能再 const 一次（Node 会直接抛 Identifier 'webAct' has already been declared）。 */
const webActFind = read('android/src/com/xxmu/helper/WebActivity.java');
const mainAct = read('android/src/com/xxmu/helper/MainActivity.java');
has(webActFind, 'FIND_JS', 'WebActivity 有整页文字/表格抓取脚本');
has(webActFind, 'EXTRA_FIND', 'WebActivity 有 find 模式开关');
has(mainAct, 'openFinderFor', 'MainActivity 暴露 openFinderFor 给前端');
has(mainAct, 'REQ_FIND', 'MainActivity 有独立的 find 结果分支');
has(xqjs, 'openFinderFor', 'xiqueer.js 调起 WebView 辅助发现');
has(app, "act === 'import'", 'app.js 连接卡有「导入这段」动作');

/* ---- v1.1.69：青果 V17「考试安排表」在 <frameset>/<frame> 里 ----
 * m01910 第三轮真机报障：已经进了「课程考试 → 考试安排表」、选了学年学期
 * 索引、按完成仍报「没认出」。v1.1.68 的 FIND_JS 只翻 iframe、顶层 body
 * 近空 → 回传空。这一版遍历 window.frames（含 <frame>）、连表格/下拉一起读，
 * 认不出时把读回原文摊进粘贴框。钉住这些符号，防止退回去只翻 iframe。 */
console.log('\nv1.1.69 checkpoints（frame 递归读页 / 原文可见兜底）:');
has(webActFind, 'window.frames', 'FIND_JS 遍历 window.frames（含 <frame>，不只 iframe）');
has(webActFind, 'sels', 'FIND_JS 读下拉已选值（学年学期 / 考试批次）');
has(webActFind, 'o.raw', 'FIND_JS 拼出整页原文 raw');
has(xqjs, 'findMdDateTime', 'xiqueer.js 认不带年份的「11月14日」');
has(xqjs, 'rawTextOf', 'xiqueer.js 认不出时把读回原文摊给用户');
has(xqjs, 'RAW_KEY', 'xiqueer.js 把读回原文落在独立快照键');
has(xqjs, 'lastRaw', 'xiqueer.js 暴露 lastRaw 供卡片回填');
has(app, 'XQ.lastRaw()', 'app.js 喜鹊卡片回填读回原文');

/* ---- v1.1.70：四轮真机够不到青果考试表 → 换执行层「你复制、App 解析」。
 * m02177 诊断：按「完成」时顶层仍是门户 homes.action、#1 内容帧 about:blank，
 * 检索出的考试表根本不在 App 够得到的文档里。这版加系统剪贴板桥 + 一键导入，
 * 钉住这些符号，防止退回去赌自动读页。 */
console.log('\nv1.1.70 checkpoints（剪贴板导入 / 不再赌读页）:');
has(mainAct, 'public String getClip()', 'MainActivity 有读取系统剪贴板的桥');
has(xqjs, 'importClip', 'xiqueer.js 有从剪贴板导入');
has(xqjs, 'NO_CLIP', 'xiqueer.js 对空剪贴板有清楚提示');
has(xqjs, 'Host.getClip', 'xiqueer.js 走 Host.getClip 读剪贴板');
has(app, "act === 'paste'", 'app.js 有「从剪贴板导入」动作');

/* ---- v1.1.71：方案 C 双探全自动（拦检索请求 + 钩导出下载，照课表重放）。
 * m02339「课表能自动爬取考试为什么不能」：复核发现课表靠免令牌报表端点
 * wsxk.xskcb_excel10319.jsp?params=；这版同时装两路探针，谁先拿到像报表的
 * 地址就记住，之后用 SOURCES.http 带 Cookie 全自动重放，零复制。 */
console.log('\nv1.1.71 checkpoints（双探全自动 / 报表地址重放）:');
const wa1171 = read('android/src/com/xxmu/helper/WebActivity.java');
const ma1171 = read('android/src/com/xxmu/helper/MainActivity.java');
const xq1171 = read('web/xiqueer.js');
const ap1171 = read('web/app.js');
has(wa1171, 'EXTRA_PROBE', 'WebActivity 有 EXTRA_PROBE 双探开关');
has(wa1171, 'shouldInterceptRequest', 'WebActivity 拦「检索」发出的请求 URL');
has(wa1171, 'setDownloadListener', 'WebActivity 钩「导出/打印」的下载 URL');
has(wa1171, 'recordProbe', 'WebActivity 把候选地址记进 probes');
has(ma1171, 'openProbeFor', 'MainActivity 有 openProbeFor 打开双探视图');
has(ma1171, 'REQ_PROBE', 'MainActivity 有 REQ_PROBE 结果分支');
has(xq1171, '__onXqProbe', 'xiqueer.js 有双探回跳处理');
has(xq1171, 'AUTO_KEY', 'xiqueer.js 记住自动报表地址');
has(xq1171, 'SOURCES.http', 'xiqueer.js 照课表用带 Cookie 的桥重放');
has(xq1171, 'probeScore', 'xiqueer.js 对候选地址打分挑最像报表的');
has(ap1171, "act === 'probe'", 'app.js 有「自动同步一次」动作');

/* ---- v1.1.72：幽灵条目与「新窗口黑洞」（m03025「还是不行」真机截图）。
 * 截图里待完成挂着一条「未标注课程 · — ~ —」，就是重放拿回外壳页时解析出的假考试；
 * 同时五轮读页都只读到门户框架页，根因是 innerHeight 检索结果用 window.open
 * 弹新窗口，WebView 没覆写 onCreateWindow 就成了 about:blank。 */
console.log('\nv1.1.72 checkpoints（丢幽灵条目 / 接住新窗口 / 失败自清地址）:');
has(wa1171, 'onCreateWindow', 'WebActivity 覆写 onCreateWindow 接住检索结果的新窗口');
has(wa1171, 'WebViewTransport', 'WebActivity 把新窗口交回主 WebView');
has(wa1171, 'function walk(w,depth)', 'FIND_JS 递归读嵌套框架（不限一层）');
has(xq1171, 'if (!course) return;', 'xiqueer.js 丢弃没有课程名的幽灵条目');
has(xq1171, 'function autoFail', 'xiqueer.js 自动地址失败计数，连续两次就忘掉');
has(xq1171, "String(e.course || '').trim()", '读旧快照时就地滤掉幽灵条目');
has(ap1171, '时间未读到', 'app.js 时间两栏都空时不再印「— ~ —」');
has(ap1171, 'examSrcName', 'app.js 状态文案按实际来源说，不指着教务说学习通');

/* ---- v1.1.73：标题别被学年抬头撑长（m03292 真机：标题两行、副行重复课程名）。 */
console.log('\nv1.1.73 checkpoints（轮次剥学年抬头 / 副行换轮次）:');
has(xq1171, 'function cleanRound', 'xiqueer.js 有 cleanRound 剥掉学年学期抬头');
has(xq1171, 'const round = cleanRound(roundRaw)', '轮次取值经过 cleanRound');
has(xq1171, 'name: label,', '标题只放课程名，不再拼轮次括号');
has(ap1171, 'examRound', 'app.js 副行改用轮次');
has(ap1171, "'考试 · ' + (examRound || x.course)", '副行没有轮次时才退回课程名');

/* ---- v1.1.74：雨课堂从「诚实降级桩」变成真接活清单（m03454「接下来做雨课堂吧」
 * + m03538「c吧」选方案 C）。端点清单来自 powercess/yuketang-mcp 的 src/api.ts
 * 与 src/tools.ts（学生端只读接口）；实测未登录时 on-lesson-upcoming-exam 回
 * 200 {code:50000}、courses/list 回 401，说明端点活着、只缺登录态。
 * 这条线的红线：接口返回了但认不出条目时必须 degraded + 明说，绝不当「没作业」。 */
console.log('\nv1.1.74 checkpoints（雨课堂真接活清单 / 诚实降级）:');
const yt1174 = read('web/yuketang.js');
has(yt1174, '/api/v3/user/basic-info', 'yuketang.js 先验登录态再花后续请求');
has(yt1174, '/api/v3/classroom/on-lesson-upcoming-exam', 'yuketang.js 拉待考考试');
has(yt1174, '/v2/api/web/courses/list?identity=2', 'yuketang.js 拉课程列表（学生视角）');
has(yt1174, '/v2/api/web/logs/learn/', 'yuketang.js 按课拉时间轴（作业/公告/上课记录）');
has(yt1174, '/c27/online_courseware/schedule/course/progress/', 'yuketang.js 用 course_progress 补截止时间');
has(yt1174, "var HDR = 'xtbz: ykt'", '所有请求带 xtbz: ykt（否则 /c27 报 40000）');
has(yt1174, 'function isDeadlineLeaf', '只把 leaf_type 5/6/19 当作业，视频不算');
has(yt1174, 'status_known: false', '考试状态不编造，留给渲染层按开考时间写');
has(yt1174, 'NO_PARSE', '认不出条目时明说，不冒充「没作业」');
has(yt1174, 'function pool', '逐课请求限并发，别一次放出十几条');
if (yt1174.indexOf('alwaysDegraded') >= 0) {
  fail('yuketang.js 又标回 alwaysDegraded 了（会永远降级、还不给登录按钮）');
}
console.log('  ' + '不再标 alwaysDegraded'.padEnd(28) + '= ' + (yt1174.indexOf('alwaysDegraded') < 0));

/* ---- v1.1.75：雨课堂四个区域必须可选（m03730「我用的是长江雨课堂，不是
 * 这个雨课堂」）。v1.1.74 把 request 域写死 standard，扫码留下的是长江域
 * Cookie，请求全打 www.yuketang.cn —— 一个都读不到。现在四区可切、默认长江，
 * 请求域 / Cookie 域 / 登录入口 / 断开清 Cookie 四处都跟当前区域走。 */
console.log('\nv1.1.75 checkpoints（雨课堂四区域可选 / 默认长江）:');
const yt1175 = read('web/yuketang.js');
const ap1175 = read('web/app.js');
const css1175 = read('web/app.css');
has(yt1175, 'changjiang.yuketang.cn', 'yuketang.js 认得长江域');
has(yt1175, "var DEFAULT_REGION = 'changjiang'", '默认区域是长江（本校口径）');
has(yt1175, 'function curRegion', '有 curRegion 实时取当前区域，不再写死常量');
has(yt1175, 'function hostNow', '请求域由 hostNow() 实时给');
has(yt1175, 'cookieUrl: hostNow()', 'Cookie 也从当前区域取，否则带不上扫码的 sessionid');
has(yt1175, 'loggedIn: curLoggedIn', '登录态按当前区域判');
has(yt1175, 'openLogin: curOpenLogin', '登录入口按当前区域拼');
has(yt1175, 'logout: curLogout', '断开只清当前区域的 Cookie');
has(yt1175, 'window.YKT', '给界面暴露区域读写口');
has(ap1175, "act === 'region'", '卡片上能切区域');
has(ap1175, 'data-region', '区域按钮带 data-region');
has(ap1175, 'data-act', '区域按钮走委托表');
has(ap1175, 'ykt-region', '卡片画出了区域选择行');
has(css1175, '.ykt-r', '区域按钮有样式');
has(css1175, 'html[data-theme="dark"] .src-card .ykt-r', '深色档单独覆盖，不靠浅色硬套');

/* ---- v1.1.76：不能只认死结构、也不能只认死 type（m03943「绑定账号了，
 * 这个里面会发作业，比如数学会有作业。不应该只局限于考试」）。
 * 真机回报「已登录：梁牛翔；课程 3 门；待考考试 0 场；时间轴条目 0，章节叶 0」
 * —— 接口都成功，条目却挂在我没猜到的层级 / 类型上，被当成「这学期没作业」。 */
console.log('\nv1.1.76 checkpoints（下探认结构 / 放开 type 白名单 / 诊断带骨架）:');
const yt1176 = read('web/yuketang.js');
has(yt1176, 'function deepArray', '有 deepArray 下探找条目数组，不死认 data.activities');
has(yt1176, 'function deepConcat', '有 deepConcat 拼多份章节叶');
has(yt1176, 'function looksLikeActs', '按形状判时间轴条目，字段名不同也认');
has(yt1176, 'function looksLikeLeaf', '按形状判章节叶');
has(yt1176, 'function skeleton', '有骨架输出，结构认不出时能把键名发回来');
has(yt1176, '时间轴骨架', '诊断里真的会打时间轴骨架');
has(yt1176, '章节骨架', '诊断里真的会打章节骨架');
has(yt1176, 'function leafWantsAttention', '章节叶不再只认 leaf_type 5/6/19');
if (yt1176.indexOf('if (a.type !== 5 && a.type !== 19) return;') >= 0) {
  fail('yuketang.js 又只收 type 5/19 了（新类型作业会被整批吞掉）');
}
console.log('  ' + '不再只收 type 5/19'.padEnd(28) + '= '
  + (yt1176.indexOf('if (a.type !== 5 && a.type !== 19) return;') < 0));

/* ---- v1.1.77：已过截止的不再占「待完成」，排序按截止时间从近到远
 * （m04098「已过期的不显示在待完成里，这个按时间从近到远排序，就是按紧急
 * 程度排序」）。以前过期条目 open 仍是 true、left 是负数，越老越负 →
 * byDue 把它们全顶到最上面，交不了的东西占满首屏。 */
console.log('\nv1.1.77 checkpoints（已过截止移出待完成 / 按截止时间正序）:');
const ap1177 = read('web/app.js');
has(ap1177, 'expired: (left != null && left < 0)', '作业按截止是否过去打 expired 标记');
has(ap1177, 'expired: (due != null && due < now)', '考试按结束时间打 expired 标记');
has(ap1177, "x.kind === 'work' && x.open && !x.expired", '顶部待做计数不含已过截止');
has(ap1177, "' 条已过截止'", '顶部单独报已过截止条数，不混进待做');
has(ap1177, 'const open = pool.filter(x => hwBucket(x) === \'todo\')', '待完成只收「还能做」的那堆');
has(ap1177, "const expired = pool.filter(x => hwBucket(x) === 'expired')", '已过截止单独一堆');
has(ap1177, "'已过截止 · ' + expired.length", '已过截止单独一段、默认折叠');
has(ap1177, 'const urg = g =>', '按课程排时只用未过期条目算最紧急（全过期则沉底）');
has(ap1177, '(x.open && !x.expired) ? 0 : (x.expired ? 1', '组内：能做的→已过截止→未开始→其余');
has(ap1177, '/* @testable:hwBucket */', '分桶抽成纯函数，测试能单独钉住');
has(ap1177, "if (typeof isDoneStatus === 'function' && isDoneStatus(x.status)) return 'done'", '已完成优先于已过截止');
if (/const open = pool\.filter\(x => x\.open\)\.sort\(byDue\)/.test(ap1177)) {
  fail('app.js 待完成又变成「不管过没过截止都算待做」了（过期会顶到首屏）');
}
console.log('  ' + '待完成已排除过期'.padEnd(28) + '= '
  + (!/const open = pool\.filter\(x => x\.open\)\.sort\(byDue\)/.test(ap1177)));

/* ---- v1.1.78：知到（智慧树）双探针接入（方案 C，诊断中间包）----
 * 从「纯降级桩」往前一步：去 alwaysDegraded、给真登录入口、A 读官方 H5 页 /
 * B 直连只读端点都做成可切探针，真机跑一轮看诊断再定主线。钉住这些符号，
 * 防下一版把「去 alwaysDegraded」或「只读红线」改回去。 */
console.log('\nv1.1.78 checkpoints（知到双探针接入 / 去 alwaysDegraded / 只读）:');
const zhs78 = read('web/zhihuishu.js');
const ap1178 = read('web/app.js');
has(zhs78, '方案 C 双探针诊断版', 'zhihuishu.js 是本版双探针适配器');
has(zhs78, "id: 'zhihuishu', label: '知到 / 智慧树'", '注册了知到来源');
has(zhs78, 'loginUrl: LOGIN_URL', '给了真实登录入口（不是 alwaysDegraded 桩）');
has(zhs78, 'function fetchA', '有 A 探针（读官方作业页快照）');
has(zhs78, 'function fetchB', '有 B 探针（直连只读端点）');
has(zhs78, 'function secretStr', '有纯 JS AES-128-CBC 加密（B 探针）');
has(zhs78, 'getStudentHomework', 'B 探针打作业清单只读端点');
has(zhs78, 'queryShareCourseInfo', 'B 探针打课程列表只读端点');
has(zhs78, '__onZhsFind', 'A 探针的 WebView 回跳');
has(zhs78, 'MODE_KEY', 'A/B 模式可切');
has(zhs78, '一律不碰', '保留了只读不代交的注释红线');
if (/alwaysDegraded\s*:\s*true/.test(zhs78)) fail('zhihuishu.js 又标回 alwaysDegraded（永远降级、不给登录按钮）');
if (/SOURCES\.define\(\{[\s\S]{0,600}alwaysDegraded/.test(zhs78)) fail('define 里还留着 alwaysDegraded');
has(ap1178, "act === 'zhsmode'", 'app.js 委托表有 A/B 切换分支');
has(ap1178, "act === 'zhsopen'", 'app.js 委托表有「打开知到作业页」分支');
has(ap1178, '登录 / 重新登录知到', '知到卡片登录文案按来源分流');
{
  const r = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_zhihuishu.js')], { encoding: 'utf8' });
  console.log('  知到双探针离线测试          =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('知到双探针离线测试未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-6).join(' | '));
}

/* ---- v1.1.78：课程提醒两修复（连堂只提醒一次 / 准时性）----
 * 用户原话「有的课是三个课时，它每节课时前都提醒，应该同一门课只提醒一次。
 * 还有这个提醒有的有问题，有延迟或者不提醒」。钉住两条主路径，防下一版改回去。 */
console.log('\nv1.1.78 checkpoints（连堂只提醒一次 / setAlarmClock 穿透 Doze）:');
const rm78 = read('web/reminder.js');
const sched78 = read('android/src/com/xxmu/helper/ReminderScheduler.java');
has(rm78, '连堂只留最早一节', 'build() 按一门课一周只留最早一节（连堂不重复提醒）');
has(sched78, 'setAlarmClock(', 'Java 主路径改用 setAlarmClock（不被 Doze 节流）');
has(sched78, 'new AlarmManager.AlarmClockInfo(at, null)', '用 AlarmClockInfo 构造真闹钟');
has(sched78, 'setExactAndAllowWhileIdle', '保留 setExactAndAllowWhileIdle 兜底（被拒时仍能挂上）');
{
  const r = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_reminder_fix.js')], { encoding: 'utf8' });
  console.log('  提醒两修复离线测试          =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('提醒两修复离线测试未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-6).join(' | '));
}

/* ---- v1.1.79：知到登录链路修复（杜绝秒关 / 真登录判据独立 / 手动完成）----
 * v1.1.78 真机诊断：okHints 写成裸域名 zhihuishu.com，登录页 onlineweb 自己
 * 就命中，WebActivity 刚 onPageFinished 就判「已登录」秒关，回跳还写下假
 * __bound，结果没真登录却盲发探针，课程/作业接口全 401，两个探针都打不开
 * 登录页。这一版把 okHints 换成永不命中的哨兵，登录完成只认右上角「完成」
 * 按钮，真登录判据独立成 AUTH_KEY，不再认秒关留下的假 __bound。 */
console.log('\nv1.1.79 checkpoints（知到登录链路修复 / 杜绝秒关 / 只读）:');
const zhs79 = read('web/zhihuishu.js');
const ap1179 = read('web/app.js');
has(zhs79, 'v1.1.79', '头注释标出 v1.1.79 登录链路修复');
has(zhs79, 'OK_SENTINEL', 'okHints 用永不命中的哨兵（登录页绝不会命中）');
has(zhs79, 'AUTH_KEY', '真登录判据独立成 AUTH_KEY，不认旧假 __bound');
has(zhs79, 'window[CB]', '覆盖登录回跳，只在「完成」且验到 cookie 才写真登录');
has(zhs79, '不再自动秒关', '诊断首行说明不再自动秒关');
has(zhs79, '方案 C 双探针诊断版', '保留方案 C 双探针标题锚点');
has(zhs79, '一律不碰', '保留只读不代交红线');
has(ap1179, '点右上角', '卡片提示引导用户手动点右上角「完成」');
/* 反向：绝不能再把裸域名当 okHints（URL 常量是 'https://online.zhihuishu.com/'
 * 这种，前面有 online. 不会命中 "'zhihuishu.com'" 这个独立引号串）。 */
if (zhs79.indexOf("'zhihuishu.com'") >= 0) fail('v1.1.79 仍把裸域名 zhihuishu.com 当 okHints（会秒关登录页）');
{
  const r = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_zhihuishu.js')], { encoding: 'utf8' });
  console.log('  知到登录修复离线测试        =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('知到登录修复离线测试未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-6).join(' | '));
}

/* ---- v1.1.80：知到定 B 主线接活（修课程列表请求体字段名 / 删 CAS / 诚实分层）----
 * YG 的 v1.1.79 模式 B 真机诊断：课程列表成功返回 {code:200,result:{totalCount:0,
 * courseOpenDtos:null}}、作业清单 {code:500,message:"For input string: \"\""} ——
 * 都是服务端成功解密 secretStr 之后的正常响应，证明 AES 密钥/端点/cookie 全活，
 * 登录也不再 401。真凶是课程列表请求体：v1.1.79 发的 {pageSize:5,pageNum:0,status:0}
 * 查到 0 门课后拿空 recruitId 占位，才炸出那个 500。本版据 pjm314159/zhs 逐字复刻
 * {status:0,pageNo:1,pageSize:5} + code==200 + result.courseOpenDtos + totalCount 分页，
 * 删纯多余的 CAS 换票 GET，默认模式切 B，无课程/解析失败绝不冒充「没作业」。 */
console.log('\nv1.1.80 checkpoints（知到定 B 主线 / 课程列表字段名 / 只读）:');
const zhs80 = read('web/zhihuishu.js');
const ap1180 = read('web/app.js');
has(zhs80, 'v1.1.83', '头注释标出 v1.1.83 重定向环修复');
has(zhs80, 'function courseIdOf', 'extract_course_id 口径：顶层 courseId=0 下探 courseInfo.courseId');
has(zhs80, 'result.courseOpenDtos', '课程数据读 result.courseOpenDtos（不再猜 rt.shareCourseList）');
has(zhs80, 'totalCount', '分页按 result.totalCount');
has(zhs80, 'pageNo: p', '课程列表请求体用 pageNo（从 1 起）/status/pageSize');
has(zhs80, '业务 code=', '诊断记业务 code=200 成功判据');
has(zhs80, 'function hwResponseOk', '作业清单按 status=200 + studentHomeworkList 判定');
has(zhs80, '本学期没抽到课程', '无课程如实报，不造空 recruitId 占位');
has(zhs80, '不拿空课程号', '删掉会炸 500 的空 recruitId 占位请求');
has(zhs80, '平台确认当前没有待交作业', '每门课都读通的空清单才算诚实空 ok');
has(zhs80, "'A' ? 'A' : 'B'", '默认模式 B（接口直连）作主线，A 可手动切回兜底');
has(zhs80, '一律不碰', '保留只读不代交红线');
has(ap1180, '默认「接口直连」', '卡片文案以「接口直连」为主');
has(ap1180, "['B', 'A']", '卡片按钮顺序 B 在前（主线在前）');
/* 反向：课程列表真实调用不能再用错的 {pageSize,pageNum,status} 请求体，也不能残留 CAS 换票。 */
if (zhs80.indexOf("post(COURSE_API, { pageSize") >= 0) fail('v1.1.80 课程列表仍发错的 pageSize/pageNum 请求体');
if (/cas\/login/.test(zhs80)) fail('v1.1.80 仍残留多余的 CAS 换票 GET（真机 404）');
{
  const r = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_zhihuishu.js')], { encoding: 'utf8' });
  console.log('  知到定 B 主线离线测试        =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('知到定 B 主线离线测试未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-6).join(' | '));
}

/* ---- v1.1.83：知到作业清单重定向环（宿主受控跟跳 + 前端识别/退 A）----
 * 真机诊断：课程列表 200 正常解密，作业清单 2 次请求全部 HTTP code=-1，错误只有
 * 「ProtocolException:Too many follow-up requests: 21」——这是 OkHttp 追到第 21 跳
 * 抛的，旧实现 setInstanceFollowRedirects(true) 一个 Location 都不外露，所以诊断
 * 里除了这行什么都没留下。环的成因是跨域 302 时 Cookie 头被原样搬过去。
 * 本版：Http.java 关掉自动跟随、自己最多跟 5 跳、每跳按新 URL 重取 Cookie、
 * 超限把跳转链写进错误；前端识别环不重试，整轮全是环时自动退回 A 探针。 */
console.log('\nv1.1.83 checkpoints（重定向环 / 受控跟跳 / 退 A 兜底）:');
const zhs83 = read('web/zhihuishu.js');
const http83 = read('android/src/com/xxmu/helper/Http.java');
const main83 = read('android/src/com/xxmu/helper/MainActivity.java');
has(http83, 'MAX_REDIRECTS', 'Http.java 有跟跳上限常量');
has(http83, 'setInstanceFollowRedirects(false)', 'Http.java 主请求关掉自动跟跳（跟跳自己控制）');
has(http83, 'interface CookieSource', 'Http.java 有按 URL 取 Cookie 的回调接口');
has(http83, 'cookieSource.cookieFor', '每一跳按新 URL 重取 Cookie，不跨域照搬');
has(http83, 'TooManyRedirects', '超限时返回可识别的 TooManyRedirects 错误');
has(http83, '跳转链：', '错误文本带完整跳转链，诊断能看见从哪跳到哪');
has(http83, '最多跟 ', '错误文本写明跟跳上限（用户能数出为什么是这几个 302）');
has(http83, 'private static String resolve', 'Location 相对/绝对 URL 解析独立成方法');
has(http83, 'private static HttpURLConnection open', '连接构造搬进 open()，请求头/体集中一处');
has(main83, 'Http.CookieSource', 'MainActivity 把 CookieManager 包成 CookieSource 传下去');
has(main83, 'cookieFor(String u)', '跨域后按新 URL 从 CookieManager 取 Cookie');
has(zhs83, 'function isRedirectLoop', '前端识别重定向环痕迹');
has(zhs83, 'Too many follow-up requests', '前端也认旧宿主的 ProtocolException 文案');
has(zhs83, '重定向环（不再重试）', '识别到环不重试（重试只是再追 20 跳）');
has(zhs83, '全部是重定向环', '整轮全是环时进降级分支');
has(zhs83, '改读作业页快照', '整轮全环自动退回 A 探针读作业页快照');
/* 反向：主请求路径不许再出现自动跟随；只有下载/上传那两条独立路径可以留。 */
{
  const autoFollow = (http83.match(/setInstanceFollowRedirects\(true\)/g) || []).length;
  console.log('  Http.java 自动跟跳残留处数        =', autoFollow, '（下载/上传路径允许保留）');
  if (autoFollow > 2) fail('v1.1.83 Http.java 仍有 ' + autoFollow + ' 处自动跟跳（只允许下载路径保留）');
}
if (!/hop \+ 1 > MAX_REDIRECTS/.test(http83)) fail('v1.1.83 跟跳上限没落在循环里（防配置了却不用）');
{
  const r = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_zhihuishu.js')], { encoding: 'utf8' });
  console.log('  知到重定向环离线测试          =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('知到重定向环离线测试未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-6).join(' | '));
}
/* 真跑一遍 Http.request：起本地服务造 302 环 / 单跳 / 303 / 307 四种现场，
 * 并用服务端收到的请求轨迹反证「每跳按新 URL 重取 Cookie」。断言再全也只是读文本，
 * 这一条才是运行时证据。 */
{
  const r = require('child_process').spawnSync('python',
    ['-X', 'utf8', path.join(root, 'tools', 'test_http_redirect.py')],
    { encoding: 'utf8', cwd: root });
  console.log('  Http 受控跟跳运行时验证        =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('Http 受控跟跳运行时验证未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-8).join(' | '));
}

/* ---- v1.1.81：方案 B 自动刷新 + 雨课堂扫码登录链路修复 ----
 * YG m01416「雨课堂扫码登录没成功…能不能像学习通一样自动重新抓取」选 B。
 * 学习通不是后台轮询：CX.sync 只在登录成功 / 点刷新 / 解锁触发、靠 cookie 长效。
 * 三平台（雨课堂 / 喜鹊 / 知到）经 SOURCES.define 接入后，框架里一次都没有
 * 冷启动 / 切回前台 / 前台常驻静默补刷。本版在 sources.js 补统一调度器
 * autoSync（单飞 + 串行不并发 + 最小间隔 600s 防限流 + 跳过没登录/失效/从没
 * 成功过的来源 + 静默零 toast），app.js 挂冷启动双 rAF / window.__onResume
 * （MainActivity.onResume 已在喊）/ 30 分钟前台定时器三处；雨课堂登录修
 * 知到 v1.1.78 同款坑（okHints 秒关 → 假 __bound → 全 50000）：哨兵 +
 * AUTH_KEY 真登录判据 + 覆盖回跳 + 50000 收 stale 写区域与两条疑似原因。 */
console.log('\nv1.1.81 checkpoints（方案 B 自动刷新 / 雨课堂扫码修复 / 只读）:');
const src81 = read('web/sources.js');
const ap1181 = read('web/app.js');
const ykt81 = read('web/yuketang.js');
has(src81, 'function autoSync', 'sources.js 自动刷新调度器 autoSync');
has(src81, 'AUTO_RUNNING', '单飞：AUTO_RUNNING 期间第二次直接跳过');
has(src81, 'AUTO_GAP = 600', '最小间隔 600 秒防限流（学习通 3004 教训）');
has(src81, 't - synced < AUTO_GAP', '距上次成功不满间隔的来源跳过');
has(src81, 'function statusFingerprint', '指纹比对：变了才回调重画');
has(src81, 'autoDiag', '自动刷新留诊断账 autoDiag');
has(src81, 'autoSync, autoDiag, autoGap', '三个新方法透出到 SOURCES 公共接口');
has(ap1181, 'function autoSyncBoot', 'app.js 挂自动刷新调度');
has(ap1181, 'window.__onResume = function', '接上 MainActivity.onResume 的回前台钩子');
has(ap1181, '30 * 60 * 1000', '前台常驻每 30 分钟静默补刷一次');
has(ap1181, "kick('cold')", '冷启动双 rAF 后补刷一次');
has(ap1181, "if (document.hidden) return;", '后台不刷（document.hidden 直接返回）');
has(ap1181, 'const redrawIfChanged = function (changed)', '静默回调只重画、不弹 toast/showTip');
has(ap1181, "Host.setPref('xxmu_ykt_auth', '')", '切区域时清掉雨课堂真登录判据');
has(ykt81, 'v1.1.81', '头注释标出 v1.1.81 登录链路修复');
has(ykt81, 'OK_SENTINEL', '雨课堂 okHints 用永不命中哨兵（杜绝扫码中间页秒关）');
has(ykt81, "var AUTH_KEY = 'xxmu_ykt_auth'", '真登录判据独立成 AUTH_KEY');
has(ykt81, 'function authed()', 'authed() 只认 AUTH_KEY，不认旧假 __bound');
has(ykt81, 'function curLoggedIn() { return authed() && hasCookie(); }', '登录态 = 真登录判据 + 区域 cookie 双判据');
has(ykt81, 'window[CB] = function (ok, acct)', '覆盖登录回跳，点完成且验到 cookie 才写真登录');
has(ykt81, '当前区域：', '50000 诊断写明当前区域');
has(ykt81, '两条最可能的原因', '50000 诊断写明两条疑似原因（区域 / 没拿到 sessionid）');
has(ykt81, "state: 'stale'", '登录失效收成 stale（不再误判 degraded 空清单）');
has(ykt81, '只读：不代签到、不代作答、不代发帖', '保留只读不代交红线');
/* 反向：okHints 绝不能再写业务页片段（会被扫码中间页 u.contains 命中秒关）。 */
if (ykt81.indexOf("'/web/course||/web/student") >= 0) fail('v1.1.81 雨课堂仍用业务页片段当 okHints（会秒关扫码页）');
/* 反向：autoSync 函数体内绝不能经过 SrcUI.sync（那条降级会 showTip 弹满屏）；
 * 登录回跳里那处 window.SrcUI.sync 是合法的，不算在这里。 */
{
  const body81 = (src81.slice(src81.indexOf('function autoSync'))).split('function autoDiag')[0];
  if (/SrcUI\.sync/.test(body81)) fail('v1.1.81 自动刷新误走 SrcUI.sync（会弹满屏 toast）');
  has(body81, 's.refresh(function () {})', 'autoSync 直接调 s.refresh（静默落盘）');
}
{
  const r1 = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_sources.js')], { encoding: 'utf8' });
  console.log('  自动刷新调度器离线测试      =', r1.status === 0 ? 'PASS' : 'FAIL');
  if (r1.status !== 0) fail('自动刷新调度器离线测试未过：' +
    ((r1.stdout || '') + (r1.stderr || '')).trim().split('\n').slice(-6).join(' | '));
  const r2 = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_yuketang.js')], { encoding: 'utf8' });
  console.log('  雨课堂登录修复离线测试      =', r2.status === 0 ? 'PASS' : 'FAIL');
  if (r2.status !== 0) fail('雨课堂登录修复离线测试未过：' +
    ((r2.stdout || '') + (r2.stderr || '')).trim().split('\n').slice(-6).join(' | '));
}

/* ---- v1.1.82：修「雨课堂的作业有重复出现」----
 * YG m02148 真机截图：同一条「第十四次作业」列了两张卡（作业卡 + 📝 考试卡），
 * 截止同为 2026-11-15 20:00。根因＝雨课堂 upcomingExam 里混进了带截止的作业，
 * examsOf() 无差别收成考试，同一条又从时间轴/章节叶进 works。
 * 修法＝适配器层 dedupExams()：归一化名字 + 截止不冲突判重复，留信息更全的
 * 作业卡，撞名假考试丢掉、exams 自身同名同起止合成一条；截止差 >60s 的真考试
 * 不动。去重必须源特异放适配器，不能放 renderHomework（跨来源同名是合法条目）。 */
console.log('\nv1.1.82 checkpoints（雨课堂作业去重 / 适配器层 / 只读）:');
const ykt82 = read('web/yuketang.js');
has(ykt82, 'v1.1.82', '头注释标出 v1.1.82 作业去重');
has(ykt82, 'function dedupName(s)', '名字归一化 dedupName（去空格标点大小写）');
has(ykt82, 'function dedupTime(s)', '截止时间解析 dedupTime');
has(ykt82, 'function dedupExams(works, exams)', '适配器层去重函数 dedupExams');
has(ykt82, 'Math.abs(wt - et) > 60000', '截止差 >60s 才判真考试、不误删');
has(ykt82, 'if (!ws[i].end && e.end) ws[i].end = e.end;', '作业卡没截止时补回考试卡读到的时间');
has(ykt82, 'if (seen[sk])', 'exams 自身同名同起止重复推送合成一条');
has(ykt82, 'var ded = dedupExams(works, exams);', '主流程 works 建成后调去重');
has(ykt82, 'exams = ded.exams;', '用去重后的 exams 继续（计数/降级判据都对）');
has(ykt82, 'var emptyDed = dedupExams([], exams);', '零课程早退分支也合一下 exams 自身重复');
has(ykt82, '去重：删掉 ', '诊断写明删掉几张重复作业卡');
has(ykt82, '只读：不代签到、不代作答、不代发帖', '保留只读不代交红线');
/* 反向：去重绝不能写进渲染层（跨来源同名是不同条目，会误删别的平台）。 */
{
  const ap1182 = read('web/app.js');
  if (/dedupExams|dedupName\(/.test(ap1182)) fail('v1.1.82 去重误写进 app.js 渲染层（跨来源同名会误删）');
}
{
  const r = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_yuketang.js')], { encoding: 'utf8' });
  console.log('  雨课堂作业去重离线测试      =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('雨课堂作业去重离线测试未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-6).join(' | '));
}

/* ---- v2.2.0：作业截止 / 考试开考提醒（截止哨兵）----
 * YG m03142「把能更新的地方都更新」。上一版只有课程提醒：reminder.js 的
 * build() 只遍历 DATA.courses，一条作业截止都没挂 —— 而作业数据（works.end、
 * exams.start/end）早就躺在 __HWITEMS 里，三档通道也早就有，这是最便宜的真空。
 *
 * 为什么单独钉这几条：
 *   - 两个开关必须是两件事。课程天天有、作业这周就三门，一个总开关会逼人
 *     二选一：不想被上课铃吵的人只好连作业提醒一起关掉。
 *   - 默认必须关。老用户升级后凭空多出一条从没开过的提醒，比没有更糟。
 *   - apply() 不能再「课程开关关着就整段 return 0」—— 只开作业提醒的人会一条
 *     都挂不上，而且没有任何报错。
 *   - Java 侧三类文案必须分开：把作业说成「15 分钟后上课」比不提醒还误导。 */
console.log('\nv2.2.0 checkpoints（作业截止 / 考试开考提醒）:');
{
  const rem = read('web/reminder.js');
  const idx22 = read('web/index.html');
  has(idx22, 'id="remindHwRow"', 'index.html 有作业截止那一行');
  has(idx22, 'id="remindHwStat"', 'index.html 有作业截止状态读数');
  has(rem, 'const KEY_HW = ', 'reminder.js 有独立作业开关键');
  has(rem, 'const KEY_HW_LEAD = ', 'reminder.js 有作业提前量键');
  has(rem, 'const KEY_EXAM_LEAD = ', 'reminder.js 有考试提前量键');
  has(rem, 'function buildHw()', 'reminder.js 有 buildHw()');
  has(rem, 'function buildAll()', 'reminder.js 有 buildAll()');
  /* reminder.js 与 learnplus/waterwatch 不同：它不该自启动，一律由 app.js
   * 显式调 REMINDER.init()（闹钟要在课表加载完之后才算得出来）。所以这里钉的是
   * 「IIFE 外面不许有裸调用」，而不是那些模块的 typeof 守卫。 */
  {
    const tail22 = rem.slice(rem.lastIndexOf('})();'));
    if (/^\s*REMINDER\.init\s*\(/m.test(tail22)) fail('v2.2.0 reminder.js 在 IIFE 外自启动了（应由 app.js 调 init）');
    has(rem.slice(-80), '})();', 'reminder.js 以 IIFE 收尾（不自启动）');
  }
  has(rem, 'kind: ', 'buildHw 产出 kind 字段（Java 侧靠它换文案）');
  has(rem, 'due: ', 'buildHw 产出 due 字段（Java 侧算「还有 N 小时」）');
  has(read('web/app.js'), 'window.__HWITEMS', 'app.js 仍导出 __HWITEMS（buildHw 的唯一数据源）');
  /* 反向：buildHw 不能自己走网络/自己解析作业 —— 数据只有 __HWITEMS 一个来源。 */
  const hwBody = rem.slice(rem.indexOf('function buildHw('), rem.indexOf('function buildAll('));
  if (/fetch\s*\(|XMLHttpRequest|Host\.http/.test(hwBody)) fail('v2.2.0 buildHw 里出现网络调用（作业数据只该来自 __HWITEMS）');
  /* 反向：作业提醒不能复用课程那个 mode/mins 键（会互相踩）。 */
  if (/pref\(KEY_MODE/.test(hwBody) || /pref\(KEY_MINS/.test(hwBody)) fail('v2.2.0 buildHw 误用课程提醒的键');
  has(hwBody, 'isDoneStatus(', 'buildHw 用 isDoneStatus 挡掉已交的');
  has(hwBody, 'x.expired === true', 'buildHw 显式挡掉 expired');
}
{
  const recv = read('android/src/com/xxmu/helper/ReminderReceiver.java');
  const sch22 = read('android/src/com/xxmu/helper/ReminderScheduler.java');
  const act22 = read('android/src/com/xxmu/helper/MainActivity.java');
  has(recv, 'CHANNEL_TASK', 'Receiver 有作业/考试独立 channel');
  has(recv, 'KIND_HW', 'Receiver 认 hw 类');
  has(recv, 'KIND_EXAM', 'Receiver 认 exam 类');
  has(recv, 'normKind(', 'Receiver 有 kind 归一化（缺字段回落 class）');
  has(sch22, 'putExtra("kind"', 'Scheduler 把 kind 带进 intent');
  has(sch22, 'putExtra("due"', 'Scheduler 把 due 带进 intent');
  has(act22, 'previewTaskReminder', 'MainActivity 有作业提醒预览桥');
  has(read('web/index.html'), 'src="reminder.js"', '仍引入 reminder.js');
  /* 反向：课程那条老文案不能被顺手改坏，否则老用户会以为上课提醒没了。 */
  has(recv, '分钟后上课', '课程文案仍是「N 分钟后上课」');
}
{
  const r = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_hwremind.js')], { encoding: 'utf8' });
  console.log('  作业/考试提醒离线测试        =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('作业/考试提醒离线测试未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-6).join(' | '));
}

/* ---------------------------------- v2.3.0 ---------------------------------
 * 现在一屏（NOWLINE）：课表页顶部一条「现在上什么 / 下一节几点 / 这一节哪间空」。
 *
 * 钉三件事：
 *   1. 三块 DOM 都在（#nowMain / #nowSub / #nowRooms）+ script 顺序在 app.js 之后
 *      —— 它要用 DATA / TIMES / PERIODS / blocksOf / CUR_TAB，早一行全是 undefined。
 *   2. 三条不许编的红线：读不到钟点必须 unknown 而不是判「课上完了」；
 *      教室缺行必须算 unknown 而不是算空；不许用 setInterval 轮询（用递归
 *      setTimeout，切走页面就停），否则后台会一直跑。
 *   3. 空教室按钮只能调 KFREE.open()，不许自己发教务请求（矩阵有 5 分钟缓存，
 *      自己发等于绕过缓存、把登录态打失效）。 */
console.log('\nv2.3.0 checkpoints（现在一屏）:');
{
  const idx23 = read('web/index.html');
  const now = read('web/nowline.js');
  has(idx23, 'id="nowLine"', 'index.html 有 #nowLine');
  has(idx23, 'id="nowMain"', 'index.html 有 #nowMain');
  has(idx23, 'id="nowSub"', 'index.html 有 #nowSub');
  has(idx23, 'id="nowRooms"', 'index.html 有 #nowRooms');
  has(idx23, 'id="nowFree"', 'index.html 有空教室按钮');
  has(idx23, 'src="nowline.js"', 'index.html 引入 nowline.js');
  /* script 顺序：nowline 必须在 app.js 之后（它读 app.js 的顶层 let）。 */
  {
    const ia = idx23.indexOf('src="app.js"');
    const inow = idx23.indexOf('src="nowline.js"');
    const ifree = idx23.indexOf('src="free.js"');
    if (!(ia > 0 && inow > ia)) fail('v2.3.0 nowline.js 必须在 app.js 之后（要用 DATA/TIMES/blocksOf）');
    if (!(ifree > 0 && inow > ifree)) fail('v2.3.0 nowline.js 必须在 free.js 之后（要用 KFREE.open）');
  }
  /* 三条不许编。 */
  has(now, 'unknown = true', '读不到钟点会置 unknown');
  has(now, '教务没给', '教室缺数据时如实说教务没给');
  if (/setInterval\s*\(/.test(now)) fail('v2.3.0 nowline.js 不该用 setInterval（切走页面停不下来）');
  has(now, 'setTimeout(', '用递归 setTimeout 走时钟');
  has(now, "CUR_TAB !== 'kb'", '不在课表页就不排下一次');
  /* 空教室只走 KFREE.open()。 */
  has(now, 'KFREE.open()', '空教室按钮调 KFREE.open()');
  if (/(fetch|XMLHttpRequest|Host\.http)\s*\(/.test(now)) fail('v2.3.0 nowline.js 自己发网络请求了（空教室要走 KFREE.open 的缓存）');
  /* 双皮肤样式都得有。 */
  has(read('web/app.css'), '.now-line', 'app.css 有经典皮肤 .now-line');
  has(read('web/nova-skin.css'), '.now-line', 'nova-skin.css 有 NOVA 皮肤 .now-line');
  /* switchTab 里要重画：不然从别的页切回来那行还停在上次的时间。 */
  has(read('web/app.js'), 'NOWLINE.paint', 'switchTab 会重画现在一屏');
}
{
  const r = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_nowline.js')], { encoding: 'utf8' });
  console.log('  现在一屏离线测试              =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('现在一屏离线测试未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-6).join(' | '));
}

console.log('\nv2.4.0 checkpoints（专注记录可视化）:');
{
  const foc = read('web/focus.js');
  const idx = read('web/index.html');
  /* 三个纯函数与常量都在。 */
  has(foc, 'function histo(', 'focus.js 有 histo()');
  has(foc, 'function streak(', 'focus.js 有 streak()');
  has(foc, 'function peakOf(', 'focus.js 有 peakOf()');
  has(foc, 'const HIST_DAYS = 14', 'HIST_DAYS 是 14');
  /* 不新增存储字段：画的还是那份 log。 */
  if (!/function paintHisto\(state\)/.test(foc)) fail('v2.4.0 paintHisto 要接收 state（吃现有 log，不新增存储）');
  if (/localStorage/.test(foc.slice(foc.indexOf('function histo'), foc.indexOf('function streak')))) {
    fail('v2.4.0 histo() 不该自己读存储（纯函数，方便离线测）');
  }
  /* 三个函数都得导出，夹具才调得到。 */
  const tail = foc.slice(foc.lastIndexOf('return {'));
  ['histo', 'streak', 'peakOf', 'paintHisto'].forEach(n => {
    if (!new RegExp('\\b' + n + '\\b').test(tail)) fail('v2.4.0 ' + n + ' 没导出');
  });
  /* DOM 两处。 */
  has(idx, 'id="focusHisto"', 'index.html 有 #focusHisto');
  has(idx, 'id="focusHint"', 'index.html 有 #focusHint');
  /* 双皮肤样式。 */
  has(read('web/app.css'), '.focus-histo', 'app.css 有经典皮肤 .focus-histo');
  has(read('web/nova-skin.css'), '.focus-histo', 'nova-skin.css 有 NOVA 皮肤 .focus-histo');
  /* 0 分钟那天要留基线，不能画成消失。 */
  has(read('web/app.css'), '.fh-zero', 'app.css 有 .fh-zero（0 分钟留底线）');
}
{
  const r = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_focuslog.js')], { encoding: 'utf8' });
  console.log('  专注记录离线测试              =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('专注记录离线测试未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-6).join(' | '));
}

console.log('\nv2.5.0 checkpoints（备份与导出）:');
{
  const ex = read('web/export.js');
  const idx2 = read('web/index.html');
  const app = read('web/app.js');
  const appcss = read('web/app.css');
  const nova = read('web/nova-skin.css');
  /* 白名单与敏感名单：两边都得在，且不能有交集。 */
  has(ex, "const SECRET = [", '  export.js 有敏感名单');
  has(ex, "const PICK = [", '  export.js 有导出白名单');
  ['xxmu_water_token', 'xxmu_ykt_auth', 'xxmu_zhs_auth', 'xxmu_admin_key',
    'xxmu_license', 'xxmu_acct_cx'].forEach(k => {
      if (ex.indexOf("'" + k + "'") < 0) fail('v2.5.0 敏感键 ' + k + ' 没进 SECRET（会跟着备份走）');
    });
  /* 不能扫前缀。 */
  if (/PICK\s*=\s*[^;]*Object\.keys/.test(ex)) fail('v2.5.0 白名单不能靠扫 xxmu_ 前缀生成');
  /* 三个纯函数带标记。 */
  ['buildBackup', 'countOf', 'summary'].forEach(n => {
    if (ex.indexOf('@testable:' + n) < 0) fail('v2.5.0 ' + n + ' 缺 @testable 标记');
  });
  has(ex, 'typeof module === \'undefined\'', '  export.js 自启动守卫用 typeof module');
  if (ex.replace(/\/\*[\s\S]*?\*\//g, '').indexOf('!module.exports') >= 0) {
    fail('v2.5.0 export.js 不能写 !module.exports（浏览器里是 ReferenceError）');
  }
  /* 落盘要读前缀，不能把所有返回值当成功。 */
  has(ex, "indexOf('OK:')", '  saveFile 读 OK: 前缀');
  has(ex, "indexOf('ERR:')", '  saveFile 读 ERR: 前缀');
  /* 不许发网络。 */
  if (/\bfetch\s*\(/.test(ex) || /XMLHttpRequest/.test(ex)) {
    fail('v2.5.0 export.js 一次网络请求都不发');
  }
  /* 时间戳必须是本地时间。先剥注释再查 —— 文件头正在解释「不要用
   * toISOString」，直接 indexOf 会把说明文字判成违规（v2.1.0 踩过）。 */
  const exCode = ex.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  if (/toISOString/.test(exCode)) fail('v2.5.0 不能用 toISOString（UTC 会早 8 小时）');
  /* DOM 与接线。 */
  has(idx2, 'id="rowExport"', '  index.html 有 #rowExport');
  has(idx2, 'src="export.js"', '  index.html 加载 export.js');
  {
    const iex = idx2.indexOf('src="export.js"');
    const ia = idx2.indexOf('src="app.js"');
    if (iex < 0 || ia < 0 || iex < ia) fail('v2.5.0 export.js 必须在 app.js 之后（openPanel 要调 parkTools）');
  }
  has(ex, "getElementById('rowExport')", '  export.js 自己绑 #rowExport');
  has(ex, 'parkTools', '  openPanel 会先 parkTools');
  /* Java 侧桥与新方法。 */
  const ma = read('android/src/com/xxmu/helper/MainActivity.java');
  has(ma, 'public String exportText(String name, String content)', '  Host 有 exportText 桥');
  has(ma, 'private String exportTextFile(', '  MainActivity 有 exportTextFile 落盘实现');
  has(ma, 'MediaStore.Downloads.EXTERNAL_CONTENT_URI', '  API 29+ 走 MediaStore.Downloads');
  has(ma, 'IS_PENDING', '  写完 IS_PENDING 置 0（否则别的应用读到半截文件）');
  has(ma, 'RELATIVE_PATH', '  写下载目录用 RELATIVE_PATH（免存储权限）');
  has(ma, 'getExternalFilesDir', '  低版本退回 App 私有外部目录');
  has(ma, 'return "ERR:', '  失败要返回 ERR: 人话，不静默');
  /* 双皮肤样式。 */
  has(appcss, '.ex-acts', '  app.css 有经典皮肤 .ex-acts');
  has(nova, '.ex-acts', '  nova-skin.css 有 NOVA 皮肤 .ex-acts');
  has(appcss, '.ex-bad', '  app.css 有 .ex-bad');
  has(nova, '.ex-bad', '  nova-skin.css 有 .ex-bad');
}
{
  const r = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_export.js')], { encoding: 'utf8' });
  console.log('  备份与导出离线测试            =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('备份与导出离线测试未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-6).join(' | '));
}

console.log('\nv2.6.0 checkpoints（从教务读成绩）:');
{
  const gp = read('web/gradepull.js');
  const gd = read('web/grades.js');
  const idx3 = read('web/index.html');
  const appcss2 = read('web/app.css');
  const nova2 = read('web/nova-skin.css');
  const CODE = gp.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

  /* 三个纯函数与它们的标记。 */
  ['parseGradeTable', 'mergeInto', 'looksStale', 'isGradeWord', 'rowsOf', 'colsOf', 'cellText']
    .forEach((n) => has(gp, '/* @testable:' + n + ' */', '  gradepull.js 有 @testable:' + n));

  /* 只读纪律：三条都不能出现。 */
  if (/\bfetch\s*\(/.test(CODE)) fail('v2.6.0 gradepull.js 自己发 fetch 了');
  if (/XMLHttpRequest/.test(CODE)) fail('v2.6.0 gradepull.js 用了 XMLHttpRequest');
  if (/['"]POST['"]/.test(CODE)) fail('v2.6.0 gradepull.js 出现 POST（这一层只能 GET）');
  has(gp, 'XXMU.netCk(', '  gradepull.js 走 XXMU.netCk（带教务 Cookie）');

  /* 不许按位置硬取列号 —— 各校列序不一样。 */
  if (/cells\[\s*[2-9]\s*\]/.test(CODE)) fail('v2.6.0 gradepull.js 按位置硬取列号了');

  /* 三条候选路径与域名。 */
  has(gp, 'xscj.stuckcj.jsp', '  gradepull.js 候选 1（stuckcj）');
  has(gp, 'xscj.wdcj.jsp', '  gradepull.js 候选 2（wdcj）');
  has(gp, 'cjcx.xscj.jsp', '  gradepull.js 候选 3（cjcx）');
  has(gp, "https://qgjw.hamu.edu.cn", '  gradepull.js 域名与 sync.js 一致（新域 hamu）');

  /* 文字等级绝不换算：源码里不许出现把「优秀」映射成数字的表。 */
  if (/优秀['"]?\s*[:=]\s*\d/.test(CODE)) fail('v2.6.0 gradepull.js 把文字等级换算成分数了');

  /* 首页与入口。 */
  has(idx3, 'src="gradepull.js"', '  index.html 引了 gradepull.js');
  has(idx3, 'id="rowExport"', '  index.html 仍有 #rowExport（v2.5.0 不能被顶掉）');
  const igp = idx3.indexOf('src="gradepull.js"');
  const igd = idx3.indexOf('src="grades.js"');
  const iap = idx3.indexOf('src="app.js"');
  if (!(igp > igd)) fail('v2.6.0 gradepull.js 必须在 grades.js 之后（面板要探测 GRADEPULL）');
  if (!(iap > igp)) fail('v2.6.0 gradepull.js 必须在 app.js 之前（app.js 会建 #sheet）');
  has(gd, 'GRADEPULL.openPanel', '  grades.js 里挂了「从教务读成绩」入口');

  /* 双皮肤样式。 */
  has(appcss2, '.gp-row', '  app.css 有经典皮肤 .gp-row');
  has(appcss2, '.gp-sum', '  app.css 有经典皮肤 .gp-sum');
  has(nova2, '.gp-row', '  nova-skin.css 有 NOVA 皮肤 .gp-row');
  has(nova2, '.gp-sum', '  nova-skin.css 有 NOVA 皮肤 .gp-sum');
}
{
  const r = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_gradepull.js')], { encoding: 'utf8' });
  console.log('  从教务读成绩离线测试          =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('从教务读成绩离线测试未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-6).join(' | '));
}

console.log('\nv2.7.0 checkpoints（界面这一轮）:');
{
  const appcss2 = read('web/app.css');
  const nova2 = read('web/nova-skin.css');
  const rw = read('web/app.js');
  const no2 = read('web/nova-organs.js');
  const nocss = read('web/nova-organs.css');

  /* 课卡断行：三处都要对，缺一处就回到竖排。
   * app.css 管经典皮肤与共用，nova-skin.css:204 管 NOVA 浅色档
   * （nova-medium.css 那组没写 padding，所以这里仍是唯一生效来源）。 */
  if (/\.c b\{[^}]*word-break:\s*break-all/.test(appcss2.replace(/\n/g, '')))
    fail('v2.7.0 .c b 还是 word-break:break-all（课名会被逐字竖排）');
  has(appcss2, 'overflow-wrap:break-word', '  app.css .c b 用 overflow-wrap 兜底');
  has(nova2, '3px 1px 3px 3px !important', '  nova-skin.css .c 内边距让出横向空间');

  /* 课卡不再重复印起始钟点：只在连堂时印结束钟点。 */
  has(rw, 'if (b.span > 1) box.appendChild', '  app.js 只在连堂课卡印结束钟点');

  /* 读数条：三列必须来自结构化数值，不许再抠别人 textContent。 */
  has(rw, 'window.__HWSTAT', '  app.js 暴露 __HWSTAT');
  has(no2, "data-hw", '  nova-organs.js 读数条用 data-hw 自己的键');
  has(no2, 'function syncText(', '  nova-organs.js 有 syncText（短格式）');
  has(no2, 'function parseStamp(', '  nova-organs.js 有 parseStamp');
  if (/data-src="(hwcount|hwStat|syncAt)"/.test(no2))
    fail('v2.7.0 读数条又回去抠 #hwcount/#hwStat/#syncAt 的 textContent 了');

  /* 待考口径：没交卷且没过期，不要求 open。 */
  if (!/openExams\s*=\s*items\.filter\(x\s*=>\s*x\.kind\s*===\s*'exam'\s*&&\s*!x\.expired/.test(rw))
    fail('v2.7.0 待考口径不是「没交卷且没过期」——未开考的考试会数不到');

  /* 两处 UI：按钮主色、波浪线收掉、whoami 不再放假值。 */
  has(nova2, '.kb-bar-acts .btn.soft', '  nova-skin.css 给课表底部按钮补了主色');
  const dd = nocss.split('.nv-doodle{');
  if (!(dd.length > 1 && /display:none/.test(dd[1].slice(0, 120))))
    fail('v2.7.0 .nv-doodle 没关掉（我的页顶部会留一根孤立波浪线）');
  const host = rw.split('if (!hasHost())')[1] || '';
  if (/'（需在 App 内使用）'/.test(host.slice(0, 800)))
    fail('v2.7.0 #whoami 又写「（需在 App 内使用）」了（铭牌会把它当成学号印出来）');

  /* 同步时刻的短格式：铭牌与读数条共用一份，不许各自复制。 */
  const syncDefs = (no2.match(/function syncText\(/g) || []).length;
  if (syncDefs !== 1) fail('v2.7.0 syncText 出现了 ' + syncDefs + ' 份（应当只有模块顶层那一份）');
}

console.log('\nv2.8.0 checkpoints（可读性这一轮）:');
{
  const acss = read('web/app.css');
  const mcss = read('web/nova-medium.css');
  const pcss = read('web/nova-polish.css');
  const ocss = read('web/nova-organs.css');
  const aw = read('web/app.js');

  /* ① 五个底/字令牌必须还是调过的深值。退回旧值就等于回到 2.58~3.42 那一档。 */
  has(acss, '--pencil:#706046;', '  浅色 --pencil 是 #706046（三底 ≥4.75）');
  has(acss, '--pencil:#B0A085;', '  深色 --pencil 是 #B0A085（三底 ≥5.14）');
  has(acss, '--warn:#83560A;', '  浅色 --warn 是 #83560A（纸面 ≥4.96）');
  has(acss, '--on-yellow:#2A2018;', '  深色黄底专用深字 --on-yellow');
  has(acss, '--oncolor-dim:rgba(23,18,14,.82);',
      '  深色 --oncolor-dim 收到 .82（.72 压红只剩 4.38）');

  /* ② 作业卡状态色：浅色档改 app.js 常量，深色档走令牌。 */
  has(aw, "'未交': '#A8201A'", '  HW_COLORS 未交是 #A8201A（纸面 8+）');
  has(aw, "'待做': '#9E5009'", '  HW_COLORS 待做是 #9E5009（纸面 6+）');
  has(aw, 'const HW_INK = {', '  app.js 有 HW_INK（倒计时字色收口）');
  has(acss, '--hw-threat:#FF8A80;', '  深色作业威胁色走令牌 --hw-threat');
  /* 注释里正解释「为什么不再用 #d93025」 —— 先剥注释再判，否则自己判自己红。 */
  const awCode = aw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  if (/#d93025|#e8710a/.test(awCode))
    fail('v2.8.0 app.js 又出现 #d93025/#e8710a（纸面上只有 3~4）');

  /* ③ 两处字号：节次钟点与课卡下课时间。 */
  const gtSplit = mcss.split('#grid .gp .gt{');
  if (!(gtSplit.length > 1 && /var\(--n-ink\)/.test(gtSplit[1].slice(0, 160))))
    fail('v2.8.0 nova 浅色档 .gp .gt 不是 --n-ink（--n-ink-2 只有 4.16）');
  has(pcss, 'font-size:10px !important', '  nova-polish.css .pr/.pr2 提到 10px');
  if (/font-size:9px !important/.test(pcss))
    fail('v2.8.0 nova-polish.css 还有 9px 的课卡钟点（低于 10px 地板）');

  /* ④ 一批 8-9px 小标提到 10px。 */
  [[ocss, '.nv-clip-tag', 'CAMPUS WIKI'],
   [ocss, '.nv-ticket-note', '饮水机说明'],
   [ocss, '.nv-ticket-state', '未绑定']].forEach(function (t) {
    const seg = t[0].split(t[1] + '{');
    if (!(seg.length > 1 && /(?:font|font-size):[^;}]*\b(?:8|9)px/.test(seg[1].slice(0, 200))))
      return;
    fail('v2.8.0 ' + t[1] + '（' + t[2] + '）还是 8~9px');
  });

  /* ⑤ 反过来：这段改动全靠审计脚本量化，脚本本身要在。 */
  if (!fs.existsSync(path.join(root, 'design/sketch/_audit_type.js')))
    fail('v2.8.0 缺少 design/sketch/_audit_type.js（对比度审计得能复跑）');
}

/* ------------------------------------------------------------------------- *
 * v2.9.0：把工具卡真的摆出来看之后改的五处
 *
 * 这一轮的每一条都是「图上看出来的」，不是想出来的：半框里的卡被
 * nth-of-type 当成第四张彩纸、折叠行的荧光笔横穿整卡、深色荧光笔把字吃掉、
 * 面板里的 provider 卡胶带被上沿裁掉、铭牌里长的数据来源读数被裁成「内…」。
 * 断言写的是「别再退回去」，字面量都取实际落盘的规则片段。
 * ------------------------------------------------------------------------- */
console.log('\nv2.9.0 checkpoints（工具卡走查这一轮）:');
{
  const acss9 = read('web/app.css');

  /* ① 半框里的 sheet-only 卡必须是透明白底 + 默认红胶带。
   * `.card:nth-of-type(4n+4)` 的特异性 (0,2,0) 高过 `.sheet-only` (0,1,0)，
   * 只写 .sheet-only 会被彩纸底盖回来。 */
  has(acss9, '.sh-box .sheet-only,.sh-box .card.sheet-only{',
      '  半框内 sheet-only 走透明底（压过 nth-of-type 彩纸）');
  const so9 = acss9.split('.sh-box .sheet-only,.sh-box .card.sheet-only{');
  if (!(so9.length > 1 && /background:transparent/.test(so9[1].slice(0, 300))))
    fail('v2.9.0 sheet-only 没设成 background:transparent（彩纸底会盖回来）');
  if (!(so9.length > 1 && /isolation:isolate/.test(so9[1].slice(0, 300))))
    fail('v2.9.0 sheet-only 缺 isolation:isolate（荧光笔 z-index:-1 会沉到纸底下面）');

  /* ② 半框里「卡中卡」（provider 卡）不许再贴胶带：第一条会被 .sh-box 上沿裁半截。 */
  has(acss9, '.sh-box .sheet-only .card::before,',
      '  半框内卡中卡不贴胶带（会被上沿裁半截）');

  /* ③ 折叠行必须是 inline-flex，否则 .hwsec::after 的 left:0/right:0 会横穿整卡。 */
  const fold9 = acss9.split('.hwsec.fold{');
  if (!(fold9.length > 1 && /display:inline-flex/.test(fold9[1].slice(0, 220))))
    fail('v2.9.0 .hwsec.fold 不是 inline-flex（荧光笔会横穿整张卡）');

  /* ④ 深色档荧光笔收到 .14，且折叠行字色提到 --ink2。
   * 原样 .6 时条色 rgb(158,129,66)，--pencil 只有 1.45、--ink2 1.89。 */
  const darkAf = acss9.split('html[data-theme="dark"] .hwsec::after,');
  if (!(darkAf.length > 1 && /opacity\s*:\s*\.14/.test(darkAf[1].slice(0, 400))))
    fail('v2.9.0 深色荧光笔没有收到 .14（浅字压亮条读不出来）');
  const darkFold = acss9.split('html[data-theme="dark"] .hwsec.fold,');
  if (!(darkFold.length > 1 && /color:var\(--ink2\)/.test(darkFold[1].slice(0, 200))))
    fail('v2.9.0 深色折叠行字色不是 --ink2');

  /* ⑤ 铭牌里的「数据来源」要走整行（真实读数是长句，两列格里会被裁成「内…」）。 */
  const aw9 = read('web/nova-organs.js');
  has(aw9, "row.className = 'nv-plate-row wide'",
      '  铭牌 srcTag 走整行（长读数不被裁）');
  has(read('web/nova-organs.css'), '.nv-plate-row.wide',
      '  铭牌 .wide 有对应样式');

  /* ⑥ 走查用的两把尺子要在，否则下一轮又只能靠眼睛。 */
  [['design/sketch/_shot_toolcards.js', '工具卡实拍夹具'],
   ['design/sketch/_shot_freetool.js', '空教室实拍夹具'],
   ['design/sketch/_audit_type.js', '对比度审计']].forEach(function (t) {
    if (!fs.existsSync(path.join(root, t[0])))
      fail('v2.9.0 缺少 ' + t[0] + '（' + t[1] + '）');
  });
}

/* ------------------------------------------------------------------------- *
 * v2.9.1：把「设置 / 教程 / 管理台 / 关于」四页也摆到窄屏上看之后改的两处
 *
 * 这两条都是截图里看出来的，不是想出来的：
 *  - 设置页「开学日」日期框被挤成「2026/08.」—— 卡片内容宽 336px，日期框
 *    116 + 周数 84 + 按钮 120 + 两个 8px 间距正好吃满，而原生 date 控件
 *    画「2026/08/31」加日历图标要约 136px。
 *  - 管理台三处空 .gate-err 在 NOVA 下画成粉色空盒子（有底有边有内边距）。
 * 断言写的是「别再退回去」，字面量取实际落盘的规则片段。
 * ------------------------------------------------------------------------- */
console.log('\nv2.9.1 checkpoints（其余四个页面摆到窄屏上看这一轮）:');
{
  const acss91 = read('web/app.css');
  const ahtm91 = read('web/index.html');
  const ncss91 = read('web/nova-skin.css');

  /* ① 学期设置那一行：日期框给 min-width，保存按钮整行换下去。
   * 只认 .fr-row-term —— 饮水机「验证码 + 发送」必须留在同一行。 */
  has(ahtm91, 'class="fr-row fr-row-term"',
      '  学期设置那一行有 fr-row-term 钩子');
  const term91 = acss91.split('.fr-row-term #setStart{');
  if (!(term91.length > 1 && /min-width:132px/.test(term91[1].slice(0, 120))))
    fail('v2.9.1 #setStart 没有 min-width:132px（日期会被截成 2026/08.）');
  const save91 = acss91.split('.fr-row-term #setSave{');
  if (!(save91.length > 1 && /flex:1 0 100%/.test(save91[1].slice(0, 120))))
    fail('v2.9.1 #setSave 没有换行通栏（保存按钮会和日期抢宽度）');
  /* 反过来：不许把 .fr-row 本身改成可换行，那会把验证码行拆两截。 */
  const frrow91 = acss91.split('.fr-row{');
  if (frrow91.length > 1 && /flex-wrap/.test(frrow91[1].slice(0, 120)))
    fail('v2.9.1 .fr-row 本体被加了 flex-wrap（饮水机验证码行会被拆开）');

  /* ② 空提示位在 NOVA 下不许占位画盒子。 */
  has(ncss91, 'html[data-skin="nova"] .gate-err:empty{display:none !important}',
      '  空 .gate-err 在 NOVA 下不占位');

  /* ③ 这两把尺子是这一轮的证据来源，要在。 */
  [['design/sketch/_check_overflow.js', '九页矮视口溢出体检'],
   ['design/sketch/_shot_tabs.js', '九页实拍夹具']].forEach(function (t) {
    if (!fs.existsSync(path.join(root, t[0])))
      fail('v2.9.1 缺少 ' + t[0] + '（' + t[1] + '）');
  });
}

/* ------------------------------------------------------------------------- *
 * v2.10.0：桌面小组件从「今天几节课」改成人话
 *
 * 这一版动的是 Java 侧（android/src/com/xxmu/helper/），不是 web/。但门禁
 * 在这里加，是因为这里是「一次跑完所有静态体检」的唯一入口，用户也只记
 * 一个命令。
 *
 * 三件事：
 *  - 新增 WidgetClock.java，把会算错的那段（钟点比较、四档文案）抽成纯函数，
 *    不 import android 也不 import org.json，所以能裸 javac + java 跑真单测。
 *  - ClassWidget.paint() 改成调它，老的私有 parseSeg/span/hm/minuteOf 全删；
 *    两套实现并存一定会各自漂移，所以这里反向断言「不许有第二份」。
 *  - 硬编码的 START_DEFAULT="2026-08-31" 删掉：读不到开学日就直说，不许拿
 *    一个过期日期顶着算出周次、再筛不出课、最后写「今天没课，去玩吧」。
 * ------------------------------------------------------------------------- */
console.log('\nv2.10.0 checkpoints（桌面小组件改成人话这一轮）:');
{
  const { readFileSync: rf10, existsSync: ex10 } = require('fs');
  const CLOCK10 = path.join(root, 'android/src/com/xxmu/helper/WidgetClock.java');
  const WIDGET10 = path.join(root, 'android/src/com/xxmu/helper/ClassWidget.java');
  if (!ex10(CLOCK10)) fail('v2.10.0 缺 android/src/com/xxmu/helper/WidgetClock.java');
  if (!ex10(WIDGET10)) fail('v2.10.0 缺 ClassWidget.java');
  const clock10 = ex10(CLOCK10) ? rf10(CLOCK10, 'utf8') : '';
  const widget10 = ex10(WIDGET10) ? rf10(WIDGET10, 'utf8') : '';
  /* 剥注释再判 —— WidgetClock 的文件头正解释「不需要 RemoteViews」，
   * 不剥就会被自己的说明文字判红（这个坑已经踩到第五次）。 */
  const strip10 = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const clockCode10 = strip10(clock10);
  const widgetCode10 = strip10(widget10);

  /* ① 纯函数类：不许碰 android / org.json / RemoteViews / Context。 */
  if (/^import\s+android\./m.test(clockCode10)) fail('v2.10.0 WidgetClock 不该 import android.*（裸 javac 跑不了）');
  if (/^import\s+org\.json\./m.test(clockCode10)) fail('v2.10.0 WidgetClock 不该 import org.json.*');
  if (/RemoteViews/.test(clockCode10)) fail('v2.10.0 WidgetClock 不该碰 RemoteViews');
  ['int stateOf(', 'String subText(', 'String markOf(', 'int colorOf(',
   'int[] parseSeg(', 'int[] build(', 'String span(', 'String hm('].forEach(function (sig) {
    if (clockCode10.indexOf(sig) < 0) fail('v2.10.0 WidgetClock 缺 ' + sig.trim());
  });

  /* ② ClassWidget 走 WidgetClock，且老的重复实现已经删干净。 */
  ['WidgetClock.build(', 'WidgetClock.subText(', 'WidgetClock.stateOf(',
   'WidgetClock.markOf(', 'WidgetClock.colorOf('].forEach(function (call) {
    if (widgetCode10.indexOf(call) < 0) fail('v2.10.0 ClassWidget 没走 ' + call);
  });
  if (widgetCode10.indexOf('START_DEFAULT') >= 0)
    fail('v2.10.0 ClassWidget 还留着硬编码的 START_DEFAULT');
  /* 「不许有第二份」：除了 import/调用，类里不该再出现这些名字的定义。 */
  ['private static int minuteOf', 'private static int[] parseSeg',
   'private static String hm', 'private static String span'].forEach(function (dup) {
    if (widgetCode10.indexOf(dup) >= 0) fail('v2.10.0 ClassWidget 里还有第二份 ' + dup.replace('private static ', ''));
  });

  /* ③ 两句「不再撒谎」的文案必须在。 */
  ['还没设开学日', '已经上完了'].forEach(function (word) {
    if (widget10.indexOf(word) < 0) fail('v2.10.0 缺「' + word + '」这句（读不到就说读不到）');
  });

  /* 可见读数：证明这一版真的长这样，不是断言全过就完事。 */
  console.log('    WidgetClock 纯函数类          =',
    CLOCK10 && ex10(CLOCK10) ? (clock10.split('\n').length + ' 行 / ' +
      ['int stateOf(', 'String subText(', 'String markOf(', 'int colorOf(']
        .filter(s => clockCode10.indexOf(s) >= 0).length + '/4 个核心函数') : '缺');
  console.log('    ClassWidget 行数              =', widget10.split('\n').length,
    '（走 WidgetClock ' +
    ['build', 'subText', 'stateOf', 'markOf', 'colorOf']
      .filter(n => widgetCode10.indexOf('WidgetClock.' + n + '(') >= 0).length + '/5 处）');
  console.log('    硬编码开学日已删              =',
    widgetCode10.indexOf('START_DEFAULT') < 0);

  /* ④ 布局不许被顺手改坏：四行还在、行样式还在、provider 元数据还在。 */
  const lay10 = read('android/res/layout/widget_today.xml');
  ['wtitle', 'wsub', 'wrow1', 'wrow2', 'wrow3', 'wrow4', '@drawable/widget_bg'].forEach(function (id) {
    if (lay10.indexOf(id) < 0) fail('v2.10.0 widget_today.xml 缺 ' + id);
  });
  const info10 = read('android/res/xml/widget_today_info.xml');
  if (info10.indexOf('@layout/widget_today') < 0) fail('v2.10.0 widget_today_info.xml 没指向 widget_today');
  const man10 = read('android/AndroidManifest.xml');
  if (man10.indexOf('.ClassWidget') < 0) fail('v2.10.0 Manifest 里 ClassWidget 不见了');
}

{
  /* ⑤ 真跑一遍 WidgetClock（javac + java），不是靠读源码猜。 */
  const r = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_widget.js')], { encoding: 'utf8' });
  console.log('  桌面小组件离线测试            =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('桌面小组件离线测试未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-8).join(' | '));
}

/* -------------------------------------------------------------------------
 * v2.11.0：桌面小组件与 App 的「改课表指令」对齐
 *
 * v2.10.0 时组件里只认「加课」一条指令，注释写的是「宁可少显示，也不显示错的」。
 * 但用户在 App 里停了课 / 调了课 / 放了假之后，组件照旧显示原课表 ——
 * 那不是「少显示」，那是显示一份已经不存在的课表。
 *
 * 这一版新增 WidgetOps.java，把 web/lesson-cmd.js 的 apply() 四种变换
 * （add / stop / move / holiday）逐条搬到 Java 侧，ClassWidget 改走它。
 * 断言分三层：
 *  - 纯函数类不许碰 android / org.json（否则裸 javac 跑不了，也就没法写单测）
 *  - 四种 type 一个都不能少，名字必须与 web 端一字不差（两边对齐靠的就是这个）
 *  - ClassWidget 里「只认加课」的老分支必须已经删掉（留着就是两套口径）
 * ------------------------------------------------------------------------- */
console.log('\nv2.11.0 checkpoints（桌面小组件与改课表指令对齐这一轮）:');
{
  const { readFileSync: rf11, existsSync: ex11 } = require('fs');
  const OPS11 = path.join(root, 'android/src/com/xxmu/helper/WidgetOps.java');
  const WIDGET11 = path.join(root, 'android/src/com/xxmu/helper/ClassWidget.java');
  if (!ex11(OPS11)) fail('v2.11.0 缺 android/src/com/xxmu/helper/WidgetOps.java');
  const ops11 = ex11(OPS11) ? rf11(OPS11, 'utf8') : '';
  const widget11 = ex11(WIDGET11) ? rf11(WIDGET11, 'utf8') : '';
  const strip11 = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const opsCode11 = strip11(ops11);
  const widgetCode11 = strip11(widget11);

  /* ① 纯函数类：不碰 android / org.json，才能被 tools/test_widgetops.js 真跑。 */
  if (/^import\s+android\./m.test(opsCode11)) fail('v2.11.0 WidgetOps 不该 import android.*（裸 javac 跑不了）');
  if (/^import\s+org\.json\./m.test(opsCode11)) fail('v2.11.0 WidgetOps 不该 import org.json.*');
  if (/\bRemoteViews\b/.test(opsCode11)) fail('v2.11.0 WidgetOps 不该碰 RemoteViews');
  if (/\bContext\b/.test(opsCode11)) fail('v2.11.0 WidgetOps 不该碰 Context');

  /* ② 四种 type 与 web/lesson-cmd.js 一字不差。 */
  ['"add"', '"stop"', '"move"', '"holiday"'].forEach(function (t) {
    if (opsCode11.indexOf(t) < 0) fail('v2.11.0 WidgetOps 不认识 ' + t + '（与 web 端对不上）');
  });
  ['List<Course> apply(', 'boolean match(', 'boolean intersect(', 'int[] ints('].forEach(function (sig) {
    if (opsCode11.indexOf(sig) < 0) fail('v2.11.0 WidgetOps 缺 ' + sig);
  });

  /* ③ ClassWidget 走 WidgetOps，老分支删净。 */
  if (widget11.indexOf('WidgetOps.apply(') < 0) fail('v2.11.0 ClassWidget 没走 WidgetOps.apply');
  if (widget11.indexOf('WidgetOps.has(') < 0) fail('v2.11.0 ClassWidget 筛周次没走 WidgetOps.has');
  if (widgetCode11.indexOf('"add".equals(op.optString("type"))') >= 0) {
    fail('v2.11.0 ClassWidget 还留着「只认加课」的老分支（两套口径会各自漂移）');
  }

  /* ④ 改完指令要立刻重画组件，不许等下一次 30 分钟轮询。
   *    判据：MainActivity 的 setPref 里对 xxmu_kb_ops 有 refresh。 */
  const MAIN11 = path.join(root, 'android/src/com/xxmu/helper/MainActivity.java');
  const main11 = ex11(MAIN11) ? rf11(MAIN11, 'utf8') : '';
  if (main11.indexOf('"xxmu_kb_ops".equals(key)') < 0) {
    fail('v2.11.0 MainActivity.setPref 没在 xxmu_kb_ops 变化时刷新组件');
  }
  if (main11.indexOf('ClassWidget.refresh(MainActivity.this)') < 0) {
    fail('v2.11.0 MainActivity 里找不到 ClassWidget.refresh');
  }

  console.log('    写指令后立刻重画组件          =',
    main11.indexOf('"xxmu_kb_ops".equals(key)') > 0);
  console.log('    WidgetOps 四类指令            =',
    ['"add"', '"stop"', '"move"', '"holiday"'].filter(t => opsCode11.indexOf(t) >= 0).length + '/4');
  console.log('    ClassWidget 走 WidgetOps      =', widget11.indexOf('WidgetOps.apply(') > 0);
  console.log('    老「只认加课」分支已删        =',
    widgetCode11.indexOf('"add".equals(op.optString("type"))') < 0);
}

{
  /* ④ 真跑一遍 WidgetOps（javac + java）。 */
  const r = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_widgetops.js')], { encoding: 'utf8' });
  console.log('  改课表指令离线测试            =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('改课表指令离线测试未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-8).join(' | '));
}

{ /* ── v2.12.0：桌面小组件「最近要交」（作业/考试截止） ───────────────
   * v2.10/v2.11 的组件注释里一直写着「作业考试不上组件，那是学习页的事」，
   * v2.12.0 把这个承诺改掉了：组件本来就有 4 行，两节课的日子空 2 行、
   * 没课的日子整片空 —— 空着不是克制，是浪费。
   *
   * 这里查的不是「有没有写这个功能」，而是几条会当众说假话的地方：
   *   ①计算层必须是纯 Java（不碰 android/org.json/RemoteViews/Context）——
   *     只有这样 tools/test_widgetdue.js 才能真编真跑它；
   *   ②状态词表必须与 web/chaoxing.js 的 CX.classify() 一致，且顺序不能反；
   *   ③读不到截止时间的一条都不许上桌（dueTs <= 0 直接丢）；
   *   ④组件必须走 WidgetDue，不许自己再写一套挑拣/配色；
   *   ⑤xxmu_cx_homework 一变要主动重画，不能等 30 分钟轮询。
   */
  console.log('\nv2.12.0 checkpoints（桌面小组件「最近要交」这一轮）:');

  const DUE12 = path.join(root, 'android/src/com/xxmu/helper/WidgetDue.java');
  const ex12 = p => { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return ''; } };
  /* 纪律断言一律对剥过注释的代码判 —— 这个坑前后踩过五次
   * （RemoteViews / #d93025 / nv-clip-tag 8px / toISOString / START_DEFAULT），
   * 每次都是因为注释里正在解释这个坑、字面出现了那个词。 */
  const strip12 = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const dueSrc12 = ex12(DUE12);
  if (!dueSrc12) fail('v2.12.0 缺 android/src/com/xxmu/helper/WidgetDue.java');
  const dueCode12 = strip12(dueSrc12);
  const widget12 = ex12(path.join(root, 'android/src/com/xxmu/helper/ClassWidget.java'));
  const main12 = ex12(path.join(root, 'android/src/com/xxmu/helper/MainActivity.java'));

  /* ① 纯函数类 */
  if (/^import\s+android\./m.test(dueCode12)) fail('v2.12.0 WidgetDue 不该 import android.*（裸 javac 跑不了）');
  if (/^import\s+org\.json\./m.test(dueCode12)) fail('v2.12.0 WidgetDue 不该 import org.json.*');
  if (/\bRemoteViews\b/.test(dueCode12)) fail('v2.12.0 WidgetDue 不该碰 RemoteViews');
  if (/\bContext\b/.test(dueCode12)) fail('v2.12.0 WidgetDue 不该碰 Context');

  /* ② 词表：三组都必须有，且 DONE 组要先于 OPEN 组判（顺序体现在 stateOf 的三段循环） */
  ['DONE_WORDS', 'NOTSTART_WORDS', 'OPEN_WORDS'].forEach(n => {
    if (dueCode12.indexOf(n) < 0) fail('v2.12.0 WidgetDue 缺词表 ' + n);
  });
  const iDone12 = dueCode12.indexOf('DONE_WORDS[i]');
  const iOpen12 = dueCode12.indexOf('OPEN_WORDS[i]');
  if (iDone12 < 0 || iOpen12 < 0 || iDone12 > iOpen12) {
    fail('v2.12.0 stateOf 的判定顺序不对（必须先 done，再 notstart，最后 open）');
  }
  /* 「待批阅」必须归完成、「待互评」必须归未完成 —— 这两个词是最容易搞反的一对 */
  const doneBlock12 = dueCode12.slice(dueCode12.indexOf('DONE_WORDS ='), dueCode12.indexOf('NOTSTART_WORDS ='));
  const openBlock12 = dueCode12.slice(dueCode12.indexOf('OPEN_WORDS ='), dueCode12.indexOf('private WidgetDue()'));
  if (!/\u5f85\u6279\u9605/.test(doneBlock12)) fail('v2.12.0「待批阅」应在 DONE_WORDS（我的活干完了）');
  if (/\u5f85\u4e92\u8bc4/.test(doneBlock12)) fail('v2.12.0「待互评」不该在 DONE_WORDS（那是我的活）');
  if (!/\u5f85\u4e92\u8bc4/.test(openBlock12)) fail('v2.12.0「待互评」应在 OPEN_WORDS');

  /* ③ 读不到时间的一条都不上桌 */
  if (dueCode12.indexOf('it.dueTs <= 0') < 0) fail('v2.12.0 pick/count 没有 dueTs <= 0 的过滤（会挂一条永远不动的 -- ）');
  if (dueCode12.indexOf('it.dueTs <= nowSec') < 0) fail('v2.12.0 pick/count 没有已过截止的过滤');

  /* ④ 组件必须走 WidgetDue，不许自己写第二套 */
  ['WidgetDue.pick(', 'WidgetDue.count(', 'WidgetDue.line(', 'WidgetDue.colorOf('].forEach(s => {
    if (widget12.indexOf(s) < 0) fail('v2.12.0 ClassWidget 缺少调用 ' + s);
  });
  if (widget12.indexOf('xxmu_cx_homework') < 0) fail('v2.12.0 ClassWidget 没从 xxmu_cx_homework 读作业');
  /* 「今天没课，去玩吧」在有作业时是假话 —— 组件里必须先数件数再决定说不说 */
  if (widget12.indexOf('今天没课，去玩吧') >= 0 && widget12.indexOf('今天没课 · ') < 0) {
    fail('v2.12.0 组件仍无条件说「今天没课，去玩吧」（有作业时这是假话）');
  }

  /* ⑤ pref 变化要主动重画 */
  if (main12.indexOf('"xxmu_cx_homework".equals(key)') < 0) {
    fail('v2.12.0 MainActivity.setPref 没在 xxmu_cx_homework 变化时刷新组件');
  }

  console.log('    WidgetDue 纯函数类            =', dueCode12.split('\n').length + ' 行');
  console.log('    三组状态词表                  =',
    ['DONE_WORDS', 'NOTSTART_WORDS', 'OPEN_WORDS'].filter(n => dueCode12.indexOf(n) >= 0).length + '/3');
  console.log('    读不到时间不上桌              =', dueCode12.indexOf('it.dueTs <= 0') >= 0);
  console.log('    ClassWidget 走 WidgetDue      =',
    ['WidgetDue.pick(', 'WidgetDue.count(', 'WidgetDue.line(', 'WidgetDue.colorOf(']
      .filter(s => widget12.indexOf(s) >= 0).length + '/4');
  console.log('    作业同步后立刻重画组件        =', main12.indexOf('"xxmu_cx_homework".equals(key)') > 0);
}

{
  /* 真跑一遍 WidgetDue（javac + java）。 */
  const r = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_widgetdue.js')], { encoding: 'utf8' });
  console.log('  桌面最近要交离线测试          =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('桌面最近要交离线测试未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-8).join(' | '));
}

/* ── v2.13.0：课表导出成日历文件（.ics） ─────────────────────────────
 * 「数据能带走」这一档 v2.5.0 只做到了 JSON 备份 —— 那是给自己 App 用的。
 * 学生真正会想要的是：把课表塞进手机自带日历，上课前手机会震一下。
 *
 * 这里查的不是「有没有写这个功能」，而是几条会让导出的日历变垃圾的地方：
 *   ①时间必须是浮动时间：不许 TZID（导入端不认识 Asia/Shanghai 会整份拒收），
 *     不许 toISOString（那是 UTC，整体挪 8 小时）；
 *   ②读不出时间的课不许上日历，更不许拿 00:00 顶上；
 *   ③多周必须合并成 RRULE，否则 75 门课 × 10 周 = 上千条日程；
 *   ④mimeOf 必须认 .ics，否则点了会问「用什么打开」。
 */
{
  console.log('\nv2.13.0 checkpoints（课表导出成日历这一轮）:');

  const ICS13 = path.join(root, 'web', 'ics.js');
  const ex13 = p => { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return ''; } };
  /* 纪律断言一律对剥过注释的代码判 —— 这个坑前后踩过五次
   * （RemoteViews / #d93025 / nv-clip-tag 8px / toISOString / START_DEFAULT），
   * 每次都是因为注释里正在解释这个坑、字面出现了那个词。 */
  const strip13 = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const icsSrc = ex13(ICS13);
  if (!icsSrc) fail('v2.13.0 缺 web/ics.js');
  const icsCode = strip13(icsSrc);
  const idxHtml13 = ex13(path.join(root, 'web', 'index.html'));
  const main13 = ex13(path.join(root, 'android/src/com/xxmu/helper/MainActivity.java'));

  /* ① 时间必须是浮动时间 */
  if (icsCode.indexOf('TZID') >= 0) {
    fail('v2.13.0 ics.js 里出现 TZID —— 导入端不认识时整份日历会被拒收，必须用浮动时间');
  }
  if (/toISOString/.test(icsCode)) {
    fail('v2.13.0 ics.js 用了 toISOString（UTC），导出的课会整体挪 8 小时');
  }
  if (icsCode.indexOf("'DTSTART:'") < 0 && icsCode.indexOf('DTSTART:') < 0) {
    fail('v2.13.0 ics.js 没写 DTSTART');
  }
  if (icsCode.indexOf("'DTEND:'") < 0 && icsCode.indexOf('DTEND:') < 0) {
    fail('v2.13.0 ics.js 没写 DTEND（没有结束时间的日程会被当成全天）');
  }

  /* ② 读不出就不生成 */
  if (!/return\s+null/.test(icsCode)) {
    fail('v2.13.0 ics.js 的解析函数没有 null 出口（读不出时会拿假值顶上）');
  }
  if (icsCode.indexOf('skipped') < 0) fail('v2.13.0 ics.js 没统计「有多少条没导」');
  if (icsCode.indexOf('"00:00"') >= 0) fail('v2.13.0 ics.js 里出现字面 00:00 兜底');

  /* ③ 多周合并成 RRULE */
  if (icsCode.indexOf('RRULE:FREQ=WEEKLY') < 0) {
    fail('v2.13.0 ics.js 没用 RRULE:FREQ=WEEKLY（多周会生成上千条日程）');
  }
  if (icsCode.indexOf('COUNT=') < 0) fail('v2.13.0 ics.js 的 RRULE 没有 COUNT');
  if (icsCode.indexOf('BYDAY=') < 0) fail('v2.13.0 ics.js 的 RRULE 没有 BYDAY');
  if (icsCode.indexOf('runsOf') < 0) fail('v2.13.0 ics.js 没有把周次压成连续周段');

  /* ④ 折行必须按字节不是按字符 */
  if (icsCode.indexOf('Buffer') >= 0) {
    fail('v2.13.0 ics.js 在浏览器里用了 Buffer（WebView 没有）');
  }
  /* 续行开头那个空格也算 1 字节，所以代码里切的是 74 —— 查「有个 74 的字节上限」而不是查字面 75。 */
  if (!/bytes\s*\+\s*w\s*>\s*74/.test(icsCode)) {
    fail('v2.13.0 ics.js 没按 75 字节折行（RFC 5545 上限，续行前导空格占 1 字节所以切 74）');
  }

  /* ⑤ 面板与接线 */
  ['rowCalendar', 'openPanel', 'fileName', 'saveFile'].forEach(s => {
    if (icsCode.indexOf(s) < 0) fail('v2.13.0 ics.js 缺 ' + s);
  });
  if (idxHtml13.indexOf('id="rowCalendar"') < 0) fail('v2.13.0 web/index.html 没有 #rowCalendar 这一行');
  if (idxHtml13.indexOf('src="ics.js"') < 0) fail('v2.13.0 web/index.html 没有引入 ics.js');
  if (idxHtml13.indexOf('src="ics.js"') < idxHtml13.indexOf('src="app.js"')) {
    fail('v2.13.0 ics.js 必须排在 app.js 之后（openPanel 要调 parkTools）');
  }

  /* ⑥ mimeOf 必须认 .ics */
  if (main13.indexOf('text/calendar') < 0) {
    fail('v2.13.0 MainActivity.mimeOf 没认 .ics（点了会问「用什么打开」而不是直接进日历）');
  }
  if (main13.indexOf('"text/calendar"') < 0) fail('v2.13.0 mimeOf 的 .ics 分支没写死 MIME 串');

  console.log('    ics.js 行数                    =', icsCode.split('\n').length + ' 行');
  console.log('    浮动时间（无 TZID 无 UTC）      =',
    icsCode.indexOf('TZID') < 0 && !/toISOString/.test(icsCode));
  console.log('    多周合并 RRULE                 =', icsCode.indexOf('RRULE:FREQ=WEEKLY') >= 0);
  console.log('    读不出就不生成                 =', /return\s+null/.test(icsCode));
  console.log('    index.html 有 #rowCalendar     =', idxHtml13.indexOf('id="rowCalendar"') >= 0);
  console.log('    mimeOf 认 .ics                 =', main13.indexOf('text/calendar') >= 0);
}

{
  /* 真跑一遍 ics.js（node 直接 require，不切字符串）。 */
  const r = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_ics.js')], { encoding: 'utf8' });
  console.log('  日历导出离线测试              =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('日历导出离线测试未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-8).join(' | '));
}

{
  /* ── v2.14.0：我的待办接进提醒系统 ──────────────────────────────
   *
   * 这一轮补的不是新数据，是一条断了很久的线：我的待办从 v1.1.60 就有
   * due 字段，但 reminder.js 的 buildAll() 只合「课程」和「学习通作业」，
   * 从来没读过 MYTODO —— 记了「周三前交实验报告」，到那天手机一声不吭。
   *
   * 查这些不是查「有没有写功能」，是查四处会当众说假话的地方：
   *   ① 待办只写日子没有钟点，说「还有 11 小时 32 分」是假精度 → 文案必须是
   *      「今天到期 / 明天到期 / N 天后到期」，按日历天归零再比（不是除以 24 小时）。
   *   ② 提醒时刻定在早上 8 点（还来得及改计划的时段），不是 00:00。
   *   ③ due 取当天 23:59 而不是 00:00，否则「今天之内做完」凌晨就过期。
   *   ④ normKind 不认 todo 的话，新提醒会被当成「上课」显示「15 分钟后上课」。
   */
  console.log('\nv2.14.0 checkpoints（我的待办接进提醒）：');
  const rem14 = fs.readFileSync(path.join(root, 'web', 'reminder.js'), 'utf8');
  const idx14 = fs.readFileSync(path.join(root, 'web', 'index.html'), 'utf8');
  const rc14 = fs.readFileSync(path.join(root, 'android', 'src', 'com', 'xxmu', 'helper', 'ReminderReceiver.java'), 'utf8');
  const ma14 = fs.readFileSync(path.join(root, 'android', 'src', 'com', 'xxmu', 'helper', 'MainActivity.java'), 'utf8');
  const strip14 = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const rem14c = strip14(rem14);
  const rc14c = strip14(rc14);
  const ma14c = strip14(ma14);

  function need14(cond, label) { if (!cond) fail(label); }
  need14(rem14c.indexOf("const KEY_TODO = 'xxmu_remind_todo'") >= 0, 'v2.14.0 reminder.js 有 KEY_TODO');
  need14(rem14c.indexOf("const KEY_TODO_LEAD = 'xxmu_remind_todo_lead'") >= 0, 'v2.14.0 reminder.js 有 KEY_TODO_LEAD');
  need14(/const TODO_LEADS = \[0, 1, 2\]/.test(rem14c), 'v2.14.0 提前量三档 = [0,1,2] 天（不是小时）');
  need14(rem14c.indexOf('function buildTodo(') >= 0, 'v2.14.0 reminder.js 有 buildTodo()');
  need14(/todoOn\(\) \? buildTodo\(\)/.test(rem14c), 'v2.14.0 buildAll 合了第三路');
  need14(/day0 \+ 8 \* 3600000/.test(rem14c), 'v2.14.0 提醒时刻写死早上 8 点');
  need14(/day0 \+ 24 \* 3600000 - 60000/.test(rem14c), 'v2.14.0 due 取当天 23:59 不是 00:00');
  need14(/typeof MYTODO === 'undefined'/.test(rem14c), 'v2.14.0 buildTodo 对 MYTODO 缺失安全返回');
  need14(idx14.indexOf('id="remindTodoRow"') >= 0, 'v2.14.0 index.html 有 #remindTodoRow');
  need14(idx14.indexOf('id="remindTodoStat"') >= 0, 'v2.14.0 index.html 有 #remindTodoStat');
  need14(rc14c.indexOf('KIND_TODO = "todo"') >= 0, 'v2.14.0 ReminderReceiver 有 KIND_TODO = "todo"');
  need14(/if \(KIND_TODO\.equals\(k\)\) return KIND_TODO;/.test(rc14c),
    'v2.14.0 normKind 认 todo（不认会被当成「上课」说「15 分钟后上课」）');
  need14(rc14c.indexOf('static String todoLeftText(') >= 0, 'v2.14.0 有 todoLeftText()');
  need14(rc14.indexOf('今天到期') >= 0 && rc14.indexOf('明天到期') >= 0 && rc14.indexOf('天后到期') >= 0,
    'v2.14.0 待办文案三档：今天到期 / 明天到期 / N 天后到期');
  need14(/HOUR_OF_DAY, 0/.test(rc14c),
    'v2.14.0 按日历天归零再比（除以 24 小时会把晚上 23:00 的明天说成今天）');
  need14(ma14c.indexOf('ReminderReceiver.KIND_TODO.equals(k)') >= 0,
    'v2.14.0 previewTaskReminder 里待办走单独分支（预览才真的说「明天到期」）');

  console.log('    buildTodo 存在                 =', rem14c.indexOf('function buildTodo(') >= 0);
  console.log('    提醒时刻写死 8 点              =', /day0 \+ 8 \* 3600000/.test(rem14c));
  console.log('    due 取当天 23:59               =', /day0 \+ 24 \* 3600000 - 60000/.test(rem14c));
  console.log('    Java 认 todo                   =', /if \(KIND_TODO\.equals\(k\)\) return KIND_TODO;/.test(rc14c));
  console.log('    待办文案三档                   =', rc14.indexOf('今天到期') >= 0 && rc14.indexOf('明天到期') >= 0);
}

{
  /* 真跑一遍 test_todoremind.js：它切真 buildTodo() 进 vm 跑，
   * 覆盖「提前 1 天是 11-24 早上 8 点」「今天就是那天要立刻补」
   * 「过 23:59 就丢掉」「混着坏数据不许拖垮整批」这些只有算过才知道的事。 */
  const r = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_todoremind.js')], { encoding: 'utf8' });
  console.log('  待办到期提醒离线测试          =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('待办到期提醒离线测试未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-8).join(' | '));
}

{
  /* ── v2.15.0：补齐四处「写了没人读」+ 一个真 BUG ──────────────────
   * 来源：用户让组建 AI team 做只读调研，两个 teammate 各交回铁证，我逐条
   * 验证后砍掉两个假缺口（bad_weeks 已有等价实现、exam_upcoming 无人消费），
   * 留下四处。纪律断言一律对剥过注释的源码判 —— 注释里正解释这些坑。 */
  const need15 = (cond, label) => { if (!cond) fail(label); };
  const strip15 = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const f15 = strip15(fs.readFileSync(path.join(root, 'web', 'focus.js'), 'utf8'));
  const a15 = strip15(fs.readFileSync(path.join(root, 'web', 'about.js'), 'utf8'));
  const idx15 = fs.readFileSync(path.join(root, 'web', 'index.html'), 'utf8');
  const css15 = fs.readFileSync(path.join(root, 'web', 'app.css'), 'utf8');
  const og15 = fs.readFileSync(path.join(root, 'web', 'nova-organs.css'), 'utf8');
  console.log('\nv2.15.0 checkpoints（补齐没人读的缺口）：');

  /* 1. 重置按钮遮蔽 bug。 */
  need15(!/const\s+reset\s*=\s*\$\('focusReset'\)/.test(f15), 'v2.15.0 重置按钮不再用遮蔽名 reset');
  need15(/resetBtn\.onclick\s*=\s*\(\)\s*=>\s*reset\(\)/.test(f15), 'v2.15.0 回调显式调用模块级 reset()');
  /* 2. LAST_ERR 显示。 */
  need15(/const\s+stateErr\s*=\s*LAST_ERR/.test(f15), 'v2.15.0 paint 立刻取 LAST_ERR');
  need15(/statEl\.classList\.toggle\('warn',\s*!!stateErr\)/.test(f15), 'v2.15.0 统计行按错误上 warn 色');
  need15(/errEl\.textContent\s*=\s*stateErr\s*\|\|\s*''/.test(f15), 'v2.15.0 错误文字写进独立行');
  need15(/readErr:\s*\(\)\s*=>\s*LAST_ERR/.test(f15), 'v2.15.0 导出 readErr');
  need15(idx15.indexOf('id="focusErr"') >= 0, 'v2.15.0 index.html 有 #focusErr');
  need15(/\.focus-err\s*\{/.test(css15) && /html\[data-skin="nova"\]\s*\.focus-err\s*\{/.test(og15), 'v2.15.0 双皮肤都有 .focus-err 样式');
  /* 3. peakOf 接线。 */
  need15(/peakOf\(state\.log,\s*HIST_DAYS\)/.test(f15), 'v2.15.0 paintHisto 真调用 peakOf');
  need15(/shortDate\(pk\.key\)/.test(f15), 'v2.15.0 高光日显示 M月D日');
  /* 4. autoDiag 进复制诊断。 */
  need15(/SOURCES\.autoDiag\(\)/.test(a15), 'v2.15.0 diagText 调 SOURCES.autoDiag()');
  need15(/autoLine/.test(a15), 'v2.15.0 诊断返回数组有 autoLine');
  need15(a15.indexOf('自动刷新：还没有记录') >= 0, 'v2.15.0 无日志时明说还没有记录');

  console.log('    重置按钮遮蔽 bug 已修         =', !/const\s+reset\s*=\s*\$\('focusReset'\)/.test(f15));
  console.log('    peakOf 真接线                  =', /peakOf\(state\.log,\s*HIST_DAYS\)/.test(f15));
  console.log('    autoDiag 进复制诊断            =', /SOURCES\.autoDiag\(\)/.test(a15));
}

{
  /* 真跑 test_gaps.js：shortDate 纯函数 + diagText 的 autoLine 段都是切真源码进 vm。 */
  const r = require('child_process').spawnSync(process.execPath,
    [path.join(root, 'tools', 'test_gaps.js')], { encoding: 'utf8' });
  console.log('  补齐没人读的缺口离线测试      =', r.status === 0 ? 'PASS' : 'FAIL');
  if (r.status !== 0) fail('补齐没人读的缺口离线测试未过：' +
    ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-8).join(' | '));
}

console.log('\n' + (bad === 0 ? '[PASS] 静态体检全部通过' : '[FAIL] ' + bad + ' 项未过'));
process.exit(bad === 0 ? 0 : 1);