package com.xxmu.helper;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewGroup.LayoutParams;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

/**
 * 全屏 WebView 页面（登录教务 / 学习通作业考试 / 胖乖生活登录都在这里打开）。
 *
 * 为什么用 Activity 而不是 AlertDialog：
 *   早期版本把 WebView 塞进 AlertDialog.setView()，遇到两个死结——
 *   ① AlertDialog 的内容容器是 WRAP_CONTENT，LinearLayout 的 weight 不生效，
 *      WebView 高度算成 0，用户只看到标题栏和按钮；
 *   ② AlertDialog 的 Window 默认带 FLAG_ALT_FOCUSABLE_IM（"本窗口不需要软键盘"），
 *      点输入框软键盘弹不出来。
 *   Activity 的 Window 两个问题都没有：布局按屏幕算，输入法由系统正常接管。
 *
 * 三种用法：
 *   1) 普通打开网页          EXTRA_URL + EXTRA_TITLE
 *   2) 登录教务（自动判定）  EXTRA_DETECT_LOGIN = true
 *   3) 抓取态（胖乖生活）    EXTRA_CAPTURE = true
 *      打开 h5 后持续读取页面 location.href 与 localStorage.token，
 *      用户点「完成」或跳进带 machineId 的页面时回传 JSON 字符串给调用方。
 */
public class WebActivity extends Activity {

    public static final String EXTRA_URL = "url";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_DETECT_LOGIN = "detect_login";
    public static final String EXTRA_CAPTURE = "capture";
    public static final String EXTRA_RESULT = "capture_result";
    /** v1.1.68：带着活登录态打开教务页，让用户自己点进「考试安排」，
     *  按「完成」把整页文字/表格回传给前端解析（见 FIND_JS）。 */
    public static final String EXTRA_FIND = "find";
    /** v1.1.71：双探模式——拦「检索」发出的请求 URL + 钩「导出/打印」下载 URL，
     *  按「完成」把候选地址连同整页一起回传，之后照课表用带 Cookie 的桥全自动重放。 */
    public static final String EXTRA_PROBE = "probe";
    /** 登录成功的判据（URL 里出现任一子串即算），用 "||" 分隔；不传则用教务的默认规则 */
    public static final String EXTRA_OK_HINTS = "ok_hints";
    /** 登录页的判据（出现任一即算没登录），用 "||" 分隔 */
    public static final String EXTRA_BAD_HINTS = "bad_hints";
    /** v1.1.90：真校验用的探测地址（必须登录才看得到的页面）。
     *  不传 = 按域名自动推导（青果走 /frame/homes.action）；传空串 = 不做真校验。 */
    public static final String EXTRA_VERIFY_URL = "verify_url";
    /** 从登录页里读出来的账号（学号）回传给调用方的 key，字符串 */
    public static final String EXTRA_ACCOUNT = "account";
    /**
     * 要读值的输入框选择器，逗号分隔，按顺序取第一个非空值。
     *
     * 用来回答「用户到底拿哪个学号登录的」这个问题。青果登录页的学号框是
     * input#username（旁边还有个同值的镜像框 #username1），学习通是 input#phone。
     * 一旦设置了这个参数，Activity 会启动轮询并把读到的值随结果一起交回，
     * 由上层判断「他登录的账号」与「软件里填的学号」是否一致。
     */
    public static final String EXTRA_GRAB = "grab";
    /**
     * v2.19.0：快递身份码模式。取值 cainiao / pdd / jd，空表示不是快递模式。
     * 在官方域内注入自包含采集脚本（见 buildKdCollectJs），把真实的身份码条码/
     * 手机号/待取包裹读成 JSON 放进 window.__KD_RESULT，按「完成」回传前端。
     * App 只读官方页面已经显示的数据，不自己造码、不伪造登录态。
     */
    public static final String EXTRA_KD_MODE = "kd_mode";

    /* ===== v2.18.0：教务域名迁移（新乡医学院 → 河南医药大学） =====
     *
     * 学校 2025 年 6 月经教育部批复更名为河南医药大学，2026-05-01 起启用
     * hamu.edu.cn，原 xxmu.edu.cn 过渡到 2026-12-31 后停止解析
     * （官方通知 www.hamu.edu.cn/info/1697/27127.htm）。
     *
     * 2026-12-07 实测两端都不通，但原因不同：
     *   旧域 qgjw.xxmu.edu.cn  —— vhost 已被学校摘掉，80/443 都是 TCP 直接断；
     *   新域 qgjw.hamu.edu.cn  —— vhost 与 *.hamu.edu.cn 证书都在，但背后
     *                             Tomcat 9.0.117 的 webapps 是空的，任何路径
     *                             都回 404 + 545B 的「HTTP状态 404 - 未找到」。
     * 所以地址写新域，判定同时认新旧两个域；再补一层错误提示，
     * 让「学校没部署」和「网没通」显示成人话，而不是一片白。
     */
    public static final String KB_HOST = "https://qgjw.hamu.edu.cn";
    public static final String KB_HOST_LEGACY = "https://qgjw.xxmu.edu.cn";
    /** 真校验的探测地址：必须登录才看得到的页面 */
    public static final String VERIFY_HOME = KB_HOST + "/frame/homes.action";

    /**
     * 青果登录页的手机适配（v1.1.38 起，v1.1.85 改为纯 CSS 重排）。
     *
     * 现象：青果 cas/login.action 的 .login-info-div 固定 760px 宽（380 内容 + 380 padding-left），
     * 整页 scrollWidth 约 1280px；手机 WebView 布局视口只有 360~412px，
     * 于是账号/密码/验证码三行输入框被推到屏幕右外侧，用户只看到校徽与背景插画，
     * 无论怎么上下左右滑都够不到（body 还带 scroll=no，.main-div 是绝对定位）。
     *
     * 为什么不再用 zoom：v1.1.38~v1.1.84 走的是给 html/body 设 zoom 缩放整页，
     * 760px 缩到 412px 只有 0.54 倍，16px 的字变成 8.6px，输入框实际只剩 200px 宽，
     * 学生根本没法看清和输入；而且只给 html 设 zoom 会被 body 的 width 二次覆盖，
     * 实测仍向右溢出 210px。
     *
     * 现在的做法：把 .mainbanner/.main-div/.logo-div 的绝对高度全部压平，
     * 去掉 .login-info-div 的 padding-left:380px，三行 tab 改成 100% 宽 + table-layout:fixed，
     * 输入框保持 16px，登录按钮 48px 满宽；412/360/492 三种视口实测横向溢出元素 = 0。
     *
     * 只在青果登录页注入：靠 #login-info-div / .login-div-float / form#dosub 三个特征判断，
     * 因为 WebActivity 还要开学习通登录、课表、考试安排这些页面，它们不能被套用。
     * 幂等：注入前查 style#xxmu-fit，重复调用直接返回。
     */
    private static final String FIT_CSS =
            "html,body{margin:0!important;padding:0!important;width:auto!important;"
            + "min-width:0!important;overflow-x:hidden!important}"
            + ".mainbanner,.mainbanner1{display:none!important}"
            + ".top_bg{display:none!important}"
            + ".main-div{position:static!important;height:auto!important;width:auto!important;"
            + "margin:0!important;padding:8px 14px 22px!important;box-sizing:border-box!important}"
            + ".logo-div{position:static!important;width:auto!important;margin:0!important;"
            + "padding:0!important;text-align:center!important;box-sizing:border-box!important}"
            + ".logo-div table,.logo-div tbody,.logo-div tr,.logo-div td{display:block!important;"
            + "width:auto!important;height:auto!important;margin:0!important;padding:0!important;"
            + "text-align:center!important}"
            + ".logo-div img{float:none!important;"
            + "vertical-align:middle!important;max-width:44%!important;height:auto!important;"
            + "margin:2px 4px!important}"
            + ".login-div-float{display:none!important}"
            + ".login-div{width:auto!important;margin:0!important;padding:0!important;text-align:left!important}"
            + ".login-div-title{position:static!important;width:auto!important;height:auto!important;"
            + "padding:0!important;margin:2px 0 8px!important;text-align:center!important}"
            + ".login-div-title img{width:auto!important;max-width:128px!important;height:30px!important;"
            + "object-fit:contain!important;margin:0 3px!important}"
            + ".login-info-div,.login-info-div1{position:static!important;width:auto!important;"
            + "height:auto!important;padding:0!important;margin:0!important}"
            + ".login-info-div1{display:none!important}"
            + ".login-td{padding:0!important}"
            + ".login-table{width:100%!important;table-layout:fixed!important}"
            + ".tab1,.tab2,.tab3{width:100%!important;height:46px!important;margin:0 0 10px!important;"
            + "padding:0 10px!important;box-sizing:border-box!important;background:#ecf5fa!important;"
            + "border:1px solid #cbcccd!important;border-radius:8px!important;table-layout:fixed!important}"
            + ".tab1 tr,.tab2 tr,.tab3 tr{width:100%!important}"
            + ".tab1 td:first-child,.tab2 td:first-child,.tab3 td:first-child{width:30px!important}"
            + ".tab1 td:first-child img,.tab2 td:first-child img,.tab3 td:first-child img{"
            + "width:19px!important;height:19px!important;object-fit:contain!important}"
            + ".tx1,.tx2,.tx3{width:100%!important;max-width:100%!important;height:40px!important;"
            + "line-height:40px!important;font-size:16px!important;padding:0 2px!important;"
            + "margin:0!important;border:0!important;background:transparent!important;"
            + "box-sizing:border-box!important}"
            + ".tpwd{display:inline-block!important;width:22px!important;vertical-align:middle!important}"
            + "#sp_random{font-size:12px!important}"
            + "#login,input.login{display:block!important;position:static!important;left:auto!important;"
            + "right:auto!important;float:none!important;width:100%!important;max-width:100%!important;"
            + "margin:8px 0 0!important;padding:0!important;height:48px!important;line-height:48px!important;"
            + "font-size:18px!important;box-sizing:border-box!important;color:#fff!important;"
            + "background:#2f7bd6!important;background-image:none!important;border:0!important;"
            + "border-radius:8px!important}"
            + "#setCookie,#lbl_setCookie{width:18px!important;height:18px!important;"
            + "vertical-align:middle!important}"
            + "#pub-xl,#pub-timetable,#pub-notice,#pub-rule,#pub-jsizt,#pub-dl{display:inline-block!important;"
            + "font-size:14px!important;margin:6px 6px 0!important}"
            + "#randpic,.bottom-tips,.bottom_bg,.bottom,#bottom{display:none!important}"
            + ".logo-div td:last-child img{display:none!important}"
            + "input,select,textarea,table,td,tr,div{max-width:100%!important}";

    private static final String FIT_JS =
            "(function(){try{"
            + "if(!document.querySelector('#login-info-div,.login-div-float,form#dosub'))return 'skip';"
            + "if(document.getElementById('xxmu-fit'))return 'ok';"
            + "var s=document.createElement('style');s.id='xxmu-fit';s.type='text/css';"
            + "s.appendChild(document.createTextNode('" + FIT_CSS + "'));"
            + "var h=document.head||document.documentElement;h.appendChild(s);"
            + "try{if(document.documentElement.style.zoom)document.documentElement.style.zoom='';}catch(e2){}"
            + "try{if(document.body&&document.body.style.zoom)document.body.style.zoom='';}catch(e3){}"
            + "var m=document.querySelector('meta[name=viewport]');"
            + "if(m)m.setAttribute('content','width=device-width, initial-scale=1.0');"
            + "var bt=document.getElementById('login');"
            + "if(bt){if(!bt.value||!bt.value.trim())bt.value='\\u767b\\u5f55';bt.style.backgroundImage='none';"
            + "bt.style.backgroundColor='#2f7bd6';bt.style.color='#fff';}"
            + "var hideBroken=function(){try{var im=document.images,i2;"
            + "for(i2=0;i2<im.length;i2++){var g=im[i2];"
            + "if(!g.getAttribute('src'))continue;"
            + "if(g.complete&&g.naturalWidth===0)g.style.display='none';}}catch(e4){}};"
            + "hideBroken();"
            + "try{setTimeout(hideBroken,600);setTimeout(hideBroken,1800);"
            + "setTimeout(hideBroken,3500);}catch(e5){}"
            + "return 'fit';"
            + "}catch(e){return 'err'}})()";

    /** 读 location 与 localStorage 里的 token，返回一个 JSON 字符串 */
    private static final String CAPTURE_JS =
            "JSON.stringify({u:String(location.href),"
            + "t:(function(){try{return localStorage.getItem('token')"
            + "||localStorage.getItem('TOKEN')||''}catch(e){return ''}})()})";

