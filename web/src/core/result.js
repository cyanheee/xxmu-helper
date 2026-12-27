/** 统一错误分类与结果对象（纯函数，无环境依赖） */
export const ERR = Object.freeze({
  NETWORK: 'network',
  TIMEOUT: 'timeout',
  AUTH: 'auth',
  CHALLENGE: 'challenge',
  RATE_LIMIT: 'rate_limit',
  STRUCTURE: 'structure',
  EMPTY: 'empty',
  DEGRADED: 'degraded',
  CANCELLED: 'cancelled',
  CORRUPT: 'corrupt',
  REJECTED: 'rejected',
  STALE: 'stale',
});

export function ok(value, meta = {}) {
  return { ok: true, value, meta };
}

export function err(kind, message, meta = {}) {
  return { ok: false, kind: kind || ERR.NETWORK, error: String(message || kind || 'error'), meta };
}

export function isOk(r) { return !!(r && r.ok === true); }

/** 根据 HTTP 状态码与响应文本特征分类（适配器与 Worker 共用口径） */
export function classifyHttp(status, bodyText = '') {
  const s = Number(status) || 0;
  const t = String(bodyText || '').slice(0, 8000);
  if (s === 401 || s === 403) return ERR.AUTH;
  if (s === 429) return ERR.RATE_LIMIT;
  if (s >= 500 || s === 0 || s < 200) return ERR.NETWORK;
  if (/passport|登录|统一身份认证|滑块验证|验证码|captcha|geetest/i.test(t) && !/<table|课表|作业|成绩/i.test(t)) return ERR.AUTH;
  return null;
}
