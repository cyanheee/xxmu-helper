"""教务同步只写用户私有目录，公开种子需显式指定并通过空值检查。"""
import sys, os, json, time, argparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import kingo, parse_kb, times as xtimes, normalize, paths

DATA = paths.PRIVATE
STATE = DATA/'captcha.json'
kingo.SESS = str(DATA/'session.json')
kingo.BASE = paths.env('XXMU_JW_BASE', 'https://qgjw.hamu.edu.cn').rstrip('/')
if not kingo.BASE.startswith('https://'):
    raise ValueError('教务地址必须使用 HTTPS')


def sync(user, pwd, captcha=None, write_public_seed=False):
    if captcha is None:
        _, img, state = kingo.login(user, pwd)
        DATA.mkdir(mode=0o700, exist_ok=True, parents=True)
        image = DATA/'captcha.jpg'
        image.write_bytes(img)
        STATE.write_text(json.dumps([(c.name, c.value, c.domain, c.path) for c in state[0]]), encoding='utf8')
        return {"need_captcha": True, "img": str(image)}

    import http.cookiejar
    cookies = json.loads(STATE.read_text(encoding='utf8'))
    cj = http.cookiejar.CookieJar()
    for n, v, d, p in cookies:
        cj.set_cookie(http.cookiejar.Cookie(0, n, v, None, False, d, True, False, p,
                                            True, False, None, True, None, None, {}))
    ck, _, _ = kingo.login(user, pwd, captcha=captcha, cookie_jar=cj)
    kingo.save_session(ck)
    html = kingo.fetch_schedule(ck, user, xn=paths.XN, xq=paths.XQ)
    if len(html) < 2000:
        raise RuntimeError("课表为空，可能学期参数不对或会话失效")

    cells = parse_kb.parse(html)
    # 前端只读 DATA.courses：这里必须补上扁平化课程表
    courses = normalize.normalize(cells)

    out = {"user": user, "synced_at": int(time.time()),
           "term": paths.TERM, "cells": cells, "courses": courses,
           "times": xtimes.TIMES,
           "count": sum(len(c["courses"]) for c in cells)}

    paths.store('schedule', out, write_public_seed)
    return out


def main():
    ap = argparse.ArgumentParser(description="青果课表同步")
    ap.add_argument("user", help="学号")
    ap.add_argument("pwd", help="密码")
    ap.add_argument("captcha", nargs="?", default=None, help="验证码；不给则只取图")
    ap.add_argument('--write-public-seed', action='store_true')
    a = ap.parse_args()

    print("[env]", paths.describe())
    r = sync(a.user, a.pwd, a.captcha, write_public_seed=a.write_public_seed)
    if r.get("need_captcha"):
        print("需要验证码，图在 %s —— 看清后重跑：python core/sync.py 学号 密码 验证码" % r["img"])
        return 3
    print("OK: %d 门课 · 已保存至私有目录"
          % r["count"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