    /**
     * v1.1.69：把当前页 + 递归到的每个 <frame>/<iframe> 的正文、表格、
     * 表格行、下拉已选值整体回传。
     *
     * 为什么返回对象而不是 JSON 字符串：evaluateJavascript 对「对象结果」
     * 直接给出 JSON 文本，省掉 CAPTURE_JS 那种「字符串结果还带一层引号」
     * 的二次解析，前端 __onXqFind 一次 JSON.parse 就能拿到整包。
     *
     * 为什么改（m01910 第三轮真机）：v1.1.68 只读 iframe，青果 V17 的
     * 「课程考试 → 考试安排表」是 <frameset>/<frame> 布局，检索出来的表在
     * 子 frame 里，顶层 document.body 近空 → 回传一片空白 → 报「没认出」。
     * window.frames 同时覆盖 <frame> 与 <iframe>，逐个取 .document 读，
     * 同源才读得到（跨域抛 SecurityError 就留空，诊断里看得见）。
     * raw 是上面那些块拼起来的人能读的原文：认不出时前端把它摊进粘贴框，
     * 让人能看见读到了什么、改一改再导入，而不是对着一句 toast 干瞪眼。
     */
    private static final String FIND_JS =
            "(function(){"
            + "var o={u:String(location.href),text:'',rows:[],tables:[],sels:[],frames:[],raw:''};"
            + "function T(s){return String(s==null?'':s)}"
            + "function A(p,s){s=T(s);if(s)p.push(s)}"
            + "function grabDoc(d){"
            + "var r={text:'',rows:[],tables:[],sels:[]};if(!d)return r;"
            + "try{r.text=T((d.body&&(d.body.innerText||d.body.textContent))||(d.documentElement&&d.documentElement.innerText)||'').slice(0,30000)}catch(e){}"
            + "try{var tr=d.getElementsByTagName('tr');for(var i=0;i<tr.length&&i<400;i++){A(r.rows,tr[i].innerText||tr[i].textContent||'')}}catch(e){}"
            + "try{var tb=d.getElementsByTagName('table');for(var j=0;j<tb.length&&j<20;j++){A(r.tables,T(tb[j].innerText||tb[j].textContent||'').slice(0,6000))}}catch(e){}"
            + "try{var se=d.getElementsByTagName('select');for(var k=0;k<se.length&&k<20;k++){var s=se[k],v='';try{var op=s.options[s.selectedIndex];v=op?(op.text||op.value):''}catch(x){}A(r.sels,v)}}catch(e){}"
            + "return r}"
            + "var top=grabDoc(document);"
            + "o.text=top.text;o.rows=top.rows;o.tables=top.tables;o.sels=top.sels;"
            /* v1.1.72：框架是嵌套的（门户 frameset 一层、业务页里再 iframe 一层）。
             * 只读 window.frames 一层会漏掉最里面那张表，改成逐层往下走，深度限 3。 */
            + "function walk(w,depth){"
            + "if(depth>3||!w)return;"
            + "var W=null;try{W=w.frames}catch(x){W=null}"
            + "if(!W)return;"
            + "for(var f=0;f<W.length&&f<20;f++){"
            + "var fr={u:'',text:'',rows:[],tables:[],sels:[]};"
            + "var cw=null;try{cw=W[f]}catch(x){cw=null}"
            + "if(!cw)continue;"
            + "try{fr.u=T(cw.location&&cw.location.href)}catch(x){}"
            + "var dd=null;try{dd=cw.document}catch(x){dd=null}"
            + "if(dd){var g=grabDoc(dd);fr.text=g.text;fr.rows=g.rows;fr.tables=g.tables;fr.sels=g.sels}"
            + "o.frames.push(fr);"
            + "walk(cw,depth+1)}}"
            + "try{walk(window,1)}catch(e){}"
            + "var parts=[];"
            + "A(parts,o.text);o.rows.forEach(function(x){A(parts,x)});o.tables.forEach(function(x){A(parts,x)});"
            + "if(o.sels.length)A(parts,o.sels.join('  '));"
            + "o.frames.forEach(function(fr){A(parts,fr.text);fr.rows.forEach(function(x){A(parts,x)});fr.tables.forEach(function(x){A(parts,x)});if(fr.sels&&fr.sels.length)A(parts,fr.sels.join('  '))});"
            + "o.raw=parts.join('\\n').slice(0,60000);"
            + "return o})()";

    /**
     * v2.19.0：快递身份码采集脚本。在官方域内只读 DOM，把「官方页面已经显示的」
     * 条码图 src / 手机号 / 取件包裹写进 window.__KD_RESULT，按「完成」回传前端。
     * 关键：不造码、不改官方接口请求、不伪造登录态——登录靠用户在 WebView 里
     * 自己登，登录态由 CookieManager 保留；App 只做投影。
     *
     * 三平台入口取自 handycode 实测：
     *   cainiao = page.cainiao.com/cn-app-web/identity-code/index.html（#auth-code-id）
     *   pdd     = m.pinduoduo.net/mdkd/package（identification-code-container）
     *   jd      = convenient-h5.jd.com/identityCode（identity/code-box）
     */
    /**
     * v2.19.1：只读采集脚本。
     *
     * 2026-12-07 真机取证（孤汩两张截图）：淘宝官方身份码页显示的是
     * 「155****8370 已认证 + CS20332488535648960A + 点击放大，28分钟后自动刷新」，
     * 而 v2.19.0 只认菜鸟的 #auth-code-id，于是一直报「没读到身份码」。
     * handycode 参考实现证明淘宝身份码是另一套结构：
     *   · 容器 [class*="identity--"] / [class*="wraper--q4Mag5Cd"]
     *   · 条码 img[class*="width-origin--"],img[class*="width-rotate--"]
     *   · 码号 [class*="code--"]，形如 CS20332488535648960A
     * 且官方页把身份码放在同源 iframe 里，只读主文档必然落空。
     *
     * 这版改成：主文档 + 同源 iframe 一起扫，四套选择器兜底，
     * 条码用 canvas 转 data URL（blob: 地址关掉 WebView 就失效），
     * 抓不到就明确返回 ok=false，绝不造码。
     */
    /**
     * v2.19.4：把已知的 App deeplink 翻译成等价的官方 H5 地址。
     *
     * 只翻译「path 与 H5 同构」的那一类 —— 拼多多的
     * `pinduoduo://com.xunmeng.pinduoduo/mdkd/package?tab=ID_CODE`
     * 与 `https://m.pinduoduo.net/mdkd/package?tab=ID_CODE` 是同一条路由，
     * 换 scheme+host 即可。翻译不出来（host 不认识、path 为空）返回 null，
     * 由调用方当作普通 scheme 丢弃。
     */
    /* v2.19.6：只翻「身份码」那一跳。
     *
     * 真机诊断（v2.19.5）抓到的死循环：
     *   页面自己会发 `pinduoduo://com.xunmeng.pinduoduo/mdkd/package?tab=ACCOUNT`
     *   —— 注意是 ACCOUNT，不是 ID_CODE。v2.19.4 一律翻译成 https 再 loadUrl，
     *   于是：身份码页 → 被拽去个人中心 → 个人中心又被拽 → 来回弹。
     *   这正是用户说的「一直来回弹，登录、绑定手机号，一直弄不到身份码」。
     *
     * 规则：只有目标 tab 是 ID_CODE（或不带 tab）才翻译；其余 tab 一律拦掉不导航，
     * 保证页面稳稳停在身份码那一栏。 */
    private static String kdDeeplinkToHttps(String u) {
        try {
            if (u == null) return null;
            int p = u.indexOf("://");
            if (p <= 0) return null;
            String scheme = u.substring(0, p).toLowerCase();
            String rest = u.substring(p + 3);
            int q = rest.indexOf('/');
            String path = q < 0 ? "" : rest.substring(q);
            if (path.length() == 0) return null;
            if ("pinduoduo".equals(scheme)) {
                int ti = path.indexOf("tab=");
                if (ti >= 0) {
                    int te = path.indexOf('&', ti);
                    String tab = te < 0 ? path.substring(ti + 4) : path.substring(ti + 4, te);
                    if (!"ID_CODE".equalsIgnoreCase(tab)) return null;
                }
                return "https://m.pinduoduo.net" + path;
            }
            if ("openapp.jdmobile".equals(scheme)) return null;
            return null;
        } catch (Throwable e) {
            return null;
        }
    }

    /** v2.19.6：比较两个 URL 是否指向同一页（忽略末尾斜杠与 #hash），用来掐掉重复导航。 */
    private static String kdNormUrl(String u) {
        if (u == null) return "";
        String s = u.trim();
        int h = s.indexOf('#');
        if (h >= 0) s = s.substring(0, h);
        while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        return s;
    }

