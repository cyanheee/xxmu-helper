import { ERR, err } from '../core/result.js';

export const isErrString = raw => /^ERR:/i.test(raw);
const timeout = () => err(ERR.TIMEOUT, '网络超时');
const cancelled = () => err(ERR.CANCELLED, '请求已取消');
let serial = 0;

export function decodeBridgeBody(raw) {
  raw = String(raw ?? '');
  if (isErrString(raw)) {
    if (/cancelled|canceled/i.test(raw)) return cancelled();
    if (/ResponseTooLarge/i.test(raw)) return err('too_large','响应内容过大');
    if (/timeout|timed out|超时/i.test(raw)) return timeout();
    if (/auth|登录|401|403/i.test(raw)) return err(ERR.AUTH, '请重新登录');
    return err(ERR.NETWORK, '网络连接失败');
  }
  if (!/^\d{3}\|/.test(raw)) return err(ERR.STRUCTURE, '无法识别网络响应');
  const status = +raw.slice(0, 3);
  let body = raw.slice(4);
  if (!/[^\x00-\xff]/.test(body) && /[\x80-\xff]/.test(body)) {
    const bytes = Uint8Array.from(body, ch => ch.charCodeAt(0));
    for (const encoding of ['utf-8', 'gbk']) {
      try { body = new TextDecoder(encoding, { fatal: true }).decode(bytes); break; }
      catch { /* 不支持该编码时保留原文 */ }
    }
  }
  if (/滑块验证|安全验证|请输入验证码|<title>[^<]*captcha/i.test(body)) return err(ERR.CHALLENGE, '请在官方页面完成验证');
  if ([401,403].includes(status) || /<input[^>]+type=["']?password/i.test(body)) return err(ERR.AUTH, '请重新登录');
  if (status === 429) return err(ERR.RATE_LIMIT, '请求过于频繁');
  if (status === 408 || status === 504) return timeout();
  if (status < 200 || status >= 300) return err(status >= 500 ? ERR.NETWORK : ERR.REJECTED, `请求失败（${status}）`);
  return { ok: true, status, body };
}

export function createLimiter({ globalLimit = 4, perHostLimit = 2, maxQueue = 128 } = {}) {
  const queue = [], counts = new Map();
  let active = 0;
  function drain() {
    while (active < globalLimit) {
      const index = queue.findIndex(q => (counts.get(q.host) || 0) < perHostLimit);
      if (index < 0) break;
      const [{ host, fn, resolve, reject, signal, abort }] = queue.splice(index, 1);
      signal?.removeEventListener('abort',abort);
      active++;
      counts.set(host, (counts.get(host) || 0) + 1);
      Promise.resolve().then(()=>{if(signal?.aborted) throw cancelled(); return fn();}).then(resolve, reject).then(() => {
        active--;
        counts.set(host, counts.get(host) - 1);
        drain();
      });
    }
  }
  function run(host, fn, { priority = 0, auto = false, key, signal } = {}) {
    return new Promise((resolve, reject) => {
      if(signal?.aborted) return reject(cancelled());
      const abort=()=>{
        const i=queue.indexOf(task);
        if(i>=0){queue.splice(i,1);reject(cancelled());}
      };
      const task={host,fn,priority,auto,key,signal,abort,reject,resolve(value){
        signal?.removeEventListener('abort',abort); resolve(value);
      }};
      signal?.addEventListener('abort',abort,{once:true});
      const index = queue.findIndex(q => q.priority < priority);
      queue.splice(index < 0 ? queue.length : index, 0, task);
      drain();
      if (queue.length > maxQueue) queue.pop().resolve(err(ERR.RATE_LIMIT, '请求队列已满'));
    });
  }
  function cancel(match, reason = cancelled()) {
    for (let i = queue.length - 1; i >= 0; i--) if (match(queue[i])) queue.splice(i, 1)[0].resolve(reason);
  }
  return { run, cancel };
}

export function createNet({ bridge, clock = { nowMs: Date.now }, limiter = createLimiter(), onAuth, random = Math.random }) {
  const pending = new Map(), blocked = new Set();
  function handleHttpDone(key, raw) {
    const finish = pending.get(key);
    if (!finish) return false;
    pending.delete(key);
    finish(decodeBridgeBody(raw));
    return true;
  }
  function block(host, kind) {
    limiter.cancel(q => q.host === host && q.auto);
    if (!blocked.has(host)) {
      blocked.add(host);
      onAuth?.({ host, kind });
    }
  }
  async function attempt(url, o, host) {
    const key = `net${++serial}`;
    const left = o.deadline - clock.nowMs();
    if (left <= 0) return timeout();
    // 排队时间同样消耗整轮预算。
    const timer = setTimeout(() => {
      limiter.cancel(q => q.key === key, timeout());
      if (handleHttpDone(key, 'ERR:Timeout')) bridge.call('cancelHttp', key);
    }, left);
    const abort=()=>{
      if(handleHttpDone(key,'ERR:Cancelled')) bridge.call('cancelHttp',key);
    };
    const run = async () => {
      if(o.signal?.aborted)return cancelled();
      const remaining = o.deadline - clock.nowMs();
      if (remaining <= 0) return timeout();
      if (o.auto && blocked.has(host)) return cancelled();
      const result = await new Promise(resolve => {
        pending.set(key, resolve);
        o.signal?.addEventListener('abort',abort,{once:true});
        const args = [key, url, o.method, o.body || '', o.ct || '', o.headers || ''];
        try {
          o.onDispatch?.(key);
          const r = o.cookieUrl ? bridge.call('httpFetchCkAsync', ...args, o.cookieUrl, o.referer || '')
            : bridge.call('httpFetchAsync', ...args, o.multipart ? '1' : '0');
          if (!r.ok) handleHttpDone(key, 'ERR:Bridge');
        } catch { handleHttpDone(key, 'ERR:Bridge'); }
      });
      if (!o.signal?.aborted && [ERR.AUTH, ERR.CHALLENGE].includes(result.kind)) block(host, result.kind);
      return result;
    };
    try { return await (o.emergency ? run() : limiter.run(host,run,{ ...o, key })); }
    catch(e){ if(e.kind===ERR.CANCELLED)return e; throw e; }
    finally { clearTimeout(timer); o.signal?.removeEventListener('abort',abort); }
  }
  async function request(url, opts = {}) {
    let target;
    try {
      target = new URL(url);
      for (const value of [url, opts.cookieUrl, opts.referer].filter(Boolean)) {
        const u = new URL(value);
        if (u.protocol !== 'https:' || u.username || u.password || u.origin !== target.origin) throw Error();
      }
    } catch { return err(ERR.REJECTED, '请求地址或凭据来源不安全'); }
    const o = { ...opts, method: (opts.method || 'GET').toUpperCase(), deadline: opts.deadline ?? clock.nowMs() + (opts.timeoutMs ?? 20000) };
    const delays = ['GET','HEAD'].includes(o.method) && opts.retry !== false ? [1000,4000,15000] : [];
    for (let i = 0; ; i++) {
      const r = await attempt(target.href, o, target.hostname);
      if (i >= delays.length || ![ERR.NETWORK,ERR.TIMEOUT,ERR.RATE_LIMIT].includes(r.kind)) return r;
      const delay = delays[i] * (0.9 + random() * 0.2);
      if (clock.nowMs() + delay >= o.deadline) return r;
      if(o.signal?.aborted)return cancelled();
      await new Promise(resolve => {
        function finish(){ clearTimeout(timer);o.signal?.removeEventListener('abort',finish);resolve(); }
        const timer=setTimeout(finish,delay);
        o.signal?.addEventListener('abort',finish,{once:true});
      });
    }
  }
  function round(budgetMs = 60000, defaults = {}) {
    const deadline = clock.nowMs() + budgetMs;
    return { deadline, request: (url, opts) => request(url, { ...defaults, ...opts, deadline }) };
  }
  return { request, round, handleHttpDone, block, tracksDispatch:true, resume: host => blocked.delete(host) };
}
