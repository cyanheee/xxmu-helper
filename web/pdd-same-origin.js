/* pdd-same-origin.js — v2.21.0 移植自 HandyCode(github.com/xianhe51920/handycode, MIT)
 *
 * 病根：拼多多身份码页的业务请求发往 https://api.pinduoduo.com/api/...，
 * 而页面本身在 https://m.pinduoduo.net —— 跨站访问导致 Cookie 因 SameSite/作用域
 * 被浏览器拒收，服务端判「未登录」，前端弹回登录页，无限循环。
 * 修法：本脚本在官方 _app bundle 执行前注入，把 XHR/fetch 的
 *   https://api.pinduoduo.com/api/xxx  →  https://m.pinduoduo.net/proxy/api/api/xxx
 * （/proxy/api/api/ 两个 api 是官方代理前缀 + 原 API 路径，故意保留）。
 * 不读 Cookie、不搬运 Token、不改请求头、不代发请求——认证仍由 WebView 官方处理。
 * 登录页/验证页不注入（只在 /mdkd/ 包页生效）。
 */
;(function () {
  'use strict';
  if (location.origin !== 'https://m.pinduoduo.net') return;
  if (!location.pathname.startsWith('/mdkd/')) return;
  if (window.__XXMU_PDD_SAME_ORIGIN) return;
  window.__XXMU_PDD_SAME_ORIGIN = true;

  function route(input) {
    try {
      var t = new URL(String(input), location.href);
      if (t.origin !== 'https://api.pinduoduo.com' || t.username || t.password
          || !t.pathname.startsWith('/api/')) return input;
      return location.origin + '/proxy/api' + t.pathname + t.search + t.hash;
    } catch (e) { return input; }
  }

  var op = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function () {
    var a = Array.prototype.slice.call(arguments);
    if (a.length > 1) a[1] = route(a[1]);
    return op.apply(this, a);
  };

  if (typeof window.fetch === 'function') {
    var of = window.fetch;
    window.fetch = function (input, init) {
      if (typeof Request !== 'undefined' && input instanceof Request) {
        var mapped = route(input.url);
        if (mapped !== input.url) input = new Request(mapped, input);
      } else input = route(input);
      return of.call(this, input, init);
    };
  }
})();