    private static String kdInjectJs(String mode) {
        String m = mode == null ? "" : mode;
        String[] L = {
            "(function(){",
            "if(window.__KDCOL)return;window.__KDCOL=1;",
            "var MODE='" + m + "';",
            "function vis(e){if(!e)return false;try{var s=getComputedStyle(e),r=e.getBoundingClientRect();return s.visibility!=='hidden'&&s.display!=='none'&&r.width>0&&r.height>0;}catch(x){return false;}}",
            "function body(d){try{d=d||document;return (d.body&&d.body.innerText)||'';}catch(x){return '';}}",
            "function ph(d){var t=body(d),i,c,s='';for(i=0;i<t.length;i++){c=t.charAt(i);if((c>='0'&&c<='9')||c==='*'||c.charCodeAt(0)===0xFF0A||c.charCodeAt(0)===0x2022){s+=c;}else{if(s.length===11&&s.charAt(0)==='1')return s;s='';}}return (s.length===11&&s.charAt(0)==='1')?s:'';}",
            "function num(s,min){var o='',i,c;for(i=0;i<s.length;i++){c=s.charAt(i);if(c>='0'&&c<='9'){o+=c;if(o.length>=min)return o.slice(0,24);}}return '';}",
            "function codeText(s){var t=(s||'').replace(/\\s/g,''),m;/* v2.21.4：剥掉 QQ/页脚版权行，别把 Copyright2010 当取件码 */t=t.replace(/Copyright\\d{4}(-\\d{4})?.*?Reserved\\.?/ig,'');t=t.replace(/Copyright\\d{4}/ig,'');t=t.replace(/\\d+分钟|点击放大|自动刷新|分钟后|已认证/g,'');t=t.replace(/\\d{3}[\\*\\uFF0A\\u2022]{2,6}\\d{2,4}/g,'');m=t.match(/[A-Za-z]{1,4}\\d{10,30}[A-Za-z]?/);if(m)return m[0];m=t.match(/[A-Za-z][A-Za-z0-9]{9,29}/);if(m)return m[0];m=t.match(/\\d{12,30}/);if(m)return m[0];return '';}",
            "function imgData(im){try{var s=im.currentSrc||im.src||'';if(/^data:/.test(s))return s;if(im.complete&&im.naturalWidth){var c=document.createElement('canvas');c.width=im.naturalWidth;c.height=im.naturalHeight;c.getContext('2d').drawImage(im,0,0);return c.toDataURL('image/png');}return /^https?:/.test(s)?s:'';}catch(e){var q=im.currentSrc||im.src||'';return /^(data|https?):/.test(q)?q:'';}}",
            /* v2.19.4：条码缓存 + blob 转码。
             * 官方身份码的条码常是 blob: 地址，canvas 取像素会被跨域污染
             * （SecurityError），但同源 fetch(blob:) 是允许的 —— 用它转成 data URL。
             * 转换是异步的，结果存进 bcCache，下一轮 tick 就能带上。 */
            "var bcCache={},bcBusy={};",
            "function bcSrc(im){try{var s=im.currentSrc||im.src||'';if(bcCache[s])return bcCache[s];if(/^data:/.test(s))return s;var d=imgData(im);if(d){bcCache[s]=d;return d;}if(/^blob:/.test(s)&&!bcBusy[s]){bcBusy[s]=1;try{fetch(s).then(function(r){return r.blob();}).then(function(b){var fr=new FileReader();fr.onload=function(){bcCache[s]=fr.result;delete bcBusy[s];};fr.readAsDataURL(b);}).catch(function(){delete bcBusy[s];});}catch(e){delete bcBusy[s];}}return '';}catch(e){return '';}}",
            "function parcelList(d,o,sel,test){var pl=d.querySelectorAll(sel),ps=[],i,s;for(i=0;i<pl.length&&i<20;i++){s=(pl[i].innerText||'').replace(/\\s+/g,' ').trim();if(s&&s.length<=200&&(!test||test.test(s)))ps.push(s.slice(0,160));}if(ps.length)o.parcels=ps;}",
             /* v2.22.0：从官方页可见文本里认物流公司 / 在途状态 / 预计到达，
              * 产出结构化包裹行。前端 normalizeParcels 也有一份同样的字典兜底。 */
             "var COURIERS=[['京东物流','京东物流'],['京东快递','京东物流'],['顺丰速运','顺丰'],['顺丰','顺丰'],['中通快递','中通'],['中通','中通'],['圆通速递','圆通'],['圆通','圆通'],['韵达快递','韵达'],['韵达','韵达'],['申通快递','申通'],['申通','申通'],['极兔速递','极兔'],['极兔','极兔'],['EMS','邮政EMS'],['中国邮政','邮政'],['邮政','邮政'],['德邦快递','德邦'],['德邦','德邦'],['菜鸟直送','菜鸟'],['丰巢','丰巢']];",
             "function courierOf(s){var i;for(i=0;i<COURIERS.length;i++){if(s.indexOf(COURIERS[i][0])>=0)return COURIERS[i][1];}return '';}",
             "function etaOf(s){var t=s.replace(/\\s/g,''),m=t.match(/预计((?:今天|明天|后天|\\d{1,2}月\\d{1,2}日|\\d{1,2}[-\\/]\\d{1,2})(?:[上午下午]*\\d{1,2}[:：]\\d{2})?(?:前|送达|到达)?)/);if(m)return m[1].replace(/(前|送达|到达)$/,'');m=t.match(/(\\d{1,2}月\\d{1,2}日)(?:前|送达|到达)/);return m?m[1]:'';}",
             "function logisticRows(d){var nodes=d.querySelectorAll('[class*=\"order-item\"],[class*=\"orderItem\"],[class*=\"package-item\"],[class*=\"logistics\"],[class*=\"waybill\"],[class*=\"express-item\"],li'),ps=[],seen={},i,n,t;for(i=0;i<nodes.length&&i<120&&ps.length<20;i++){n=nodes[i];if(!vis(n))continue;t=(n.innerText||'').replace(/\\s+/g,' ').trim();if(!t||t.length<6||t.length>240||seen[t])continue;if(!/快递|包裹|物流|派送|揽收|运输|待取|取件|驿站|快递柜|丰巢|送达|签收/.test(t))continue;seen[t]=1;var co=courierOf(t),eta=etaOf(t),st=/运输中|派送中|已揽收|已发货|在路上|待发货/.test(t)?'transit':'pickup',pms=t.match(/[A-Za-z0-9]{1,4}-\\d{1,3}-\\d{2,6}|[A-Za-z]{2}\\d{10,}|\\b\\d{4,6}\\b/);ps.push({place:t.slice(0,48),desc:t.slice(0,180),code:pms?pms[0]:'',courier:co,eta:eta,status:st});}return ps;}",
             "function mergeLogistics(d,o){var rows=logisticRows(d);if(!rows.length)return;var base=o.parcels||[],out=[],i,j;for(i=0;i<base.length;i++){var x=base[i];if(typeof x!=='string'){out.push(x);continue;}var hit=null;for(j=0;j<rows.length;j++){if(rows[j]&&rows[j].place&&x.indexOf(rows[j].place.slice(0,12))>=0){hit=rows[j];break;}}if(hit){hit.code=hit.code||x;out.push(hit);}else out.push(x);}if(!out.length)out=rows;o.parcels=out.slice(0,20);}",
            "function bigImg(d,min){var a=d.querySelectorAll('img,canvas'),best=null,bw=0,i,w;for(i=0;i<a.length;i++){try{w=a[i].naturalWidth||a[i].width||0;if(vis(a[i])&&w>=min&&w>bw){bw=w;best=a[i];}}catch(x){}}return best;}",
            "function scan(d,o){if(!d||!d.body)return;var i,im,ims,b,cs,v,sel,t;",
            "if(MODE==='cainiao'){",
            /* v2.19.8：菜鸟身份码页 0.0.6 全量重写，旧的 [class*="wraper--"]/[class*="code--"]
             * 类名在新 bundle/CSS 里已经一个都不存在（grep 全 -1）。
             * 新结构（来自 p_home-index 组件与 p_home-index CSS）：
             *   div.home-root / div.home-auth-code / div.home-name{vfullName}
             *   img#auth-code-id.home-code-img{opacity:mobileExists&&code?1:0}  ← JsBarcode 画在这里
             *   div.home-details{identityCode}                                ← 码号文本
             *   div.home-label{已认证} / div.home-bottom{手机号不对？…}
             * 条码元素是 <img> 且 src 是 JsBarcode 生成的 data:image/png，直接取 src 即可。 */
            "im=d.getElementById&&d.getElementById('auth-code-id');if(im)o.barcode=bcSrc(im);",
            "cs=d.querySelectorAll('[class*=\"home-details\"],[class*=\"home-code-img\"]');",
            "for(i=0;i<cs.length;i++){v=codeText(cs[i].innerText||cs[i].textContent);if(v){o.code=v;break;}}",
            "if(!o.code){t=body(d).replace(/点击放大|自动刷新|分钟后|已认证|注销身份码|切换灯条/g,'');v=codeText(t);if(v)o.code=v;}",
            "if(!o.barcode){im=bigImg(d,150);if(im)o.barcode=bcSrc(im);}",
            "var nmc=d.querySelector('[class*=\"home-name\"]');if(nmc){t=(nmc.innerText||'').replace(/\\s+/g,' ').trim();if(t)o.name=t.slice(0,24);}",
            "if(o.code||o.barcode)o.ok=true;",
            "parcelList(d,o,'[class*=\"package\"],[class*=\"parcel\"],[class*=\"pickup\"],[class*=\"order\"]',/取件|待取|驿站|快递柜|丰巢/);",
            "}else if(MODE==='pdd'){",
            /* v2.21.1：入口改回 /mdkd/package?tab=ID_CODE（官方身份码+待取包裹合并页，HandyCode 真机验证）。
             * 证据：官方 SSRP 页面 title=身份码、无 tab 栏；官方 JS 里 uniformForward(origin+"/mdkd/identificationCode")，
             * 路由枚举把 /identificationCode 与 package?tab=ID_CODE 归为同一业务页。
             * 新结构（SSR 原文）：
             *   div.identification-code-container
             *     div.identification-code-tips{身份码每10分钟自动更新}
             *     div.identification-code-content
             *       div.identification-code-generating{身份码生成中}   ← 出码后消失
             *       div.identification-code-content-code{码号}
             *       img.identification-code-img{src=data:image/png}     ← JsBarcode 转出来的条码
             *       canvas#barcode（生成后被 display:none，兜底用）
             *     div.guide-bind-phone-wrapper{绑定手机号，查看身份码 / 去绑定}
             * 旧的 .rm-tab-bar-tab 点击逻辑必须删掉：新页面根本没有 tab。 */
            "b=d.querySelector('[class*=\"identification-code-container\"]');",
            "if(b&&vis(b)){im=b.querySelector('img[class*=\"identification-code-img\"]');if(!im)im=b.querySelector('canvas#barcode');if(im)o.barcode=bcSrc(im);cs=b.querySelectorAll('[class*=\"identification-code-content-code\"]');for(i=0;i<cs.length;i++){v=codeText(cs[i].innerText||cs[i].textContent);if(v){o.code=v;break;}}}",
            "var pt=body(d);",
            "if(!o.code){cc=d.querySelector('[class*=\"identification-code-content-code\"]');if(cc)o.code=codeText(cc.innerText||cc.textContent||'');}",
            "if(!o.code){v=codeText(pt.replace(/点击放大|自动刷新|分钟后|已认证|身份码每\\d+分钟|切换灯条身份码|切换出库身份码|请勿随意分享身份码/g,''));if(v)o.code=v;}",
            "if(!o.barcode){im=bigImg(d,120);if(im)o.barcode=bcSrc(im);}",
            "var mi=d.querySelector('[class*=\"identification-code-mobile-info\"]');if(mi&&!o.phone){var mt=(mi.innerText||'').replace(/\\s/g,'');var mm=mt.match(/1\\d{10}/);if(mm)o.phone=mm[0];}",
            "if(!o.code&&d.querySelector('[class*=\"identification-code-generating\"]'))o.pending=true;",
            "if(d.querySelector('[class*=\"guide-bind-phone-wrapper\"]')||/[A-Za-z0-9]*(绑定手机号|请更换手机号)/.test(pt))o.need_bind=true;",
            "if(o.pending||o.need_bind)o.ok=false;else if(o.code||o.barcode)o.ok=true;",
            "parcelList(d,o,'.package-list-picking,[class*=\"package-list-picking\"],[class*=\"package-item\"]',null);",
            "}else if(MODE==='jd'){",
            "b=d.querySelector('[class*=\"identity\"],[class*=\"identityCode\"],[class*=\"code-box\"]');if(b&&vis(b)){ims=b.querySelectorAll('img,canvas');for(i=0;i<ims.length;i++){var sd2=bcSrc(ims[i]);if(sd2){o.barcode=sd2;break;}}o.code=codeText(b.innerText||'')||num((b.innerText||'').replace(/\\s/g,''),4);if(o.code||o.barcode)o.ok=true;}",
            "parcelList(d,o,'[class*=\"order\"],[class*=\"package\"]',/取件|待取|驿站|快递柜|提货/);",
            "}",
            "if(!o.phone)o.phone=ph(d);",
            "}",
            /* v2.20.0：拼多多登录链路的三个真问题必须一起解决，缺一条就会卡住。
             *
             * 【问题一 · 不能跳 login.html】v2.19.9 让注入脚本把原地登录页 location.replace 到
             *   /login.html?from=<身份码页>。实测该 URL 的 SSR 响应会下发三条「清登录态」cookie：
             *     PDDAccessToken=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT
             *     pdd_user_id=;    …   pdd_user_uin=;    …
             *   （用手机 UA 直取实测：login.html 清 cookie 3 条，mdkd/identificationCode 清 0 条）
             *   也就是说这一跳本身就把刚登录的态删掉了 —— 越「修」越登不上。
             *   所以 relogin 整个删除，改为「原地登录」：拼多多前端在身份码页里内嵌的登录组件
             *   自己带 add_cookie:!0，登录成功会写 pdd_user_id / pdd_user_uin。
             *
             * 【问题二 · 登录成功后官方会把页面带去 index.html】官方 login.js 里
             *     d = this.checkFromURL(d) ? h : "index.html";
             *   原地登录时 fromURL 为空（pathname 不是 /login.html，压根不解析 from），兜底 index.html；
             *   index.html 同样清 cookie。所以必须抢在它前面回身份码页 —— 见 hookXhr()。
             *
             * 【问题三 · 会停在「正在跳转...」白屏】真机截图（08:18）就是这个：标题栏是我们的，
             *   正文只有一行「正在跳转...」。取证结论：该文案在拼多多全部前端 chunk 与我们的源码里
             *   都搜不到（字节级全量检索 0 命中），它来自
             *     native_login.html --302--> portal.html?redirect_from=/native_login.html
             *   即「唤起 App 门户页」的客户端渲染；页面在等 pinduoduo:// 回调，而我们的
             *   shouldOverrideUrlLoading 在 kdMode 下把非 http(s) 一律 return true —— 等不到就永远停着。
             *   修法：detect 到 portal / native_login / 首屏就是「正在跳转」时，用带计数的
             *   location.replace 拉回身份码页（不 loadUrl、不翻译 deeplink，避免 v2.19.4/6 的重载死循环）；
             *   同时把入口暴露成 window.__KD_UNSTICK，供 shouldOverrideUrlLoading 拦到 deeplink 时立刻触发。
             *
              * 【v2.20.2 · 连发三版仍循环，这次挖到官方源码，找到真凶】
              *   官方 login.html 的 8311_*.js 里登录成功后的跳转是：
              *     n = fromUrlInfo.fromURL; n = checkFromURL(n) ? n : "index.html";
              *     onLoginSuccess(e);                    // 写 pdd_user_id/uin cookie
              *     o = e.ticket;                         // 登录接口返回的 ticket
              *     a = VG(rE({ticket:o}, n));            // ticket 拼到身份码页 URL
              *     return should_back ? back() : reload(a); // 跳 identificationCode?ticket=xxx
              *   即身份码页前端靠 URL 上的 ticket 换登录态、再调 generate_identification_code。
              *
              *   真凶：我们的 hookXhr 一在登录响应里看到 pdd_user_id，就 120ms 后用
              *   **不带 ticket 的固定 URL** backToCode(1) 抢在官方前面跳回，把官方那句带
              *   ticket 的 reload 覆盖掉了。身份码页拿不到 ticket → 判未登录 → 又弹
              *   login.html → 循环。铁证：真机轨迹第 3 步 identificationCode?refer_page_name=login
              *   （无 ticket），那是我们抢跳的 URL，不是官方带 ticket 的跳转。前四版全在改
              *   跳转时机，从没碰过这条 ticket 链。
              *
              *   改法（v2.20.2）：把导航权 100% 还给官方。
              *   a) hookXhr 整段删除 —— 不再监听登录响应、不再抢跳。
              *   b) backToCode/unstuck/loggedMark/loggedOn 全部删除。
              *   c) 唯一保留的主动跳转：stuckHead() 连续 4 轮（门户「正在跳转...」死等 App
              *      回调）才拉回身份码页，避免回退 v2.20.0 的白屏修复。
              *   d) 注入脚本其余部分纯只读采集，绝不 location.replace / loadUrl。
             */
            "var tickN=0,stuckCnt=0;",
            "function isCodePage(){return /\\/mdkd\\//.test(String(location.pathname));}",
            "function stuckHead(){try{var t=(document.body?document.body.innerText:'').replace(/^\\s+/, '');return /^正在跳转|^正在打开|^正在唤起/.test(t);}catch(e){return false;}}",
            "function backToCode(){if(MODE!=='pdd')return;try{if(!stuckHead()){stuckCnt=0;return;}stuckCnt++;window.__KD_STUCK=(stuckCnt>=4)?1:0;if(stuckCnt<4)return;stuckCnt=0;location.replace('https://m.pinduoduo.net/mdkd/package?tab=ID_CODE');}catch(e){}}",
            "window.__KD_UNSTICK=function(){try{backToCode();}catch(e){}};",
            "function walk(d,o,depth){scan(d,o);if(depth>0)return;var fs=d.querySelectorAll('iframe'),f,doc,j;for(j=0;j<fs.length&&j<8;j++){try{f=fs[j];doc=f.contentDocument;if(doc&&doc.body)walk(doc,o,depth+1);}catch(x){}}}",
            "function diag(){var r={};try{r.u=String(location.href);r.title=document.title;}catch(e){}try{r.body=(document.body?document.body.innerText:'').slice(0,700);}catch(e){}try{var fs=document.querySelectorAll('iframe'),a=[],i,f,d,it;for(i=0;i<fs.length&&i<10;i++){f=fs[i];it={src:(f.src||'').slice(0,180)};try{d=f.contentDocument;if(d&&d.body){it.same=1;it.text=(d.body.innerText||'').slice(0,300);it.imgs=d.querySelectorAll('img').length;}else{it.same=0;}}catch(e){it.same=0;it.err=String(e).slice(0,80);}a.push(it);}r.iframes=a;}catch(e){}try{var ims=document.querySelectorAll('img,canvas'),a2=[],i2,im;for(i2=0;i2<ims.length&&i2<30;i2++){im=ims[i2];a2.push({t:im.tagName,src:(im.src||'').slice(0,110),w:im.naturalWidth||im.width||0,vis:vis(im)?1:0});}r.imgs=a2;}catch(e){}try{r.code=codeText(body(document));}catch(e){}try{var ns=document.querySelectorAll('[class*=\"identity\"],[class*=\"code--\"],[class*=\"barcode\"],[class*=\"wraper--\"],[class*=\"package\"]'),a3=[],i3,n,c;for(i3=0;i3<ns.length&&i3<20;i3++){n=ns[i3];c=(n.className&&n.className.toString)?n.className.toString():'';a3.push({c:c.slice(0,100),t:(n.innerText||'').slice(0,90)});}r.nodes=a3;}catch(e){}return r;}",
            "function tick(){var o={ok:false,mode:MODE,u:String(location.href),parcels:[]};tickN++;try{walk(document,o,0);mergeLogistics(document,o);if(!o.ok&&!isCodePage()&&/登录|扫码/.test(body()))o.login_required=true;}catch(e){o.err=String(e);}try{if(!o.ok&&tickN>=2){backToCode();}if(window.__KD_STUCK)o.stuck=true;if(/login(\\.html)?|native_login/.test(String(location.pathname)))o.on_login=true;}catch(e){}try{o.diag=diag();}catch(e){}window.__KD_RESULT=o;}",
            "setInterval(tick,900);tick();",
            "})()"
        };
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < L.length; i++) sb.append(L[i]).append('\n');
        return sb.toString();
    }

    /**
     * 登录页里那些「看起来有值、其实是装饰」的字符串。
     *
     * v1.1.2 的血案：青果登录页有两个账号框 —— 真输入框 input#username
     * 是 display:none，旁边那个可见的 input#username1 是**装饰框**，HTML 里
     * 直接写死 value="账号"（灰色，靠 focus 事件把自己 hide 掉、把真的 show 出来）。
     * 旧的抓取选择器把 #username1 排在第一位，于是永远读到「账号」这两个汉字，
     * 落进 pref 后就成了「你登录教务用的账号是：账号」，与真实学号对不上，
     * 同步被永久拦住 —— 而且换号、重登、重装都救不回来，因为每轮登录都会
     * 重新写一次「账号」。
     *
     * 所以：值和 placeholder 属性相同、或命中这张表的，一律当「没读到」。
     */
    private static final String[] PLACEHOLDER_WORDS = {
            "账号", "帐号", "学号", "用户名", "用户", "请输入账号", "请输入帐号",
            "请输入学号", "请输入用户名", "密码", "请输入密码", "手机号",
            "请输入手机号", "account", "username", "user", "password", "phone"
    };

    /** 这个值是不是占位提示、而不是用户真填的账号 */
    private static boolean isPlaceholderLike(String v) {
        if (v == null) return true;
        String s = v.trim();
        if (s.length() == 0) return true;
        for (int i = 0; i < PLACEHOLDER_WORDS.length; i++) {
            if (PLACEHOLDER_WORDS[i].equalsIgnoreCase(s)) return true;
        }
        return false;
    }

    /** 把占位词表编成一段 JS 数组字面量，塞进 buildGrabJs 里做二次过滤 */
    private static String placeholderJsArray() {
        StringBuilder b = new StringBuilder("[");
        for (int i = 0; i < PLACEHOLDER_WORDS.length; i++) {
            if (i > 0) b.append(',');
            b.append('"').append(PLACEHOLDER_WORDS[i].replace("\\", "\\\\")
                    .replace("\"", "\\\"")).append('"');
        }
        return b.append(']').toString();
    }

    /**
     * 读登录页输入框里的账号，返回纯字符串（不是 JSON）。
     *
     * 单独一条 JS 而不并进 CAPTURE_JS，是因为 CAPTURE_JS 的返回值要整体当
     * JSON 字符串交给上层解析，多一个字段就得改上层的解析；而账号这一步
     * 只需要一个干净的值，单独取更省事。
     *
     * 三道过滤（v1.1.2 加，缺一不可）：
     *   1. 跳过值是 placeholder 属性本身的元素（框架最常见的占位写法）
     *   2. 跳过值命中占位词表的元素（青果这种写死 value="账号" 的野生做法）
     *   3. 跳过 body 里根本没有、querySelector 返回 null 的选择器
     * 注意不能用「是否可见」当判据：青果的真输入框平时就是 display:none，
     * 只在聚焦那一刻才显示，按可见性筛会把唯一正确的框筛掉。
     */
    private static String buildGrabJs(String grabSel) {
        String sel = "\"\"";
        if (grabSel != null && grabSel.trim().length() > 0) {
            sel = "\"" + grabSel.replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
        }
        return "(function(){try{var s=" + sel + ";if(!s)return '';"
                + "var BAD=" + placeholderJsArray() + ";"
                + "var a=s.split(',');"
                + "for(var i=0;i<a.length;i++){var e=null;"
                + "try{e=document.querySelector(a[i])}catch(x){e=null}"
                + "if(!e||!e.value)continue;"
                + "var v=String(e.value).trim();"
                + "if(!v)continue;"
                + "var ph=e.getAttribute&&(e.getAttribute('placeholder')"
                + "||e.getAttribute('data-placeholder')||'');"
                + "if(ph&&v===String(ph).trim())continue;"
                + "var hit=false;"
                + "for(var j=0;j<BAD.length;j++){if(BAD[j]===v){hit=true;break}}"
                + "if(hit)continue;"
                + "return v;}"
                + "return '';}catch(e){return ''}})()";
    }

    /** evaluateJavascript 的返回值是一个带引号的 JS 字符串字面量，这里去掉引号与转义 */
    private static String unquote(String v) {
        if (v == null) return "";
        if (v.length() >= 2 && v.charAt(0) == '"' && v.charAt(v.length() - 1) == '"') {
            String s = v.substring(1, v.length() - 1);
            StringBuilder b = new StringBuilder(s.length());
            for (int i = 0; i < s.length(); i++) {
                char c = s.charAt(i);
                if (c == '\\' && i + 1 < s.length()) {
                    char n = s.charAt(i + 1);
                    if (n == '"' || n == '\\' || n == '/') { b.append(n); i++; continue; }
                    if (n == 'n') { b.append('\n'); i++; continue; }
                    if (n == 't') { b.append('\t'); i++; continue; }
                }
                b.append(c);
            }
            return b.toString();
        }
        if ("null".equals(v)) return "";
        return v;
    }

    private WebView web;
    private TextView titleView;
    private ProgressBar bar;
    private boolean detectLogin = false;
    private boolean capture = false;
    /** v1.1.68：找考试安排模式：复用 capture 的「完成」按钮/轮询，但读整页文字而非账号框 */
    private boolean find = false;
    /** v1.1.71：双探模式。shouldInterceptRequest 拦「检索」发出的数据请求，
     *  DownloadListener 钩「导出/打印」的报表 URL，按「完成」一并回传。 */
    private boolean probe = false;
    /** 记到的候选请求，每条是一个 JSON 字符串 {url,method,kind}。 */
    private final java.util.ArrayList<String> probes = new java.util.ArrayList<String>();
    private boolean finishedOk = false;
    private String okHints = null;
    private String badHints = null;

    private Handler poller;
    private Runnable pollTask;
    /** 最近一次抓到的页面态（已是 JS 值形态：带引号的 JSON 字符串） */
    private String lastCap = "null";
    /** 要抓值的输入框选择器；非空即开启「读账号」模式，随结果回传 EXTRA_ACCOUNT */
    private String grabSel = null;
    /**
     * 用户在登录页里填过的账号。
     *
     * 必须由 Java 侧记住：登录提交之后页面整个换掉，新文档里 input#username
     * 已经不存在，读出来必是空串。所以每轮轮询只要读到非空值就留下来，
     * 最后随结果一起交回。
     */
    public static final String EXTRA_LOGIN_MODE = "loginMode";
    public static final String EXTRA_LOGIN_STATUS = "loginStatus";
    private boolean loginMode, paused, verified;
    private int navSeq;
    private String initialUrl, confirmedAccount = "";

    private boolean allowedPage(String url) {
        String origin = OriginPolicy.origin(url);
        if (origin.isEmpty()) return false;
        if (!capture && !loginMode) return true;
        String group = OriginPolicy.business(initialUrl);
        if (group.isEmpty()) return false;
        if (kdMode != null && !group.matches("(pinduoduo|yangkeduo|jd|taobao|cainiao|kuaidi100)\\.com")) return false;
        String next = OriginPolicy.business(url);
        return group.equals(next) || (group.matches("(pinduoduo|yangkeduo)\\.com")
                && next.matches("(pinduoduo|yangkeduo)\\.com"));
    }

    private boolean stale(int seq) {
        return seq != navSeq || paused || finishedOk || web == null || !allowedPage(web.getUrl());
    }

    /** v1.1.90：真校验的探测地址。null=按域名推导，""=不校验（保持旧行为） */
    private String verifyUrl = null;
    /** 上次校验的时刻，用来节流：同一批页面跳转里连着触发 onPageFinished 时别打成一串 */
    private long verifyAt = 0;
    private boolean verifying = false;
    /** 连续校验失败次数。>=1 时再点一次「完成」就以未核验状态返回，别把人卡死在登录页 */
    private int verifyFail = 0;

    /** v2.18.0：这一次页面加载里是否已经给过「教务没部署」的提示，避免反复刷 */
    private boolean downShown = false;

    /** v2.19.0：快递身份码模式（cainiao/pdd/jd），null 表示普通网页 */
    private String kdMode = null;
    /* v2.19.3：快递模式被拦下的 App deeplink（pinduoduo:// 等），回传给前端做诊断 */
    private String kdSchemeBlocked = null;
    /* v2.19.7：被拦下的 deeplink 次数。
     * 真机上拼多多 H5 的 tab 栏是「发 deeplink 切 tab」实现的，页面一旦
     * 觉得自己该跳 App 就会反复发；我们每次都只拦不导航，它就会一直重试。
     * 计到一定次数后连记录都停掉，避免把诊断缓冲刷成同一句话。 */
    private int kdSchemeCount = 0;
    /* v2.19.7：最近几次页面加载的地址（环形缓冲，逗号分隔），回传给前端看循环序列。
     * 真机「三个界面反复跳」到底是页面自己 reload、还是我们 loadUrl 引起，
     * 只有把这串地址摆出来才判得清。 */
    private String kdNavLog = "";
    /* v2.20.0：拦到的 deeplink 是不是「唤起 App」那类（pinduoduo:// / pddopen://）。
     * 命中就说明页面正停在「正在跳转...」过渡层，已经叫注入脚本自救过，
     * 回传前端时带上这个标记，用户能看懂卡在哪一步。 */
    private boolean kdSchemeUnstick = false;
    /* v2.21.0：拼多多同源代理脚本（移植自 HandyCode，把跨站 api.pinduoduo.com
     * 调用改到 m.pinduoduo.net 的官方 /proxy/api/ 同源路由）。在 _app bundle
     * 执行前注入，解决跨站 Cookie 被拒导致的登录循环。 */
    private String kdPddSameOriginJs = null;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);

        Intent it = getIntent();
        String url = it.getStringExtra(EXTRA_URL);
        String title = it.getStringExtra(EXTRA_TITLE);
        detectLogin = it.getBooleanExtra(EXTRA_DETECT_LOGIN, false);
        capture = it.getBooleanExtra(EXTRA_CAPTURE, false);
        find = it.getBooleanExtra(EXTRA_FIND, false);
        // find 复用 capture 的「完成」按钮与轮询，但页面不按 URL 自动收工：
        // 用户要在教务框架里自己点进考试安排，最后按「完成」交回当前页文字。
        if (find) capture = true;
        probe = it.getBooleanExtra(EXTRA_PROBE, false);
        // 双探复用 find 的整页读取 + capture 的「完成」按钮/轮询，
        // completeCapture 会把拦到的候选地址并进回传对象。
        if (probe) { find = true; capture = true; }
        okHints = it.getStringExtra(EXTRA_OK_HINTS);
        badHints = it.getStringExtra(EXTRA_BAD_HINTS);
        grabSel = it.getStringExtra(EXTRA_GRAB);
        verifyUrl = it.getStringExtra(EXTRA_VERIFY_URL);
        kdMode = it.getStringExtra(EXTRA_KD_MODE);
        if (kdMode != null && kdMode.trim().length() == 0) kdMode = null;
        if (grabSel != null && grabSel.trim().length() == 0) grabSel = null;
        // 要读账号就必须持续轮询，否则用户登录完直接跳走，永远读不到输入框
        initialUrl = url;
        loginMode = it.getBooleanExtra(EXTRA_LOGIN_MODE, detectLogin);
        if (loginMode) { capture = false; grabSel = null; }
        else if (grabSel != null) capture = true;
        // 快递模式复用 capture 的「完成」按钮（由用户手动回传 Read 到的结果），
        // 但不走 FIND_JS/CAPTURE_JS——它有自己的采集脚本，见 grabKd。
        if (kdMode != null) capture = true;

        final float d = getResources().getDisplayMetrics().density;

        // ---- 根布局：竖向，顶栏固定 48dp，WebView 填满剩余（这里是 Activity，
        //      高度确定，weight 才真正生效）
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.WHITE);

        final int barH = (int) (48 * d);

        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setPadding((int) (8 * d), 0, 0, 0);
        top.setBackgroundColor(0xFFF2F3F5);

        Button close = new Button(this);
        close.setText("‹ 返回");
        close.setAllCaps(false);
        close.setTextSize(13);
        close.setBackgroundColor(Color.TRANSPARENT);
        close.setPadding(0, 0, (int) (8 * d), 0);
        close.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                if (capture) finishWithCapture();
                else finishWithResult(false);
            }
        });
        top.addView(close, new LinearLayout.LayoutParams(
                LayoutParams.WRAP_CONTENT, LayoutParams.MATCH_PARENT));

        titleView = new TextView(this);
        titleView.setTextColor(0xff202124);
        close.setTextColor(0xff202124);
        titleView.setText(title == null ? "" : title);
        titleView.setTextSize(14);
        titleView.setSingleLine(true);
        titleView.setEllipsize(android.text.TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(0, LayoutParams.MATCH_PARENT, 1f);
        tp.setMarginStart((int) (6 * d));
        top.addView(titleView, tp);

        // 回调模式下给一个显式「完成」：自动判定规则没命中时用户也能手动交回
        if (detectLogin || capture) {
            Button done = new Button(this);
            done.setText("完成");
            done.setAllCaps(false);
            done.setTextSize(13);
            done.setTextColor(0xFF1976D2);
            done.setBackgroundColor(Color.TRANSPARENT);
            done.setPadding(0, 0, (int) (10 * d), 0);
            done.setOnClickListener(new View.OnClickListener() {
                public void onClick(View v) {
                    CookieManager.getInstance().flush();
                    if (detectLogin) {
                        /* v1.1.90：原来这里无条件 finishWithResult(true)，
                         * 也就是用户什么都不填、直接按「完成」也会报登录成功。
                         * 现在先真探一次；已经失败过一次的，第二下放行
                         * （万一学校改了页面结构、探针失效，用户还有出路）。 */
                        if (verifyFail >= 1) { finishWithResult(true); return; }
                        verifyLogin(web == null ? null : web.getUrl(), true);
                        return;
                    }
                    if (capture) finishWithCapture();
                    else finishWithResult(true);
                }
            });
            top.addView(done, new LinearLayout.LayoutParams(
                    LayoutParams.WRAP_CONTENT, LayoutParams.MATCH_PARENT));
        }

        root.addView(top, new LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, barH));

        bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        bar.setVisibility(View.GONE);
        root.addView(bar, new LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, (int) (3 * d)));

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        /* v2.22.3：撤掉 v2.21.2 的「拼多多伪装 QQ 浏览器 UA」。
         * 那个 UA（MQQBrowser/14.7 + Mobile QQ/...）骗拼多多登录页以为当前是
         * QQ 浏览器 App，于是走 mtt 免密登录通道、弹 mtt:[account,getLoginInfo]，
         * 把账密表单顶掉 —— 用户「现在没法用账密登录」的直接根因。
         * 假 UA 的唯一目的是做 QQ 小号登录实验，该实验早已放弃（改用取件短信），
         * 现在只剩害处。恢复 WebView 设备原生 UA，登录页才会渲染标准账密表单。 */
        /* v2.19.4：撤掉 v2.19.3 的「拼多多换桌面 UA」。
         *
         * 那一版的判断是错的。真机反馈：「拼多多进到快递界面登录成功后还是弹登录
         * 界面，点身份码也弹登录界面」—— 这是 UA 与登录态绑定的典型症状：桌面 UA
         * 下那条 H5 登录链路写下的会话，页面自己读不回来，于是每点一次需要登录的
         * 入口就再弹一次登录页。换 UA 既没治白屏（白屏是 deeplink 不认识，
         * 下面 shouldOverrideUrlLoading 已单独处理），又把登录弄坏了。
         *
         * 现在统一用设备原生 UA（移动版），登录态与官方 H5 完全一致。 */
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        /* v2.19.7：允许第三方 Cookie。
         *
         * 这是「登录成功后又弹登录」的真凶之一。WebView 的 CookieManager
         * 在 API 21+ 上 setAcceptThirdPartyCookies 默认是 false —— 而拼多多/
         * 淘宝这类 H5 的登录是跨域 SSO（passport.* 登录 → 重定向回 m.*），
         * 第一方页面拿不到刚才那次跳转里种下的 cookie，于是页面一直认为
         * 「你没登录」，登录完立刻又弹登录页，和我们拦不拦 deeplink 无关。
         * 只在这一层打开，不影响其它设置。 */
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            cm.setAcceptThirdPartyCookies(web, true);
        } catch (Throwable ignored) {
        }
        s.setAllowFileAccess(true);
        s.setSupportZoom(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        /* v1.1.15：从 ALWAYS_ALLOW 收到 COMPATIBILITY_MODE。
         *
         * 原来是 ALWAYS_ALLOW —— https 页面里任何 http 资源（脚本、iframe、
         * 图片）一律放行。配合当时 Manifest 的 usesCleartextTraffic="true"，
         * 等于内嵌 WebView 这一路完全没有传输层保护：校园网里做一次
         * ARP/DNS 劫持，插进来的 http 脚本就能在教务页面的上下文里读到
         * 我们填进去的学号密码。
         *
         * COMPATIBILITY_MODE 的行为是「按现代浏览器的口径挡主动混合内容
         * （脚本 / iframe / XHR），被动内容（图片、样式）仍尝试加载」。
         * 选它而不是 BLOCK 的原因：
         *   · 实测青果登录页（/cas/login.action，35 KB）里没有任何 http 资源
         *     加载，只有两个页脚的 http **超链接**（xiqueer.com、kingosoft.com），
         *     href 不触发混合内容拦截，所以这不成问题；
         *   · 但胖乖生活 h5 与学习通的页面我们无法逐一离线核对，真 BLOCK 的
         *     失败方式是整页白屏 / 图片全裂，且无真机可验。
         * 这条改动的收益是「挡住了最危险的那一类（可执行内容）」，
         * 风险面则与改动前基本一致 —— 属于能确定拿到的收益。 */
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setJavaScriptCanOpenWindowsAutomatically(true);

        /* v1.1.39：内嵌教务/学习通页面也关掉系统的自动反色。
         * 青果登录页本来就是按桌面 760px 写的、靠 FIT_JS 缩放，再被 WebView
         * 反一遍色后输入框与提示文字的对比度会乱掉（表单「看得见但读不清」）。
         * 官方页面按它自己的配色显示，不参与 App 的深浅主题。 */
        try {
            if (android.os.Build.VERSION.SDK_INT >= 33) {
                s.setAlgorithmicDarkeningAllowed(false);
            } else if (android.os.Build.VERSION.SDK_INT >= 29) {
                s.setForceDark(WebSettings.FORCE_DARK_OFF);
            }
        } catch (Throwable ignored) {
        }

        web.setWebViewClient(new WebViewClient() {
            /* v1.1.71 双探 A：旁路记下「检索」那一刻页面发出的数据请求 URL。
             * 只记地址、返回 null 让 WebView 照常加载，不改页面行为；
             * 像课表那样的 GET 报表地址随后由前端带 Cookie 全自动重放。 */
            @Override
            public android.webkit.WebResourceResponse shouldInterceptRequest(
                    WebView v, android.webkit.WebResourceRequest req) {
                try {
                    if (probe && req != null && req.getUrl() != null) {
                        String m = "GET";
                        try { m = req.getMethod(); } catch (Throwable ignored) {}
                        recordProbe(req.getUrl().toString(), m, "request");
                    }
                } catch (Throwable ignored) {}
                /* v2.21.0：拦截官方公开 CDN 的 _app-<hash>.js，前置注入同源代理脚本。
                 * 只在 kdMode=pdd 且 URL 精确匹配官方 bundle 路径时做；其它一律放行。
                 * 复用 HandyCode 的正则：/mdkd/mdkd/_next/static/chunks/pages/_app-[0-9a-f]+.js */
                if (req != null && req.getUrl() != null && "pdd".equals(kdMode)
                        && "GET".equals(req.getMethod())) {
                    android.webkit.WebResourceResponse patched = kdPatchPddAppBundle(req.getUrl().toString());
                    if (patched != null) return patched;
                }
                return null;
            }

            @Override
            public android.webkit.WebResourceResponse shouldInterceptRequest(
                    WebView v, String u) {
                try { if (probe) recordProbe(u, "GET", "request"); } catch (Throwable ignored) {}
                return null;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, String u) {
                /* v2.19.6：只翻「身份码」那一跳，且同一页不重复导航。
                 *
                 * 真机诊断（v2.19.5 的【拦下的跳转】）抓到的死循环原文是
                 *   pinduoduo://com.xunmeng.pinduoduo/mdkd/package?tab=ACCOUNT
                 * —— tab 是 ACCOUNT（个人中心），不是 ID_CODE。
                 * v2.19.4 不看参数一律翻译成 https 再 loadUrl，于是：
                 *   身份码页 → 被拽去个人中心 → 个人中心又发 deeplink → 再 loadUrl → 死循环。
                 * 用户看到的就是「界面一直来回弹，登录、绑定手机号，一直弄不到身份码」。
                 *
                 * 现在的规则（两层）：
                 *   1) 只有 tab=ID_CODE（或不带 tab）才翻译成 https，其余 tab 只拦不导航；
                 *   2) 翻译出来的地址如果和当前页相同（忽略 #hash 与末尾斜杠），
                 *      也不再 loadUrl —— 双重保险，任何自循环都翻不动。
                 * 其余 scheme（alipays://wxpay://tel: 等）照旧拦下并记进诊断。 */
                if (kdMode != null && u != null
                        && !u.startsWith("http://") && !u.startsWith("https://")
                        && !u.startsWith("about:") && !u.startsWith("data:")
                        && !u.startsWith("javascript:")) {
                    kdSchemeCount++;
                    if (kdSchemeCount <= 6) {
                        kdSchemeBlocked = u.length() > 160 ? u.substring(0, 160) : u;
                    }
                    /* v2.19.7：不再把 deeplink 翻译成 https 去 loadUrl。
                     *
                     * v2.19.4 翻译 → v2.19.6 只翻 ID_CODE —— 两次都没治好
                     * 「三个界面反复循环跳」，因为病根不在翻哪一条，而在
                     * 「翻」这个动作本身：每 loadUrl 一次就是一次整页重载，
                     * 新文档里 __KDCOL 重置、tab 又被点一次、页面重新判登录，
                     * 于是 登录页 → 绑定手机号 → 生成中 → 登录页 无限循环。
                     *
                     * 入口地址本来就带 ?tab=ID_CODE（见 web/kd.js 的 PLAT.pdd），
                     * 页面自己会在身份码那一栏。deeplink 只拦不跳，让它停在原地。 */
                    /* v2.20.0：「正在跳转...」白屏。
                     *
                     * 拼多多的 native_login.html 会 302 到
                     * portal.html?redirect_from=/native_login.html —— 那是 App
                     * 唤起门户页，页面上写着「正在跳转...」等 pinduoduo:// 交给
                     * 系统处理。我们把 scheme 拦掉了，它就永远等在那儿。
                     *
                     * 修法：拦到 pinduoduo/pddopen 时立刻叫注入脚本自救
                     * （__KD_UNSTICK 会按 stuckHead() 判出这层过渡页并用
                     * location.replace 拉回身份码页）。仍然 return true——绝不
                     * 翻译、绝不 loadUrl，遵守 v2.19.7 的教训。 */
                    if (u.startsWith("pinduoduo://") || u.startsWith("pddopen://")
                            || u.startsWith("pinduoduo.yangkeduo://")) {
                        kdSchemeUnstick = true;
                        /* v2.20.4：真机登录页只有「打开拼多多APP」和「手机登录」两个按钮
                         * （扫码入口受灰度控制，该账号没开）。那个红按钮发的是
                         * pinduoduo:// deeplink，我们一律 return true 拦掉，按钮就成了死按钮。
                         *
                         * 定向修：仅当当前停在登录/门户页时，把系统 Intent 交给 Android 去
                         * 唤起拼多多 App —— 用户在已登录的 App 里看身份码，零顶号、零循环。
                         * 身份码页自身的 tab deeplink（如 tab=ACCOUNT）仍走下面的旧逻辑，
                         * 只拦不跳，避免 v2.19.4/6 的 loadUrl 重载死循环。
                         *
                         * 注意：startActivity 是外部跳转，不会重载我们的 WebView，所以
                         * 不存在「翻译 deeplink 再 loadUrl」那种自循环。 */
                        String cur = "";
                        try { cur = v.getUrl() == null ? "" : v.getUrl(); } catch (Throwable ignored) {}
                        boolean fromLogin = cur.contains("/login") || cur.contains("native_login")
                                || cur.contains("portal") || cur.contains("psnl_verification");
                        if (fromLogin) {
                            try {
                                android.content.Intent hi = new android.content.Intent(
                                        android.content.Intent.ACTION_VIEW, android.net.Uri.parse(u));
                                hi.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
                                startActivity(hi);
                                return true;
                            } catch (Throwable ignored) {
                                /* 没装拼多多 / 无 handler：落回下面的自救逻辑 */
                            }
                        }
                        v.evaluateJavascript(
                                "try{window.__KD_UNSTICK&&window.__KD_UNSTICK()}catch(e){}", null);
                    }
                    return true;
                }
                if (allowedPage(u)) return false;
                toastToUser("这个地址不属于当前服务，已停止跳转");
                return true;
            }

            @Override
            public void onPageFinished(WebView v, String u) {
                if (paused || !allowedPage(u) || !u.equals(v.getUrl())) return;
                /* 先纠正桌面版页面的宽度，再判登录。
                 * 青果登录页 760px 宽的表单在 412px 视口里被推到屏幕外，
                 * 用户看不到账号密码框（详见 FIT_JS 注释）。
                 * 走 evaluateJavascript 而不是注入 <meta>：页面已经加载完，
                 * 改 meta 不会重排，改 zoom 才会立刻生效。 */
                try {
                    v.evaluateJavascript(FIT_JS, null);
                } catch (Throwable ignored) {
                }
                /* v2.19.0：快递身份码——每次页面加载完注入只读采集脚本。
                 * 脚本自带 window.__KDCOL 守卫，同一文档重复注入无副作用；
                 * 换页（登录跳转）后是新文档，需要重新注入。 */
                if (kdMode != null) {
                    try {
                        v.evaluateJavascript(kdInjectJs(kdMode), null);
                    } catch (Throwable ignored) {
                    }
                }
                if (detectLogin && isLoggedInUrl(u)) {
                    loginHintsHit(u);
                }
            }

            /* ===== v2.18.0：把「白屏」换成看得懂的话 =====
             *
             * 之前这里没有 onReceivedError / onReceivedHttpError，任何 404、
             * 证书失败、连接被重置都终止在 WebView 内部 —— 用户看到的就是纯白，
             * 也就是「教务登录点进去是空白」这个报障的直接成因。
             *
             * 2026-12-07 实测的两种情况：
             *   · 旧域 qgjw.xxmu.edu.cn：vhost 已被学校摘掉，TCP 直接断；
             *   · 新域 qgjw.hamu.edu.cn：Tomcat 9.0.117 起来了但 webapps 是空的，
             *     任何路径都回 404 + 545B 的「HTTP状态 404 - 未找到」。
             * 两者都不该让用户对着空白页猜。
             *
             * 只对教务域（qgjw.*）生效：别的站点（学习通、知到、雨课堂）
             * 有自己的错误处理，不要在这里替它们做主。
             */
            @Override
            public void onPageStarted(WebView v, String u, android.graphics.Bitmap fav) {
                navSeq++;
                verifyFail = 0;
                verifying = false;
                lastCap = null;
                if (!allowedPage(u)) { if (!downShown) v.stopLoading(); return; }
                downShown = false;
                /* v2.19.7：记下每次页面加载的地址，回传给前端做「循环序列」诊断。
                 * 只留最近 8 条、每条 90 字，避免回传体太大。 */
                if (kdMode != null) {
                    try {
                        String s = u.length() > 90 ? u.substring(0, 90) : u;
                        kdNavLog = kdNavLog.length() == 0 ? s : (kdNavLog + " → " + s);
                        int guard = 0;
                        while (kdNavLog.length() > 700 && guard++ < 20) {
                            int cut = kdNavLog.indexOf(" → ");
                            if (cut < 0) { kdNavLog = kdNavLog.substring(kdNavLog.length() - 700); break; }
                            kdNavLog = kdNavLog.substring(cut + 3);
                        }
                    } catch (Throwable ignored) {}
                }
            }

            @Override
            public void onReceivedError(WebView v, int code, String desc, String failingUrl) {
                if (!isKbHost(failingUrl)) return;
                showDownPage(v, desc == null ? ("错误码 " + code) : desc);
            }

            @Override
            public void onReceivedError(WebView v, android.webkit.WebResourceRequest req,
                    android.webkit.WebResourceError err) {
                try {
                    if (req == null || !req.isForMainFrame()) return;
                    if (!isKbHost(req.getUrl() == null ? null : req.getUrl().toString())) return;
                    /* 只关心「这台服务器上没有这个站点」类的错误。
                     * 用户主动取消加载（ERROR_UNKNOWN 之外的 -10）不该弹提示。 */
                    int ec = -1;
                    try { ec = err.getErrorCode(); } catch (Throwable ignored) {}
                    if (ec == ERROR_UNSUPPORTED_SCHEME || ec == ERROR_FILE_NOT_FOUND) return;
                } catch (Throwable ignored) {
                }
                showDownPage(v, err == null ? "" : String.valueOf(err.getDescription()));
            }

            @Override
            public void onReceivedHttpError(WebView v, android.webkit.WebResourceRequest req,
                    android.webkit.WebResourceResponse res) {
                try {
                    if (req == null || !req.isForMainFrame()) return;
                    if (!isKbHost(req.getUrl() == null ? null : req.getUrl().toString())) return;
                    int s = res == null ? 0 : res.getStatusCode();
                    /* 500/502/503 = 反代后面没应用；404 = 路径不存在（教务整站没部署
                     * 时任意路径都是 404）。其余（401/403）交给页面自己处理。 */
                    if (s == 404 || s == 500 || s == 502 || s == 503) {
                        showDownPage(v, "HTTP " + s);
                    }
                } catch (Throwable ignored) {
                }
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            /* v2.21.4：拼多多 QQ 授权页会 alert 一个
             * "mtt:[account,getLoginInfo,...]" —— 那是 QQ 浏览器 App 才有的免密
             * 登录能力，我们不是真 QQ 浏览器、没有 mtt 接口，系统 alert 对话框
             * 会把登录页整个挡住。直接吞掉（确认），让页面继续走账号密码表单。
             * 只对拼多多形态吞；其它页面（教务等）保留原生 alert，免得漏掉提示。 */
            @Override
            public boolean onJsAlert(WebView view, String url, String message,
                                     final android.webkit.JsResult result) {
                if (kdMode != null) {
                    try { result.confirm(); } catch (Throwable ignored) {}
                    return true;
                }
                return super.onJsAlert(view, url, message, result);
            }
            /* v2.22.2：v2.21.4 只吞了 onJsAlert（单按钮），漏了 onJsConfirm（两按钮）。
             * 真机截图实证：拼多多 QQ 登录页 alert 的是 mtt:[account,getLoginInfo,...]，
             * 走的是 confirm（取消/确定），系统弹窗把整个登录挡住——点哪个都走不下去。
             * 这里把 kdMode 下 mtt 开头的 confirm 直接 confirm 掉，登录页才能继续。 */
            @Override
            public boolean onJsConfirm(WebView view, String url, String message,
                                       final android.webkit.JsResult result) {
                if (kdMode != null && message != null && message.indexOf("mtt:") >= 0) {
                    try { result.confirm(); } catch (Throwable ignored) {}
                    return true;
                }
                return super.onJsConfirm(view, url, message, result);
            }
            /* v1.1.72：把「新窗口」接回同一个 WebView。
             *
             * 五轮真机的共同症结在这里：青果「考试安排表」按「检索」之后，
             * 结果是用 window.open / target=_blank 弹出来的。WebView 默认
             * supportMultipleWindows=true，而我们没覆写 onCreateWindow，
             * 于是每个新窗口都成了一个没内容的 about:blank —— 这正好对上
             * m02177 诊断里的「#1 about:blank 0字/0表」，也解释了为什么
             * 人明明看到表了、程序按「完成」却只读到门户框架页。
             *
             * 做法：临时开一个 WebView 接住这个窗口，它的首个真实地址一到，
             * 立刻交给主 WebView 加载，然后销毁临时的那个。用户看起来就是
             * 检索结果直接在眼前展开，按「完成」时读到的就是这张表。 */
            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog,
                    boolean isUserGesture, android.os.Message resultMsg) {
                try {
                    if (resultMsg == null || !(resultMsg.obj instanceof WebView.WebViewTransport)) {
                        return false;
                    }
                    final WebView tmp = new WebView(WebActivity.this);
                    WebSettings ts = tmp.getSettings();
                    ts.setJavaScriptEnabled(true);
                    ts.setDomStorageEnabled(true);
                    ts.setLoadWithOverviewMode(true);
                    ts.setUseWideViewPort(true);
                    tmp.setWebViewClient(new WebViewClient() {
                        private void take(String u) {
                            if (u == null || u.length() < 8 || u.startsWith("about:")) return;
                            /* v2.19.7：快递模式下，如果新窗口要加载的地址和当前页是同一页，
                             * 就不要再去 loadUrl —— 那等于整页重载一次，页面重新判登录、
                             * 重新弹绑定手机号，看起来就是「三个界面反复循环跳」。 */
                            if (kdMode != null) {
                                String cur = "";
                                try { cur = web == null ? "" : web.getUrl(); } catch (Throwable ignored) {}
                                if (cur != null && kdNormUrl(cur).equals(kdNormUrl(u))) {
                                    try { tmp.stopLoading(); } catch (Throwable ignored) {}
                                    try { tmp.destroy(); } catch (Throwable ignored) {}
                                    return;
                                }
                            }
                            try { tmp.stopLoading(); } catch (Throwable ignored) {}
                            try { tmp.destroy(); } catch (Throwable ignored) {}
                            if (web != null && allowedPage(u)) web.loadUrl(u);
                        }
                        @Override
                        public boolean shouldOverrideUrlLoading(WebView v, String u) {
                            take(u);
                            return true;
                        }
                        @Override
                        public void onPageStarted(WebView v, String u, android.graphics.Bitmap f) {
                            take(u);
                        }
                    });
                    WebView.WebViewTransport t = (WebView.WebViewTransport) resultMsg.obj;
                    t.setWebView(tmp);
                    resultMsg.sendToTarget();
                    return true;
                } catch (Throwable e) {
                    return false;
                }
            }

            @Override
            public void onProgressChanged(WebView v, int p) {
                if (bar == null) return;
                if (p >= 100) bar.setVisibility(View.GONE);
                else { bar.setVisibility(View.VISIBLE); bar.setProgress(p); }
            }
        });
        /* v1.1.71 双探 B：钩住「导出 / 打印」触发的下载——这类按钮最像课表的
         * *_excel*.jsp?params= 报表地址，是全自动重放最稳的一路。
         * 只记 URL，不真正下载文件（不落盘、不打断用户操作）。 */
        web.setDownloadListener(new android.webkit.DownloadListener() {
            public void onDownloadStart(String u, String userAgent,
                    String contentDisposition, String mimetype, long contentLength) {
                if (probe) { recordProbe(u, "GET", "download"); return; }
                if (OriginPolicy.origin(u).isEmpty()) { toastToUser("请在原网站打开此下载"); return; }
                new android.app.AlertDialog.Builder(WebActivity.this).setMessage("用浏览器下载这个文件？可能需要重新登录。")
                        .setNegativeButton("取消", null).setPositiveButton("打开浏览器", new android.content.DialogInterface.OnClickListener() { public void onClick(android.content.DialogInterface d, int w) {
                            try { startActivity(new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(u))); }
                            catch (Exception e) { toastToUser("没有可用的浏览器"); }
                        } }).show();
            }
        });

        root.addView(web, new LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);

        try {
            getWindow().setSoftInputMode(
                    android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
                            | android.view.WindowManager.LayoutParams.SOFT_INPUT_STATE_UNSPECIFIED);
            getWindow().clearFlags(
                    android.view.WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM);
        } catch (Throwable ignored) {
        }

        if (!allowedPage(url)) { toastToUser("当前服务不支持这个地址"); finishWithResult(false); return; }
        web.loadUrl(url);
    }

    // ------------------------------------------------------------ 抓取态

    /**
     * 每 800ms 读一次页面态。
     *
     * 为什么要轮询而不是只听 onPageFinished：
     *   胖乖生活是 hash 路由（#/pages/waterMachine/...），用户点进机器详情时
     *   地址栏变但页面不重载，onPageFinished 不会再次触发。轮询是唯一稳的方式。
     *   同时登录成功后 token 落在 localStorage，也只能这么读。
     */
    private void startCapturePolling() {
        poller = new Handler(Looper.getMainLooper());
        pollTask = new Runnable() {
            public void run() {
                readPageState(false);
                if (poller != null) poller.postDelayed(this, 800);
            }
        };
        poller.postDelayed(pollTask, 1200);
    }

    private void readPageState(final boolean finishAfter) {
        if (web == null) {
            if (finishAfter) finishWithResult(false);
            return;
        }
        grabAccount(finishAfter);
    }

    /**
     * 先读页面态，再读账号框。
     *
     * 分两次 evaluateJavascript 而不是一条：CAPTURE_JS 的返回值要整体当
     * JSON 字符串转给上层，往里塞字段会牵连上层解析；账号只要一个裸值。
     */
    private void grabAccount(final boolean finishAfter) {
        final int seq = navSeq;
        if (stale(seq)) return;
        if (kdMode != null) { grabKd(finishAfter); return; }
        if (find) { grabFind(finishAfter); return; }
        try {
            web.evaluateJavascript(CAPTURE_JS, new ValueCallback<String>() {
                public void onReceiveValue(String v) {
                    if (stale(seq)) return;
                    if (v != null && v.length() > 4 && !"null".equals(v)) lastCap = v;
                    afterRead(finishAfter);
                }
            });
        } catch (Throwable ignored) {
            if (finishAfter) completeCapture();
        }
    }

    /** v1.1.68：找考试安排模式的一轮读取。
     *  FIND_JS 返回对象，evaluateJavascript 直接给 JSON 文本，存进 lastCap，
     *  由 completeCapture 原样放进 EXTRA_RESULT；不走账号框、不按 machineId 自动收工。 */
    private void grabFind(final boolean finishAfter) {
        final int seq = navSeq;
        if (web == null) { if (finishAfter) completeCapture(); return; }
        try {
            web.evaluateJavascript(FIND_JS, new ValueCallback<String>() {
                public void onReceiveValue(String v) {
                    if (stale(seq)) return;
                    if (v != null && v.length() > 4 && !"null".equals(v)) lastCap = v;
                    if (finishAfter) completeCapture();
                }
            });
        } catch (Throwable e) {
            if (finishAfter) completeCapture();
        }
    }

    /** v2.19.0：快递身份码模式的一轮读取——读采集脚本写好的 window.__KD_RESULT。
     *  与 FIND_JS 同构：evaluateJavascript 直接给 JSON 文本，存进 lastCap，
     *  由 completeCapture 原样放进 EXTRA_RESULT；异常时用 {"ok":false,...} 兜底，
     *  前端能明确提示「没读到」，不会静默拿到 null。 */
    /* v2.21.0：拦截拼多多官方 _app bundle，在其前面拼上同源代理脚本后返回。
     * 只处理官方公开 CDN 的 GET _app-<hash>.js；下载失败/类型不对返回 null 放行原请求。
     * 脚本内容懒加载一次（从 assets/pdd-same-origin.js），内存缓存。 */
    private android.webkit.WebResourceResponse kdPatchPddAppBundle(String address) {
        try {
            if (address == null || address.length() > 2048) return null;
            android.net.Uri u = android.net.Uri.parse(address);
            if (!"https".equalsIgnoreCase(u.getScheme())) return null;
            if (!"pfile.pddpic.com".equalsIgnoreCase(u.getHost())) return null;
            String path = u.getPath();
            if (path == null || !path.matches("/mdkd/mdkd/_next/static/chunks/pages/_app-[0-9a-f]+\\.js")) return null;
            if (kdPddSameOriginJs == null) {
                java.io.InputStream in = getAssets().open("pdd-same-origin.js");
                java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[8192]; int n;
                while ((n = in.read(buf)) != -1) bos.write(buf, 0, n);
                in.close();
                kdPddSameOriginJs = new String(bos.toByteArray(), "UTF-8");
            }
            java.net.HttpURLConnection conn = (java.net.HttpURLConnection) new java.net.URL(address).openConnection();
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(12000);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("Accept-Encoding", "gzip");
            if (conn.getResponseCode() != 200) { conn.disconnect(); return null; }
            String type = conn.getContentType();
            if (type == null || !(type.contains("javascript") || type.contains("ecmascript"))) {
                conn.disconnect(); return null;
            }
            java.io.InputStream raw = conn.getInputStream();
            if ("gzip".equalsIgnoreCase(conn.getContentEncoding())) raw = new java.util.zip.GZIPInputStream(raw);
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] b = new byte[8192]; int c;
            while ((c = raw.read(b)) != -1) {
                if (out.size() + c > 6 * 1024 * 1024) { raw.close(); conn.disconnect(); return null; }
                out.write(b, 0, c);
            }
            raw.close(); conn.disconnect();
            byte[] prefix = kdPddSameOriginJs.getBytes("UTF-8");
            byte[] body = out.toByteArray();
            byte[] merged = new byte[prefix.length + 1 + body.length];
            System.arraycopy(prefix, 0, merged, 0, prefix.length);
            merged[prefix.length] = '\n';
            System.arraycopy(body, 0, merged, prefix.length + 1, body.length);
            java.util.Map<String, String> headers = new java.util.HashMap<String, String>();
            headers.put("Cache-Control", "no-store");
            headers.put("Access-Control-Allow-Origin", "https://m.pinduoduo.net");
            return new android.webkit.WebResourceResponse("application/javascript", "UTF-8",
                    200, "OK", headers, new java.io.ByteArrayInputStream(merged));
        } catch (Throwable e) {
            return null;
        }
    }

    private void grabKd(final boolean finishAfter) {
        final int seq = navSeq;
        if (web == null) { if (finishAfter) completeCapture(); return; }
        /* v2.19.3：把被拦下的 deeplink 一起回传，供前端错误弹窗显示诊断 */
        final String blocked = (kdSchemeBlocked == null) ? "" : kdSchemeBlocked;
        /* v2.19.7：把页面加载轨迹一起回传，用来判「三个界面反复跳」是谁在跳 */
        final String nav = (kdNavLog == null) ? "" : kdNavLog;
        /* v2.20.0：拦到过「唤起 App」的 deeplink，说明页面卡过过渡层 */
        final boolean unstick = kdSchemeUnstick;
        try {
            web.evaluateJavascript(
                    "(function(){var o;try{o=window.__KD_RESULT?JSON.parse(JSON.stringify(window.__KD_RESULT)):{ok:false,err:'no result'};}catch(e){o={ok:false,err:String(e)};}"
                    + "var bl=" + org.json.JSONObject.quote(blocked) + ";if(bl)o.scheme_blocked=bl;"
                    + "var nv=" + org.json.JSONObject.quote(nav) + ";if(nv)o.nav=nv;"
                    + "if(" + (unstick ? "true" : "false") + ")o.app_wake=true;"
                    + "return JSON.stringify(o);})()",
                    new ValueCallback<String>() {
                        public void onReceiveValue(String v) {
                    if (stale(seq)) return;
                            /* v2.19.5：这里必须先 unquote。
                             * JS 返回的是 JSON.stringify(o) —— 一个字符串，
                             * 而 evaluateJavascript 会再把它当成字符串字面量
                             * JSON 编码一层，于是 v 是 "{\"ok\":true,...}"
                             * 这种带外层引号的形式。
                             * 若原样存进 lastCap，再经 notifyKdDone 的 quote
                             * 一层，前端 JSON.parse 得到的是「字符串」而不是
                             * 对象，r.ok / r.diag 全是 undefined —— 这就是
                             * v2.19.0~2.19.4 一直「没读到身份码」且诊断段全空
                             * 的真实原因。 */
                            String clean = unquote(v);
                            if (clean != null && clean.length() > 4 && !"null".equals(clean)) lastCap = clean;
                            /* v2.19.2：读到身份码（ok:true）就自动收工，用户不用再点
                             * 右上角「完成」。evaluateJavascript 的对象返回值可能是
                             * 裸 JSON，也可能是带外层引号的字符串字面量，两种都试。 */
                            boolean ok = false;
                            try {
                                org.json.JSONObject o = null;
                                try { o = new org.json.JSONObject(v); } catch (Throwable t) { o = null; }
                                if (o == null) o = new org.json.JSONObject(unquote(v));
                                ok = o.optBoolean("ok", false);
                            } catch (Throwable ignored) {
                            }
                            if (finishAfter || ok) completeCapture();
                        }
                    });
        } catch (Throwable e) {
            if (finishAfter) completeCapture();
        }
    }

    /** 一轮读完之后：要么收工，要么判断是否该自动收工 */
    private void afterRead(boolean finishAfter) {
        if (finishAfter) { completeCapture(); return; }
        if (!capture) return;
        if (lastCap != null && lastCap.indexOf("machineId") >= 0
                && lastCap.indexOf("\"t\":\"\"") < 0) {
            // 已进入机器页且拿到 token：直接收工，用户不用再点
            completeCapture();
        }
    }

    private void finishWithCapture() {
        // 先同步取一次最新状态，再返回；取不到就直接交回上一次的
        if (web == null) { completeCapture(); return; }
        readPageState(true);
        // readPageState(true) 的回调里会 completeCapture()，这里不重复 finish
    }

    /** v1.1.71：把一条候选请求记进 probes（去重、限量、滤掉明显静态资源）。
     *  注意别用 low.indexOf(".js") 过滤脚本——".jsp" 会被它误伤。 */
    private void recordProbe(String url, String method, String kind) {
        if (!probe || url == null) return;
        String u = url.trim();
        if (u.length() < 8 || u.length() > 2000) return;
        String low = u.toLowerCase();
        if (u.startsWith("about:") || u.startsWith("data:")
                || low.indexOf(".css") >= 0 || low.indexOf(".png") >= 0
                || low.indexOf(".jpg") >= 0 || low.indexOf(".gif") >= 0
                || low.indexOf(".woff") >= 0 || low.indexOf(".ico") >= 0
                || low.indexOf(".svg") >= 0) return;
        try {
            org.json.JSONObject o = new org.json.JSONObject();
            o.put("url", u);
            o.put("method", method == null ? "GET" : method);
            o.put("kind", kind == null ? "request" : kind);
            String s = o.toString();
            synchronized (probes) {
                for (int i = 0; i < probes.size(); i++) {
                    if (probes.get(i).equals(s)) return;
                }
                if (probes.size() < 80) probes.add(s);
            }
        } catch (Throwable ignored) {}
    }

    private void completeCapture() {
        if (finishedOk) return;
        finishedOk = true;
        try {
            Intent r = new Intent();
            String payload = (lastCap == null) ? "null" : lastCap;
            if (probe) {
                try {
                    org.json.JSONObject o = null;
                    try { o = new org.json.JSONObject(payload); } catch (Throwable ignored) {}
                    if (o == null) o = new org.json.JSONObject();
                    org.json.JSONArray arr = new org.json.JSONArray();
                    synchronized (probes) {
                        for (int i = 0; i < probes.size(); i++) {
                            try { arr.put(new org.json.JSONObject(probes.get(i))); }
                            catch (Throwable ignored) {}
                        }
                    }
                    o.put("probes", arr);
                    o.put("probe", true);
                    payload = o.toString();
                } catch (Throwable ignored) {}
            }
            int bytes = payload.getBytes(java.nio.charset.StandardCharsets.UTF_8).length;
            if (bytes > 512 * 1024 || payload.length() > 240 * 1024) {
                payload = new org.json.JSONObject().put("truncated", true).put("bytes", bytes)
                        .put("probeCount", probes.size()).put("error", "内容太大，请缩小查询范围").toString();
            }
            r.putExtra(EXTRA_RESULT, payload);
            setResult(RESULT_OK, r);
        } catch (Throwable ignored) {
        }
        finish();
    }

    /* ==================== 登录结果的真校验（v1.1.90） ====================
     *
     * 修的是「学号填了、密码没填，也报登录成功」。
     *
     * 老判据只看 URL 字符串（见 isLoggedInUrl）：青果在账号框填完、密码还没进门
     * 时地址栏就已经变了，靠 URL 猜必然误判；顶栏「完成」更直接无条件
     * setResult(RESULT_OK)。上层把假登录当真登录，把从未验证过的学号写进
     * pref 的 xxmu_verified，下一次抓课表被青果弹回 login.action ——
     * 用户看到的是「登录已失效，请重新登录」，一件 5 秒能说清的事被拖成连环故障。
     *
     * 现在的判据：拿 CookieManager 里的票，**真的去请求一个必须登录才看得到的
     * 页面**，四条全过才算成功：
     *   ① HTTP 200
     *   ② 正文去掉空白后 >= 40 字节（只挡空响应，别拿长度当判据：真登录的 frameset 可能不到 60 字节）
     *   ③ 不含「凭证已失效」「请重新登录」（UTF-8 与 GBK 两种字节位都查）
     *   ④ 不含 CAS 登录表单独有的 id="dosub" / name="randnumber" / id="username"
     *
     * 为什么不看 status code：未登录时青果对 /frame/* 一律回 200，只是正文换成
     * 那段 alert 脚本，状态码毫无区分度（2026-11-14 实测五次探针全 200/547B）。
     *
     * 探测地址默认按域名推导；未知站点保持旧行为，不做真校验 —— 宁可漏判也不
     * 把没问题的站点卡住。
     */

    private static String originOf(String u) {
        if (u == null) return null;
        try {
            java.net.URL x = new java.net.URL(u);
            int p = x.getPort();
            String port = (p > 0 && p != 80 && p != 443) ? (":" + p) : "";
            return x.getProtocol() + "://" + x.getHost() + port + "/";
        } catch (Throwable e) {
            return null;
        }
    }

    /** 探测地址：显式传了就用传的，否则按域名推导，推不出来返回空串（=不校验） */
    private String resolveVerifyUrl(String pageUrl) {
        if (verifyUrl != null) return verifyUrl;
        if (pageUrl == null) return "";
        String low = pageUrl.toLowerCase();
        /* v2.18.0：学校更名河南医药大学后教务域名换成 qgjw.hamu.edu.cn
         * （旧域 xxmu.edu.cn 过渡到 2026-12-31 后停止解析）。新旧域都认，
         * 因为老用户手机上可能存着旧域的 Cookie 与登录页历史。 */
        if (OriginPolicy.domain(low, "qgjw.hamu.edu.cn") || OriginPolicy.domain(low, "qgjw.xxmu.edu.cn")) {
            return OriginPolicy.origin(pageUrl) + "/frame/homes.action";
        }
        /* v2.22.4：学习通必须真校验。
         * 原来这里不认 chaoxing 域 → 返回空 → verifyLogin 走「未知站点」分支直接
         * finishWithResult(true)，等于**根本没验证就判成功**；而 OK_HINTS 里又带了
         * 登录页自己的域 i.chaoxing.com，页面一加载就误命中 → 立刻「登录成功」弹回。
         * 用户看到的就是「明明登了，同步却报登录失效」——「有的人登录不上去」的根因。
         * 改成：用 mooc1 的个人空间页做真探针，只有带着有效 Cookie 才回业务内容。 */
        if (OriginPolicy.domain(pageUrl, "chaoxing.com")) {
            return "https://mooc1.chaoxing.com/visit/interaction";
        }
        if (OriginPolicy.domain(initialUrl, "yuketang.cn")) {
            return OriginPolicy.origin(initialUrl) + "/api/v3/user/basic-info";
        }
        return "";
    }

    private static Verdict judgeYuketang(String raw) {
        try {
            if (raw.startsWith("200|")) {
                org.json.JSONObject response = new org.json.JSONObject(Http.text(raw));
                String code = response.optString("errcode", response.optString("code"));
                org.json.JSONObject data = response.optJSONObject("data");
                String error = LoginJudge.probe(code, data != null, Boolean.TRUE.equals(response.opt("success")),false);
                return new Verdict(error.isEmpty(),error);
            }
        } catch (Exception invalid) { /* 登录页或异常响应不能证明登录成功 */ }
        return new Verdict(false, LoginJudge.probe("",false,false,raw==null || raw.startsWith("ERR:")));
    }

    /** v2.18.0：这个地址是不是教务域（新旧都算）。只有教务域的错误才由我们接管。 */
    private static boolean isKbHost(String u) {
        if (u == null) return false;
        String low = u.toLowerCase();
        return OriginPolicy.domain(low, "qgjw.hamu.edu.cn") || OriginPolicy.domain(low, "qgjw.xxmu.edu.cn");
    }

    /**
     * v2.18.0：把「教务打不开」渲染成一句人话，而不是留一片白。
     *
     * 为什么要在 Java 侧做：教务整站不可用时服务器回的是 Tomcat 自己的
     * 404 默认页（545 字节、白底黑字、只有一行「HTTP状态 404 - 未找到」），
     * 用户看不出这和「网络没通」有什么区别，更不知道要等学校修。
     *
     * 判据与前端 sync.js / free.js / gradepull.js 的 sysDown 一致：
     * 只认「404 + Tomcat 默认页」「500/502/503」「TCP 层直接断」，
     * 不碰教务自己回的 404（那种正文是青果页面，不含 Tomcat 字样）。
     */
    private void showDownPage(WebView v, String why) {
        if (v == null || downShown) return;
        downShown = true;
        String tip = (why == null || why.length() == 0) ? "" : why;
        String html =
            "<!doctype html><html lang=\"zh\"><head><meta charset=\"utf-8\">"
            + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
            + "<style>"
            + "body{margin:0;padding:28px 22px;font-family:-apple-system,'PingFang SC',sans-serif;"
            + "background:#faf9f7;color:#2b2b2b;line-height:1.7;font-size:15px}"
            + "h1{font-size:19px;margin:0 0 14px;font-weight:600}"
            + "p{margin:0 0 12px}"
            + ".box{background:#fff;border:1px solid #e8e4dc;border-radius:14px;padding:18px 16px}"
            + ".why{color:#8a8a8a;font-size:13px;margin-top:16px;word-break:break-all}"
            + ".k{color:#b0562a}"
            + "</style></head><body>"
            + "<div class=\"box\">"
            + "<h1>教务系统暂时打不开</h1>"
            + "<p>暂时没能打开教务系统，请检查网络，稍后再试。</p>"
            + "<p>着急的话：连校园网 / 用电脑浏览器再试，或直接问教务处。</p>"
            + (tip.length() > 0 ? ("<p class=\"why\">技术信息："
                + tip.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;") + "</p>") : "")
            + "</div></body></html>";
        try {
            v.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
        } catch (Throwable ignored) {
        }
    }

    private static class Verdict {
        final boolean ok;
        final String why;

        Verdict(boolean o, String w) {
            ok = o;
            why = w;
        }
    }

    /**
     * 正文里找中文特征词。
     *
     * Http 把响应体按 ISO-8859-1 原样搬过来（每个 char = 一个字节位），所以在
     * Java 侧不能直接 indexOf 中文字面量 —— 得把特征词按 UTF-8 / GBK 各编一次
     * 再转成字节位形态去匹配。只编一次是错的：课表正文是 GBK、凭证失效提示是
     * UTF-8，同一台服务器两种编码都会出现（2026-11-14 实测该 alert 脚本是 UTF-8）。
     */
    private static boolean bodyHas(String body, String word) {
        if (body == null || body.length() == 0 || word == null || word.length() == 0) return false;
        try {
            if (body.indexOf(new String(word.getBytes("UTF-8"), "ISO-8859-1")) >= 0) return true;
        } catch (Throwable ignored) {
        }
        try {
            return body.indexOf(new String(word.getBytes("GBK"), "ISO-8859-1")) >= 0;
        } catch (Throwable ignored) {
            return false;
        }
    }

    /** v2.22.4：学习通登录判定（raw 是 "code|body"）。
     *
     * 学习通探针用 mooc1.chaoxing.com/visit/interaction：
     *   - 未登录：服务端 302 到 passport2（Http 跟随后正文里会带 passport2 或登录表单），
     *     或直接回「用户登录 / 密码」；
     *   - 已登录：回个人空间页（含「我的课程」「课程」等），HTTP 200。
     * 判据要窄，宁可保守判「未登录」让人再登一次，也不要误判成功——误判的代价是
     * 用户以为登上了、同步却一直报登录失效，比明确报错难查得多。 */
    private static Verdict judgeChaoxing(String raw) {
        if (raw == null || raw.length() == 0) {
            return new Verdict(false, "学习通校验没有响应，请再试一次");
        }
        if (raw.startsWith("ERR:")) {
            return new Verdict(false, "学习通校验失败（网络异常），请再试一次");
        }
        int p = raw.indexOf('|');
        if (p < 0) {
            return new Verdict(false, "学习通校验失败（响应异常），请再试一次");
        }
        int code = 0;
        try { code = Integer.parseInt(raw.substring(0, p).trim()); } catch (Throwable ignored) {}
        String body = raw.substring(p + 1);
        if (code != 200) {
            return new Verdict(false, "学习通还没登录成功（HTTP " + code + "），请重新登录");
        }
        if (bodyHas(body, "passport2.chaoxing.com") || bodyHas(body, "用户登录")) {
            return new Verdict(false, "学习通还没登录成功：账号密码或验证码没填完");
        }
        if (bodyHas(body, "我的课程") || bodyHas(body, "课程列表")
                || bodyHas(body, "个人空间") || bodyHas(body, "退出")) {
            return new Verdict(true, "");
        }
        return new Verdict(false, "还没有确认学习通登录状态");
    }

    /** raw 是 Http.request 的返回值 "code|body" */
    private static Verdict judgeLogin(String raw) {
        if (raw == null || raw.length() == 0) {
            return new Verdict(false, "登录校验没有响应，请再试一次");
        }
        if (raw.startsWith("ERR:")) {
            return new Verdict(false, "登录校验失败（网络异常），请再试一次");
        }
        int p = raw.indexOf('|');
        if (p < 0) {
            return new Verdict(false, "登录校验失败（响应异常），请再试一次");
        }
        int code = 0;
        try {
            code = Integer.parseInt(raw.substring(0, p).trim());
        } catch (Throwable ignored) {
        }
        String body = raw.substring(p + 1);
        if (code != 200) {
            return new Verdict(false, "登录校验失败（HTTP " + code + "），请重新登录");
        }
        if (bodyHas(body, "凭证已失效") || bodyHas(body, "请重新登录")) {
            return new Verdict(false, "还没登录成功：密码或验证码没填完");
        }
        /* 失效锚点只认「青果自己的登录表单」和「那段跳转脚本」，两条都要窄。
         *
         * 别用 login.action：登录成功后的业务页里登出链接也指向它。
         * 别用裸 frmbody：那是青果框架里到处都在的全局 frame 变量，登录后的
         * 页面同样会引用它，拿它当锚点会把真登录判成没登录。
         * 这里只认三样：① CAS 登录表单独有的 id="dosub" / name="randnumber" /
         * id="username"（2026-11-14 实测登录页 35287 字节里三者齐全）；
         * ② 那段「alert(...) 然后 location.href='/'」的失效跳转脚本，且整页极短
         * （实测 547 字节；正常业务页不可能这么小）。 */
        if (body.indexOf("id=\"dosub\"") >= 0
                || body.indexOf("name=\"randnumber\"") >= 0
                || body.indexOf("id=\"username\"") >= 0) {
            return new Verdict(false, "还没登录成功：密码或验证码没填完");
        }
        if (body.length() < 1000 && body.indexOf("location.href") >= 0) {
            return new Verdict(false, "还没登录成功：密码或验证码没填完");
        }
        if (!body.toLowerCase(java.util.Locale.ROOT).contains("<frameset") && !bodyHas(body, "退出")
                && !bodyHas(body, "我的课表") && !bodyHas(body, "学号")) {
            return new Verdict(false, "还没登录成功：拿到的不是登录后的页面");
        }
        return new Verdict(true, "");
    }

    /**
     * 带 Cookie 真探一次，再决定要不要交回 RESULT_OK。
     *
     * @param manual 用户点的「完成」= true（失败会 toast 告诉他为什么）；
     *               页面自己跳转触发 = false（失败就静默，别在登录过程中反复弹）
     */
    private void verifyLogin(final String pageUrl, final boolean manual) {
        final int seq = navSeq;
        if (stale(seq)) return;
        final String vu = resolveVerifyUrl(pageUrl);
        if (vu.length() == 0 || !allowedPage(vu)) {
            if (manual) finishWithResult(true);
            return;
        }
        if (verifying) return;
        long now = System.currentTimeMillis();
        // 自动触发（页面跳转连击）才节流；用户手点「完成」必须每次都真跑
        if (!manual && now - verifyAt < 2000) return;
        verifyAt = now;
        verifying = true;

        final String referer = originOf(vu);
        new Thread(new Runnable() {
            public void run() {
                String raw;
                try {
                    raw = Http.request(vu, "GET", null, null, referer, OriginPolicy.domain(vu,"yuketang.cn") ? "xtbz: ykt" : null, new Http.CookieProvider() { public String cookiesFor(String target) {
                        if (!OriginPolicy.origin(vu).equals(OriginPolicy.origin(target))) throw new SecurityException();
                        return CookieManager.getInstance().getCookie(target);
                    } }, 15000, new Http.Call());
                } catch (Throwable e) {
                    raw = "ERR:" + e.getClass().getSimpleName();
                }
                final Verdict v = OriginPolicy.domain(vu, "yuketang.cn") ? judgeYuketang(raw)
                        : OriginPolicy.domain(vu, "chaoxing.com")
                        ? judgeChaoxing(raw) : judgeLogin(raw);
                final String account = v.ok ? LoginJudge.account(Http.text(raw)) : "";
                runOnUiThread(new Runnable() {
                    public void run() {
                        if (stale(seq)) return;
                        verifying = false;
                        if (v.ok) {
                            verifyFail = 0;
                            CookieManager.getInstance().flush();
                            verified = true;
                            confirmedAccount = account;
                            finishWithResult(true);
                        } else {
                            // 只有用户手点的失败才计入「未核验返回」次数：
                            // 页面跳转触发的失败可能只是他还没打完密码
                            if (manual) {
                                verifyFail++;
                                toastToUser(v.why + "。再按一次「完成」返回后，请手动同步或重试");
                            }
                        }
                    }
                });
            }
        }, "xxmu-login-verify").start();
    }

    /** onPageFinished 命中 URL 判据之后的处理（抽出来，逻辑同 verifyLogin 的入口） */
    private void loginHintsHit(String u) {
        verifyLogin(u, false);
    }

    private void toastToUser(String msg) {
        try {
            Toast.makeText(this, msg, Toast.LENGTH_LONG).show();
        } catch (Throwable ignored) {
        }
    }

    /**
     * 登录成功的判定。
     *
     * 默认是教务的规则：已离开 cas 登录页且进了 frame/student 业务页。
     * 学习通传进来自己的规则（离开 passport 且进了 mooc 业务页），
     * 因为两套系统的路径毫无共同点，写死一套必然误判。
     */
    private boolean isLoggedInUrl(String u) {
        if (u == null) return false;
        if (badHints != null && badHints.length() > 0) {
            for (String h : badHints.split("\\|\\|")) {
                if (h.length() > 0 && u.contains(h)) return false;
            }
        } else if (u.contains("/cas/")) {
            return false;
        }
        if (okHints != null && okHints.length() > 0) {
            for (String h : okHints.split("\\|\\|")) {
                if (h.length() > 0 && u.contains(h)) return true;
            }
            return false;
        }
        return u.contains("/frame/") || u.contains("/student/") || u.contains("/jsxsd/");
    }

    private void finishWithResult(boolean ok) {
        if (finishedOk) return;
        finishedOk = true;
        Intent result = new Intent();
        if (loginMode) {
            result.putExtra(EXTRA_LOGIN_STATUS, LoginJudge.status(ok, verified, confirmedAccount));
            if (ok && verified) result.putExtra(EXTRA_ACCOUNT, confirmedAccount);
        }
        setResult(ok ? RESULT_OK : RESULT_CANCELED, result);
        finish();
    }

    @Override
    public boolean onKeyDown(int code, KeyEvent e) {
        if (code == KeyEvent.KEYCODE_BACK) {
            if (web != null && web.canGoBack()) {
                web.goBack();
                return true;
            }
            if (capture) finishWithCapture();
            else finishWithResult(false);
            return true;
        }
        return super.onKeyDown(code, e);
    }

    @Override
    protected void onPause() {
        paused = true;
        navSeq++;
        verifying = false;
        if (poller != null) poller.removeCallbacksAndMessages(null);
        if (web != null) web.onPause();
        super.onPause();
        CookieManager.getInstance().flush();
    }

    @Override protected void onResume() {
        super.onResume();
        paused = false;
        if (web == null || finishedOk) return;
        web.onResume();
        if (capture) startCapturePolling();
        if (loginMode && isLoggedInUrl(web.getUrl())) verifyLogin(web.getUrl(), false);
    }

    @Override
    protected void onDestroy() {
        try {
            if (poller != null && pollTask != null) poller.removeCallbacks(pollTask);
            poller = null;
            pollTask = null;
        } catch (Throwable ignored) {
        }
        try {
            if (web != null) {
                ViewGroup p = (ViewGroup) web.getParent();
                if (p != null) p.removeView(web);
                web.destroy();
                web = null;
            }
        } catch (Throwable ignored) {
        }
        super.onDestroy();
    }
}
