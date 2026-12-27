package com.xxmu.helper;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.zip.GZIPInputStream;

/**
 * 极简 HTTP 客户端。不引第三方库（项目零依赖原则）。
 *
 * 返回值约定：成功 "<HTTP状态码>|<正文>"，异常 "ERR:<异常类>:<消息>"。
 *
 * 关于编码：青果页面是 GBK。这里不做解码判断，而是把字节按 ISO-8859-1 保留
 * 原始字节位；前端负责真正的解码（TextDecoder('utf-8' / 'gbk')，WebView 里可用）。
 * 这样既不丢信息也不用在 Java 侧维护字符集白名单。
 */
final class Http {

    private static final int TIMEOUT = 25000;
    private static final String UA =
            "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 "
            + "(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

    private Http() {}

    static String get(String url, String cookie) {
        return request(url, null, cookie, null, null);
    }

    /** 兼容旧签名：body 为 null 走 GET，否则走 POST */
    static String request(String url, String body, String cookie,
                          String contentType, String referer) {
        return request(url, body == null ? "GET" : "POST",
                body, cookie, contentType, referer, null);
    }

    static final int MAX_REDIRECTS = 5;
    public interface CookieProvider { String cookiesFor(String targetUrl); }
    interface CookieSource { String cookieFor(String url); }
    static final class ResponseTooLarge extends java.io.IOException {}
    static final class Call {
        final long submitted = System.nanoTime();
        volatile boolean cancelled;
        private final java.util.Set<HttpURLConnection> active = java.util.Collections.newSetFromMap(
                new java.util.concurrent.ConcurrentHashMap<HttpURLConnection, Boolean>());
        void register(HttpURLConnection c) throws java.io.IOException {
            active.add(c);
            if (cancelled) {
                active.remove(c);
                c.disconnect();
                throw new java.io.InterruptedIOException("Cancelled");
            }
        }
        boolean isActive() { return !active.isEmpty(); }
        void cancel() {
            cancelled = true;
            for (HttpURLConnection connection : active) connection.disconnect();

        }
    }

    static String request(String url, String method, String body, String cookie,
                          String type, String ref, String headers) {
        return request(url, method, body, cookie, type, ref, headers, null);
    }

    static String request(String url, String method, String body, String cookie,
                          String type, String ref, String headers, CookieSource source) {
        return request(url, method, body, type, ref, headers,
                new CookieProvider() { public String cookiesFor(String target) { return source != null ? source.cookieFor(target) :
                        (OriginPolicy.origin(url).equals(OriginPolicy.origin(target)) ? cookie : ""); } }, 45000, new Call());
    }

    private static int remaining(long deadline) throws java.net.SocketTimeoutException {
        long ms = (deadline - System.nanoTime()) / 1000000;
        if (ms <= 0) throw new java.net.SocketTimeoutException();
        return (int)Math.min(ms, TIMEOUT);
    }

