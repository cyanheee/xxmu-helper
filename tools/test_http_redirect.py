# -*- coding: utf-8 -*-
"""
Http.java 受控跟跳离线验证（v1.1.83 重定向环）

起一个本地 HTTP 服务，模拟四种现场：
  A 302 环（a -> b -> a -> b ...）      期望：ERR:TooManyRedirects，不泄漏跳转链
  B 单跳 302 落地 200                    期望：200|正文，且最终 URL 的 Cookie 被重取
  C 303 把 POST 降级 GET                 期望：落地 200，且第二跳 method 是 GET、body 为空
  D 307 保留 POST + body                 期望：落地 200，且第二跳 method 仍 POST、body 原样

只编译 Http.java + TestRedirect.java，javac 用 android.jar 的 bootclasspath（和真实构建一致）。
跑法：python -X utf8 tools/test_http_redirect.py
"""
import hashlib
import http.server
import os
import socket
import socketserver
import subprocess
import sys
import threading
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUILD = os.path.join(ROOT, "build", "redirect-test")
ANDROID_JAR = r"D:\android-sdk\platforms\android-33\android.jar"

# 每个用例服务端记下的请求轨迹，形如 "METHOD /path cookie=... bodylen=N"
TRACE = []
TRACE_LOCK = threading.Lock()


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _note(self, body):
        ck = self.headers.get("Cookie") or "-"
        with TRACE_LOCK:
            TRACE.append("%s %s cookie=%s body=%r" % (self.command, self.path, ck, body))

    def _send(self, code, body=b"", extra=None):
        self.send_response(code)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        if extra:
            for k, v in extra:
                self.send_header(k, v)
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(n) if n > 0 else b""

    def do_GET(self):
        self._route(b"")

    def do_POST(self):
        self._route(self._body())

    def _route(self, body):
        self._note(body)
        p = self.path
        # ---- A：302 环 ----
        if p == "/loop/a":
            return self._send(302, b"", [("Location", "/loop/b")])
        if p == "/loop/b":
            return self._send(302, b"", [("Location", "/loop/a")])
        # ---- B：单跳落地 ----
        if p == "/one/start":
            return self._send(302, b"", [("Location", "/one/end")])
        if p == "/one/end":
            return self._send(200, b"LANDED-ONE")
        # ---- C：303 降级 GET ----
        if p == "/c/start":
            return self._send(303, b"", [("Location", "/c/end")])
        if p == "/c/end":
            return self._send(200, b"LANDED-C")
        # ---- D：307 保留 POST ----
        if p == "/d/start":
            return self._send(307, b"", [("Location", "/d/end")])
        if p == "/d/end":
            return self._send(200, b"LANDED-D")
        return self._send(404, b"nope")