    static String request(String url, String method, String body, String type, String ref,
                          String headers, CookieProvider cookies, int overallTimeoutMs, Call call) {
        long deadline = call.submitted + overallTimeoutMs * 1000000L;
        try {
            remaining(deadline);
            for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
                if (OriginPolicy.origin(url).isEmpty()) return "ERR:InvalidUrl";
                if (call.cancelled) return "ERR:Cancelled";
                String cookie = cookies == null ? "" : cookies.cookiesFor(url);
                HttpURLConnection c = (HttpURLConnection)new URL(url).openConnection();
                call.register(c);
                try {
                    if (call.cancelled) return "ERR:Cancelled";
                    configure(c, method, body, cookie, type, ref, headers, deadline);
                    c.setReadTimeout(remaining(deadline));
                    int code = c.getResponseCode();
                    String loc = c.getHeaderField("Location");
                    if (loc == null || loc.isEmpty() || !(code == 301 || code == 302 || code == 303 || code == 307 || code == 308)) {
                        String result = readResponse(c, deadline);
                        return call.cancelled ? "ERR:Cancelled" : result;
                    }
                    String next = resolve(url, loc);
                    OriginPolicy.Redirect policy = OriginPolicy.redirectPolicy(url, next, method,
                            body != null && !body.isEmpty() && !"GET".equalsIgnoreCase(method), code);
                    if (policy == OriginPolicy.Redirect.BLOCK) return "ERR:CrossOriginRedirectBlocked";
                    if (!OriginPolicy.origin(url).equals(OriginPolicy.origin(next))) {
                        headers = null;
                        ref = null;
                    }
                    if (policy == OriginPolicy.Redirect.FOLLOW_WITHOUT_BODY) {
                        method = "GET";
                        body = null;
                        type = null;
                    }
                    url = next;
                } finally {
                    call.active.remove(c);
                    c.disconnect();
                }
            }
            return "ERR:TooManyRedirects:跳转次数超过限制";
        } catch (Exception e) {
            return call.cancelled ? "ERR:Cancelled" : "ERR:" + e.getClass().getSimpleName();
        }
    }

    private static void configure(HttpURLConnection c, String method, String body, String cookie,
                                  String contentType, String referer, String extraHeaders, long deadline) throws Exception {
        c.setConnectTimeout(remaining(deadline));
        c.setReadTimeout(remaining(deadline));
        c.setRequestProperty("User-Agent", UA);
        c.setRequestProperty("Accept", "*/*");
        c.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9");
        c.setRequestProperty("Accept-Encoding", "gzip");
        c.setInstanceFollowRedirects(false);
        if (cookie != null && cookie.length() > 0) {
            c.setRequestProperty("Cookie", cookie);
        }
        if (referer != null && referer.length() > 0) {
            c.setRequestProperty("Referer", referer);
        }
        applyExtra(c, extraHeaders);

        String m = (method == null || method.length() == 0)
                ? (body == null ? "GET" : "POST")
                : method.toUpperCase(java.util.Locale.ROOT);
        c.setRequestMethod(m);

        /* ============ 只有真的带体才 setDoOutput ============
         *
         * 这是一个曾经把学习通整条抓取链路打死、而且完全不报错的坑：
         *
         *   HttpURLConnection 只要调用了 setDoOutput(true)，就会把请求方法
         *   **静默改成 POST**，哪怕 setRequestMethod("GET") 写在前面也一样。
         *   实测（JDK17，同一个 URL）：
         *     setDoOutput(true)  + method=GET → 实际发出 POST → 学习通 405
         *     不调 setDoOutput    + method=GET → 实际发出 GET  → 学习通 200
         *
         *   而 JS 侧调用时传的是空字符串 ''（不是 null），旧代码判 `body != null`
         *   就成立 → 每一次「GET」请求实际都是 POST → 学习通一律 405。
         *   现象就是同步说明里只有一句「抓取失败 HTTP 405」，看不出任何线索。
         *
         * 所以判据从「body 非 null」改成「这个方法允许带体，且体非空」。
         * GET / HEAD 一律不带体，也不碰 setDoOutput。 */
        boolean withBody = body != null
                && (body.length() > 0 || "POST".equals(m) || "PUT".equals(m))
                && !"GET".equals(m) && !"HEAD".equals(m);
        if (withBody) {
            c.setDoOutput(true);
            if (contentType != null && contentType.length() > 0) {
                c.setRequestProperty("Content-Type", contentType);
            }
            byte[] out = body.getBytes("UTF-8");
            c.setFixedLengthStreamingMode(out.length);
            try (OutputStream os = c.getOutputStream()) { os.write(out); }
        }

    }

    /** 用 base 把 Location 解析成绝对 URL；解析不了就原样返回。 */
    private static String resolve(String base, String loc) {
        String l = loc == null ? "" : loc.trim();
        if (l.length() == 0) return base;
        try {
            if (l.indexOf("://") > 0) {
                return new URL(l).toString();
            }
            return new URL(new URL(base), l).toString();
        } catch (Exception e) {
            return l;
        }
    }

    /**
     * multipart/form-data 提交。
     *
     * 为什么需要它：胖乖生活（h5.qiekj.com）的官方前端用 FormData 提交，
     * 内容类型是 multipart；某些 Spring 端点在只收 multipart 时会拒绝
     * urlencoded 请求。这里允许前端按需切换两种编码，谁通就用谁。
     *
     * @param kvBody "k=v&k=v" 形式的已 urlencoded 键值串
     */
    static String postMultipart(String url, String kvBody, String cookie,
                                String referer, String extraHeaders) {
        return postMultipart(url, kvBody, cookie, referer, extraHeaders, new Call());
    }

    static String postMultipart(String url, String kvBody, String cookie, String referer, String extraHeaders, Call call) {
        String boundary = "----XXMU" + Long.toHexString(System.nanoTime());
        StringBuilder sb = new StringBuilder();
        if (kvBody != null && kvBody.length() > 0) {
            for (String pair : kvBody.split("&")) {
                if (pair.length() == 0) continue;
                int eq = pair.indexOf('=');
                String k = eq < 0 ? pair : pair.substring(0, eq);
                String v = eq < 0 ? "" : pair.substring(eq + 1);
                sb.append("--").append(boundary).append("\r\n");
                sb.append("Content-Disposition: form-data; name=\"")
                  .append(urlDecode(k)).append("\"\r\n\r\n");
                sb.append(urlDecode(v)).append("\r\n");
            }
        }
        sb.append("--").append(boundary).append("--\r\n");
        return request(url, "POST", sb.toString(), "multipart/form-data; boundary=" + boundary,
                referer, extraHeaders, new CookieProvider() { public String cookiesFor(String u) { return OriginPolicy.origin(url).equals(OriginPolicy.origin(u)) ? cookie : ""; } }, 45000, call);
    }

    private static void applyExtra(HttpURLConnection c, String extraHeaders) {
        if (extraHeaders == null || extraHeaders.length() == 0) return;
        for (String line : extraHeaders.split("\n")) {
            int i = line.indexOf(':');
            if (i <= 0) continue;
            String k = line.substring(0, i).trim();
            String v = line.substring(i + 1).trim();
            if (k.matches("[A-Za-z0-9_-]+") && !k.matches("(?i)Cookie2?|Host|Content-Length|Transfer-Encoding")
                    && v.indexOf('\r') < 0) c.setRequestProperty(k, v);
        }
    }

    /** 只解 %XX 与 +，够 multipart 字段用 */
    private static String urlDecode(String s) {
        try {
            return java.net.URLDecoder.decode(s, "UTF-8");
        } catch (Exception e) {
            return s;
        }
    }

    /* ==================== 安装包：流式上传 / 流式下载 ====================
     *
     * 这两个方法存在的唯一理由是「别把 APK 塞进内存」。
     * 一个 8 MB 的包如果走 byte[] 再 base64，峰值会到 30 MB 以上，
     * WebView 进程很容易被系统杀掉。这里全程用 64 KiB 缓冲区倒腾。
     */

    /**
     * 把本地文件作为请求体 POST 上去。
     *
     * 用 setFixedLengthStreamingMode(文件长度) 而不是 chunked：
     * Cloudflare 对 chunked 上传的支持要绕一圈，而长度我们一开始就知道。
     *
     * @param adminKey 管理员口令，放 X-Admin-Key 头（与其它管理接口一致）
     */
    static String uploadFile(String url, java.io.File f, String adminKey) {
        HttpURLConnection c = null;
        java.io.FileInputStream in = null;
        /* v1.1.15：OutputStream 也要进 finally。
         * 原来只在成功路径 `os.close()`，异常路径（弱网最常见：120 秒读超时、
         * 连接被切、文件被并发删）只剩 finally 里的 in.close() 和 disconnect()。
         * HttpURLConnection.disconnect() 在请求体没写完时只是把连接标记为
         * 「可复用/丢弃」，不保证关闭底层 socket 的写端 —— 半开连接会攒下来，
         * 重试几次后就 fd 耗尽，之后整个 App 的网络与文件功能一起失效，
         * 而现象是「上传老是失败」，完全指不到 fd。 */
        OutputStream os = null;
        try {
            if (f == null || !f.isFile()) return "ERR:NoFile:文件不存在";
            long len = f.length();
            if (len <= 0) return "ERR:EmptyFile:文件是空的";

            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(20000);
            // 上传比下载慢得多：4G 上传 8 MB 要几十秒，给足时间。
            c.setReadTimeout(120000);
            c.setInstanceFollowRedirects(false);
            c.setRequestMethod("POST");
            c.setRequestProperty("User-Agent", UA);
            c.setRequestProperty("Accept", "*/*");
            c.setRequestProperty("Content-Type", "application/octet-stream");
            if (adminKey != null && adminKey.length() > 0) {
                c.setRequestProperty("X-Admin-Key", adminKey);
            }
            c.setDoOutput(true);
            c.setFixedLengthStreamingMode(len);

            os = c.getOutputStream();
            in = new java.io.FileInputStream(f);
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
            os.flush();
            os.close();
            os = null;              /* 已正常关闭，finally 不再重复关 */
            in.close();
            in = null;
            return readResponse(c);
        } catch (Exception e) {
            return "ERR:" + e.getClass().getSimpleName();
        } finally {
            if (os != null) { try { os.close(); } catch (Exception ignored) {} }
            if (in != null) { try { in.close(); } catch (Exception ignored) {} }
            if (c != null) c.disconnect();
        }
    }

    /**
     * 把本地文件作为请求体上传，不需要任何管理口令（校园图片走这条）。
     *
     * 与 uploadFile 的区别只有两点：
     *   1. 不塞 X-Admin-Key（上传图片是普通学生行为）
     *   2. Content-Type 由调用方给（图片要带 image/jpeg，服务端才好判）
     * 其余（长度先行、64 KiB 缓冲、不走 chunked）完全一样。
     *
     * 为什么要单独的流式方法而不是 base64 走 postMultipart：
     * 一张 1.5 MB 的图 base64 之后是 2 MB，加上 JS 里那份字符串和
     * WebView 桥的又一次拷贝，峰值能吃掉 6 MB 堆——低端机很容易被系统杀掉。
     * 这里字节从不进 JS，只传一个文件路径。
     */
    static String uploadRaw(String url, java.io.File f, String contentType) {
        HttpURLConnection c = null;
        java.io.FileInputStream in = null;
        OutputStream os = null;      /* v1.1.15：异常路径也要关，见 uploadFile 的说明 */
        try {
            if (f == null || !f.isFile()) return "ERR:NoFile:文件不存在";
            long len = f.length();
            if (len <= 0) return "ERR:EmptyFile:文件是空的";

            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(20000);
            c.setReadTimeout(90000);
            c.setInstanceFollowRedirects(false);
            c.setRequestMethod("POST");
            c.setRequestProperty("User-Agent", UA);
            c.setRequestProperty("Accept", "*/*");
            c.setRequestProperty("Content-Type",
                    contentType == null || contentType.length() == 0
                            ? "application/octet-stream" : contentType);
            c.setDoOutput(true);
            c.setFixedLengthStreamingMode(len);

            os = c.getOutputStream();
            in = new java.io.FileInputStream(f);
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
            os.flush();
            os.close();
            os = null;
            in.close();
            in = null;
            return readResponse(c);
        } catch (Exception e) {
            return "ERR:" + e.getClass().getSimpleName();
        } finally {
            if (os != null) { try { os.close(); } catch (Exception ignored) {} }
            if (in != null) { try { in.close(); } catch (Exception ignored) {} }
            if (c != null) c.disconnect();
        }
    }

    /**
     * 下载到文件。返回写入的字节数。
     *
     * 不做任何编码转换 —— 二进制原样落盘。也不跟随跳转，
     * 因为 Pages 代理不跳转；万一以后加了跳转，走 redirect 会更明确。
     */
    static long downloadToFile(String url, java.io.File dst) throws Exception {
        return downloadToFile(url, dst, null);
    }

    /* ==================== 分段并发下载 ====================
     *
     * 为什么值得为 480 KB 的包写这个（v1.1.4）：
     *   这条线路**单条连接被限速**。实测（同一时刻、同一个包）：
     *     单流          1.59 s   ≈ 300 KB/s
     *     2 段并发      1.17 s
     *     4 段并发      1.02 s
     *     8 段并发      0.87 s   ≈ 560 KB/s
     *     12 段并发     0.85 s（不再变快，说明到顶了）
     *   20 条并发各下整包时聚合到 6.2 MB/s —— 说明限制是「每连接」而不是
     *   「每客户端」也不是服务端总带宽。所以把一个大文件拆成若干段同时拉，
     *   总耗时就按段数往下掉。学生那边是移动网络，单流更慢，收益更大。
     *
     * 为什么不是无脑 N 段：
     *   每条连接都要重新 TLS 握手 + 走一遍边缘路由，段数一多，握手开销会
     *   把这部分收益吃掉（实测 12 段已经不比 8 段快）。定 4 段是因为
     *   1.59 s → 1.02 s 拿到了七成收益，而连接数只有 8 段的一半，
     *   在弱网（丢包、握手慢）下更稳。
     *
     * 为什么必须有退路：
     *   Range 是服务端的能力，不是我们能假定的。老版 Worker、或者将来换了
     *   托管方式，都可能只给 200 全量。所以先用 1 字节探一次，拿不到 206
     *   就老老实实退回单流。**分段的正确性依赖 sha256 校验**——调用方必须
     *   校验总长和哈希，否则半截包会被当成好包装进系统。
     */
    private static final int SEGMENTS = 4;

    /**
     * @param onProgress 已下载字节数 / 总字节数（总长未知时 total 为 -1）；可为 null
     */
    static long downloadToFile(String url, java.io.File dst,
                               final Progress onProgress) throws Exception {
        return downloadToFile(url, dst, onProgress, new Call());
    }

    static long downloadToFile(String url, java.io.File dst, Progress onProgress, Call call) throws Exception {
        long total = probeLength(url, call);
        if (total <= 0) {
            // 服务端不给 Range（或这个包太小，分段没意义）：单流老路。
            return downloadSingle(url, dst, onProgress, call);
        }

        final int n = (total < 256 * 1024) ? 1 : SEGMENTS;
        if (n == 1) return downloadSingle(url, dst, onProgress, call);

        /* 每段的 [起, 止] 与读取游标。
         *
         * 游标为什么是数组而不是一个 AtomicLong 累加器：分段中断时那段已经
         * 收下的字节已经写进文件，续传会从游标重新要同一批字节 —— 用累加器
         * 就把这批字节数了两遍，界面百分比能冲到 120%。改成「进度 = 各段游标
         * 相对起点的增量之和」，天然幂等。 */
        final long[] segFrom = new long[n];
        final long[] segTo = new long[n];
        final long[] cursor = new long[n];
        long per = (total + n - 1) / n;
        int used = 0;
        for (int i = 0; i < n; i++) {
            long a = i * per;
            long b = Math.min(total - 1, a + per - 1);
            if (a > b) break;
            segFrom[i] = a;
            segTo[i] = b;
            cursor[i] = a;
            used++;
        }

        final int segs = used;
        final java.io.RandomAccessFile raf = new java.io.RandomAccessFile(dst, "rw");
        try {
            raf.setLength(total);
            final java.util.concurrent.atomic.AtomicReference<Exception> err =
                    new java.util.concurrent.atomic.AtomicReference<Exception>(null);

            java.util.List<Thread> ts = new java.util.ArrayList<Thread>();
            for (int i = 0; i < segs; i++) {
                final int seg = i;
                Thread t = new Thread(new Runnable() {
                    public void run() {
                        /* 单段最多试 3 次。为什么要重试：学生用的是移动网络，
                         * 截图里那条状态栏是 0.41 KB/s —— 这时单个分段中途
                         * 被掐断（RST、切基站、进电梯）是常态，整包重下等于
                         * 把已经下完的另外三段一起扔掉。
                         * 重试是**续传**：从 cursor[seg] 接着要，而不是回到起点。 */
                        for (int attempt = 0; attempt < 3; attempt++) {
                            if (cursor[seg] > segTo[seg]) return;   // 已经拿全了
                            try {
                                fetchRange(url, raf, cursor, segFrom, segTo, seg, total, onProgress, call);
                                if (cursor[seg] > segTo[seg]) return;
                                throw new Exception("分段没拿全，还差 "
                                        + (segTo[seg] - cursor[seg] + 1) + " 字节");
                            } catch (Exception e) {
                                if (call.cancelled || attempt == 2 || cursor[seg] > segTo[seg]) { err.compareAndSet(null, e); return; }
                                try { Thread.sleep(500L * (attempt + 1)); }
                                catch (InterruptedException ie) {
                                    Thread.currentThread().interrupt();
                                    err.compareAndSet(null, e);
                                    return;
                                }
                            }
                        }
                    }
                }, "xxmu-seg" + i);
                t.setDaemon(true);
                ts.add(t);
                t.start();
            }
            for (Thread t : ts) {
                while (t.isAlive()) {
                    try { t.join(); } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                        break;
                    }
                }
            }
            if (err.get() != null) throw err.get();
            return total;
        } finally {
            try { raf.close(); } catch (Exception ignored) {}
        }
    }

    /** 进度回调（在下载线程上调用，实现方自己切回 UI 线程） */
    interface Progress {
        void on(long got, long total);
    }

    /**
     * 探一次总长。返回 -1 表示服务端不支持 Range（或没给出 content-range）。
     *
     * 用 "bytes=0-0" 而不是 HEAD：HEAD 在 Cloudflare 上不一定被正确处理，
     * 而 Range 请求本身就能拿到 content-range: bytes 0-0/TOTAL。
     */
    private static long probeLength(String url, Call call) throws Exception {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            call.register(c);
            c.setConnectTimeout(15000);
            c.setReadTimeout(20000);
            c.setRequestProperty("User-Agent", UA);
            c.setRequestProperty("Accept", "*/*");
            c.setRequestProperty("Accept-Encoding", "identity");
            c.setRequestProperty("Range", "bytes=0-0");
            int code = c.getResponseCode();
            if (code != 206) return -1;
            String cr = c.getHeaderField("Content-Range");
            if (cr == null || !cr.matches("(?i)bytes 0-0/[1-9][0-9]*")) throw new java.io.IOException("分段探测范围不符");
            return Long.parseLong(cr.substring(cr.indexOf('/') + 1));
        } finally {
            if (c != null) { call.active.remove(c); c.disconnect(); }
        }
    }

    /**
     * 从 cursor[seg] 拉到 segTo[seg]，边拉边推进游标。
     *
     * readTimeout 只有 25 秒（不是单流那 120 秒）：截图里的现场是 0.41 KB/s，
     * 这种连接不是「慢」而是「僵」—— 一个 read 卡住不动，等 120 秒才超时，
     * 用户看到的就是按钮一直停在「下载中…」。25 秒拿不到新字节就认输，
     * 交给上层重试（重试是续传，不是从头来）。
     */
    private static void fetchRange(String url, java.io.RandomAccessFile raf,
                                   long[] cursor, long[] segFrom, long[] segTo,
                                   int seg, long total, Progress onProgress, Call call) throws Exception {
        long from = cursor[seg];
        long to = segTo[seg];
        HttpURLConnection c = null;
        InputStream in = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            call.register(c);
            c.setConnectTimeout(15000);
            c.setReadTimeout(25000);
            c.setRequestProperty("User-Agent", UA);
            c.setRequestProperty("Accept", "*/*");
            c.setRequestProperty("Accept-Encoding", "identity");
            c.setRequestProperty("Range", "bytes=" + from + "-" + to);
            int code = c.getResponseCode();
            if (code != 206) throw new Exception("分段请求返回 HTTP " + code);
            String expected = "bytes " + from + "-" + to + "/" + total;
            if (!expected.equalsIgnoreCase(c.getHeaderField("Content-Range"))) throw new java.io.IOException("分段范围不符");
            in = c.getInputStream();
            byte[] buf = new byte[32 * 1024];
            long pos = from;
            int n;
            while ((n = in.read(buf)) > 0) {
                if (n > to - pos + 1) {
                    cursor[seg] = from;
                    throw new java.io.IOException("分段过长");
                }
                synchronized (raf) {
                    raf.seek(pos);
                    raf.write(buf, 0, n);
                }
                pos += n;
                cursor[seg] = pos;
                if (onProgress != null) onProgress.on(downloaded(cursor, segFrom), total);
            }
            cursor[seg] = pos;
        } finally {
            if (in != null) { try { in.close(); } catch (Exception ignored) {} }
            if (c != null) { call.active.remove(c); c.disconnect(); }
        }
    }

    /** 各段游标相对各自起点的增量之和（幂等，可以在任意时刻调用） */
    private static long downloaded(long[] cursor, long[] segFrom) {
        long sum = 0;
        for (int i = 0; i < cursor.length; i++) {
            long d = cursor[i] - segFrom[i];
            if (d > 0) sum += d;
        }
        return sum;
    }

    /** 单流下载（原实现，保留作为 Range 不可用时的退路） */
    private static long downloadSingle(String url, java.io.File dst,
                                       Progress onProgress, Call call) throws Exception {
        HttpURLConnection c = null;
        InputStream in = null;
        java.io.FileOutputStream out = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            call.register(c);
            c.setConnectTimeout(20000);
            c.setReadTimeout(120000);
            c.setRequestProperty("User-Agent", UA);
            c.setRequestProperty("Accept", "*/*");
            c.setRequestProperty("Accept-Encoding", "identity");   // 不要 gzip，直接落盘
            c.setInstanceFollowRedirects(true);
            int code = c.getResponseCode();
            if (code != 200) {
                throw new Exception("HTTP " + code);
            }
            long total = c.getContentLengthLong();
            in = c.getInputStream();
            out = new java.io.FileOutputStream(dst);
            byte[] buf = new byte[64 * 1024];
            long acc = 0;
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                acc += n;
                if (onProgress != null) onProgress.on(acc, total);
                if (call.cancelled) throw new java.io.InterruptedIOException("Cancelled");
            }
            out.flush();
            if (total >= 0 && total != acc) throw new java.io.IOException("下载长度不符");
            return acc;
        } finally {
            if (out != null) { try { out.close(); } catch (Exception ignored) {} }
            if (in != null) { try { in.close(); } catch (Exception ignored) {} }
            if (c != null) { call.active.remove(c); c.disconnect(); }
        }
    }

    private static String readResponse(HttpURLConnection c) throws Exception {
        return readResponse(c, System.nanoTime() + 120000000000L);
    }

    private static String readResponse(HttpURLConnection c, long deadline) throws Exception {
        int code = c.getResponseCode();
        InputStream in;
        try {
            in = c.getInputStream();
        } catch (Exception e) {
            in = c.getErrorStream();
        }
        if (in == null) return code + "|";
        /* 关流必须放 finally。
         *
         * 原来 `in.close()` 排在读循环之后：读循环里抛异常（连接被 reset、
         * SocketTimeout、OOM）就跳过了 close，底层 socket 与 fd 留在进程里。
         * 而这个方法是**每一次** HTTP 请求的收尾，泄漏随请求数线性累积，
         * 最后 openInputStream 抛 "Too many open files"，整个 App 的网络
         * 功能一起失效 —— 而且症状是「用一会儿就连不上」，极难归因。
         * gzip 那层包在外层，关外层即可连带关掉内层。 */
        try {
            String enc = c.getContentEncoding();
            if (enc != null && enc.toLowerCase().contains("gzip")) {
                in = new GZIPInputStream(in);
            }
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) {
                remaining(deadline);
                if (bo.size() + n > 16 * 1024 * 1024) throw new ResponseTooLarge();
                bo.write(buf, 0, n);
            }
            remaining(deadline);
            byte[] raw = bo.toByteArray();

            // 原样保留字节位：每个 char 对应一个 byte。真正的解码交给前端
            //（青果是 GBK，前端用 TextDecoder('gbk') 解），避免 Java 侧猜错编码。
            return code + "|" + new String(raw, "ISO-8859-1");
        } finally {
            try { in.close(); } catch (Throwable ignored) {}
        }
    }

    /** 直接返回 UTF-8 文本（不需要字节位保留的场景） */
    static String text(String resp) { return decodePayloadToUtf8(resp); }

    static String decodePayloadToUtf8(String resp) {
        if (resp == null) return "";
        int i = resp.indexOf('|');
        if (i < 0) return resp;
        byte[] bytes = resp.substring(i + 1).getBytes(java.nio.charset.StandardCharsets.ISO_8859_1);
        try {
            return java.nio.charset.StandardCharsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(bytes)).toString();
        } catch (java.nio.charset.CharacterCodingException legacy) {
            return new String(bytes, java.nio.charset.Charset.forName("GBK"));
        }
    }

    /* ==================== 整包校验 ====================
     *
     * 为什么必须有这个（v1.1.8）：
     * 分段下载的正确性依赖「每段都完整、且拼起来是原文件」。上面的 fetchRange
     * 只校验了每段的字节数（cursor 走满 segTo），但那只保证长度对 ——
     * 如果中间某段因为续传写错位置、或者服务端在发版瞬间换了包里的一截，
     * 长度照样能对上，字节却是错的。安装器不会替你验，它只认签名：
     * 一个字节错位的包 apksigner 当场拒绝，可要是错在 zip 的未签名区域
     * （比如 assets 里的 JS），签名照样过，学生装上一个半坏的 App。
     *
     * 原来调用方只判 `out.length() > 1024`，等于「有 1 KB 就算下载成功」。
     * 现在服务端在 /v1/config 的 latest.sha256 里给了整包哈希，
     * 下载完算一遍比对，不一致就删文件报错，绝不交给安装器。
     *
     * 用流式 DigestInputStream 而不是 readAllBytes：包可能几十 MB，
     * 一次性读进内存会在低端机上直接 OOM，而这个方法恰恰要在低端机上可靠。
     */
    static String sha256(java.io.File f) {
        if (f == null || !f.exists() || f.length() <= 0) return "";
        java.io.InputStream in = null;
        try {
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
            in = new java.io.FileInputStream(f);
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
            byte[] d = md.digest();
            StringBuilder sb = new StringBuilder(d.length * 2);
            for (byte b : d) {
                int v = b & 0xff;
                if (v < 16) sb.append('0');
                sb.append(Integer.toHexString(v));
            }
            return sb.toString();
        } catch (Throwable e) {
            return "";
        } finally {
            try { if (in != null) in.close(); } catch (Throwable ignored) {}
        }
    }
}