class Srv(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def handle_error(self, request, client_address):
        """Http.java 成功路径刻意不 disconnect（保留 keep-alive 池），
        测试进程退出时客户端粗暴断开会抛 ConnectionResetError —— 与用例无关，静音。"""
        pass


JAVA_SRC = r'''
package com.xxmu.helper;

public class TestRedirect {
    static int fail = 0;

    static void ok(String name, boolean cond, String extra) {
        System.out.println((cond ? "[OK]   " : "[FAIL] ") + name + (extra == null ? "" : "  " + extra));
        if (!cond) fail++;
    }

    /** 模拟 MainActivity 的 CookieSource：按 URL 现取，取不到回落首个 cookie。 */
    static Http.CookieSource src(final String first) {
        return new Http.CookieSource() {
            public String cookieFor(String u) {
                if (u != null && u.indexOf("/one/end") >= 0) return "SEG=second";
                if (u != null && u.indexOf("/c/end") >= 0) return "SEG=third";
                if (u != null && u.indexOf("/d/end") >= 0) return "SEG=fourth";
                return first;
            }
        };
    }

    public static void main(String[] a) throws Exception {
        String base = a[0];
        String out;

        // ---- A 302 环 ----
        out = Http.request(base + "/loop/a", "GET", null, "SEG=first", null, null, null, src("SEG=first"));
        ok("A 302 环 返回 TooManyRedirects",
           out.indexOf("ERR:TooManyRedirects") == 0, out);
        ok("A 302 环 不泄漏地址和跳转链",
           !out.contains("跳转链") && !out.contains("/loop/") && !out.contains("SEG="), out);
        // ---- B 单跳落地 ----
        out = Http.request(base + "/one/start", "GET", null, "SEG=first", null, null, null, src("SEG=first"));
        ok("B 单跳 落地 200 且有正文",
           out.indexOf("200|") == 0 && out.indexOf("LANDED-ONE") > 0, out);

        // ---- C 303 降级 GET ----
        out = Http.request(base + "/c/start", "POST", "hello=1", "SEG=first",
                           "application/x-www-form-urlencoded", null, null, src("SEG=first"));
        ok("C 303 落地 200",
           out.indexOf("200|") == 0 && out.indexOf("LANDED-C") > 0, out);

        // ---- D 307 保留 POST ----
        out = Http.request(base + "/d/start", "POST", "keep=1", "SEG=first",
                           "application/x-www-form-urlencoded", null, null, src("SEG=first"));
        ok("D 307 落地 200",
           out.indexOf("200|") == 0 && out.indexOf("LANDED-D") > 0, out);

        // ---- E 老 7 参签名仍可用（不传 CookieSource）----
        out = Http.request(base + "/loop/a", "GET", null, "SEG=first", null, null, null);
        ok("E 老 7 参签名也能给出 TooManyRedirects",
           out.indexOf("ERR:TooManyRedirects") == 0, out);

        System.out.println(fail == 0 ? "[PASS] Http 受控跟跳全部通过" : "[FAIL] " + fail + " 项未过");
        System.exit(fail == 0 ? 0 : 1);
    }

    static int count302(String s) {
        int n = 0, i = 0;
        while ((i = s.indexOf("302 ", i)) >= 0) { n++; i += 4; }
        return n;
    }
}
'''


def build_harness():
    os.makedirs(BUILD, exist_ok=True)
    src_dir = os.path.join(BUILD, "src", "com", "xxmu", "helper")
    os.makedirs(src_dir, exist_ok=True)
    with open(os.path.join(src_dir, "TestRedirect.java"), "w", encoding="utf-8") as f:
        f.write(JAVA_SRC)
    srcs = [os.path.join(ROOT, "android", "src", "com", "xxmu", "helper", "Http.java"),
            os.path.join(ROOT, "android", "src", "com", "xxmu", "helper", "OriginPolicy.java"),
            os.path.join(src_dir, "TestRedirect.java")]
    cls = os.path.join(BUILD, "classes")
    os.makedirs(cls, exist_ok=True)
    r = subprocess.run(["javac", "-encoding", "UTF-8", "-source", "8", "-target", "8",
                        "-bootclasspath", ANDROID_JAR, "-d", cls] + srcs,
                       capture_output=True, text=True)
    if r.returncode != 0:
        print(r.stdout)
        print(r.stderr)
        sys.exit("javac 失败（Http.java 现在编译不过，先把 open/resolve 补齐）")
    return cls


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def main():
    print("[*] 编译 Http.java + TestRedirect.java")
    cls = build_harness()

    port = free_port()
    srv = Srv(("127.0.0.1", port), Handler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    time.sleep(0.2)

    base = "http://127.0.0.1:%d" % port
    print("[*] 服务端 %s" % base)
    r = subprocess.run(["java", "-Dfile.encoding=UTF-8", "-cp", cls,
                        "com.xxmu.helper.TestRedirect", base],
                       capture_output=True, text=True, encoding="utf-8",
                       errors="replace", timeout=90)
    print(r.stdout.strip())
    if r.stderr.strip():
        print("--- stderr ---")
        print(r.stderr.strip())

    # 用服务端轨迹反证「每跳按新 URL 重取 Cookie」真的生效了
    with TRACE_LOCK:
        trace = list(TRACE)
    print("\n[*] 服务端收到的请求轨迹：")
    for line in trace:
        print("    " + line)

    def has(frag):
        return any(frag in x for x in trace)

    checks = [
        ("两种入口各跟五跳即停止", len(trace)==18 and all(x.startswith("GET /loop/") for x in trace[:6]+trace[-6:])),
        ("B 落地跳带的是新 cookie SEG=second", has("GET /one/end cookie=SEG=second")),
        ("C 303 后是 GET 且无 body", has("GET /c/end cookie=SEG=third body=b''")),
        ("D 307 后仍是 POST 且 body 原样", has("POST /d/end cookie=SEG=fourth body=b'keep=1'")),
        ("A 环里 cookie 是原样 SEG=first", has("GET /loop/a cookie=SEG=first")),
    ]
    bad = 0
    print()
    for name, cond in checks:
        print(("%s %s" % ("[OK]  " if cond else "[FAIL]", name)))
        if not cond:
            bad += 1

    srv.shutdown()
    if r.returncode != 0 or bad:
        print("\n[FAIL] 受控跟跳验证未过")
        sys.exit(1)
    print("\n[PASS] 受控跟跳验证全部通过（含服务端轨迹反证）")


if __name__ == "__main__":
    main()
