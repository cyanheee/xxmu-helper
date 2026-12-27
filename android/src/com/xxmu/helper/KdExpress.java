package com.xxmu.helper;

/**
 * 快递100 公开查询（v2.22.5）——按快递单号查实时物流轨迹，无需 Key、无需注册。
 *
 * 实测（2026-12-11，本机裸请求、不带 Referer、任意 UA）：
 *   https://www.kuaidi100.com/autonumber/autoComNum?resultv2=1&text=<单号>
 *     → {"auto":[{"comCode":"yuantong","name":"圆通速递"}],"num":"<单号>"}  自动认出快递公司
 *   https://www.kuaidi100.com/query?type=<comCode>&postid=<单号>[&phone=<手机尾号>]
 *     → {"state":"3","data":[{"time":"…","context":"快件已签收…"},…]}      最新一条在最前
 *
 * 它是快递100 官方网页自己用的接口，不是开放的付费 API，所以：无需鉴权、无需备案，
 * 但也可能随时调整——因此这里所有失败都返回人话，绝不让页面空白。
 *
 * 为什么是"按单号查"而不是"按手机号列包裹"：快递100 没有公开的「手机号列全部包裹」
 * 接口（那需要企业版 key + 服务端回调 + 单号订阅）。而取件短信里通常只有取件码和
 * 单号尾号，所以页面上要求用户粘贴一次完整单号；查过之后缓存起来，之后每次进页面
 * 自动刷新轨迹。
 */
final class KdExpress {
    private KdExpress() {}

    /** 单号 → 快递100 公司编码。认不出返回空串。 */
    static String comCodeOf(String num) {
        if (num == null || num.length() < 6) return "";
        String raw = "";
        try {
            raw = Http.get("https://www.kuaidi100.com/autonumber/autoComNum?resultv2=1&text="
                    + android.net.Uri.encode(num.trim()), null);
        } catch (Throwable e) {
            return "";
        }
        return autoComCode(Http.text(raw));
    }

    /** 从 autoComNum 的返回里取第一个**非空** comCode（纯字符串处理，便于 JVM 单测）。
     *
     * 真实返回形如 {"comCode":"","num":"…","auto":[{"comCode":"yuantong",…}]} ——
     * 最外层那个 comCode 是空串，真正的答案在 auto 数组里，所以必须逐个找、
     * 跳过空值，不能取第一个 "comCode":" 出现处。 */
    static String autoComCode(String raw) {
        if (raw == null || raw.length() == 0) return "";
        String key = "\"comCode\":\"";
        int p = 0;
        while (true) {
            int i = raw.indexOf(key, p);
            if (i < 0) return "";
            int s = i + key.length();
            int e = raw.indexOf('"', s);
            if (e <= s) { p = s; continue; }
            String code = raw.substring(s, e);
            if (code.length() > 0) return code;
            p = e + 1;      // 空值，接着找下一个
        }
    }

    /** 查询轨迹。返回 {"ok":true,"state":"3","com":"yuantong","lines":[{time,context}...]} 或 {"ok":false,"why":"…"} */
    static String query(String num, String comCode, String phone) {
        if (num == null || num.trim().length() < 6) {
            return "{\"ok\":false,\"why\":\"单号太短，粘贴完整的快递单号再试\"}";
        }
        String code = (comCode == null || comCode.length() == 0) ? comCodeOf(num) : comCode;
        if (code.length() == 0) {
            return "{\"ok\":false,\"why\":\"认不出是哪家快递。可以只填单号数字部分，或者手动选一下快递公司\"}";
        }
        String url = "https://www.kuaidi100.com/query?type=" + android.net.Uri.encode(code)
                + "&postid=" + android.net.Uri.encode(num.trim());
        if (phone != null && phone.trim().length() >= 4) {
            url += "&phone=" + android.net.Uri.encode(phone.trim());
        }
        url += "&resultv2=4";
        String raw;
        try {
            raw = Http.get(url, null);
        } catch (Throwable e) {
            return "{\"ok\":false,\"why\":\"网络没通，待会儿再刷一次\"}";
        }
        return parseQuery(Http.text(raw), code);
    }

    /** 把快递100 的 query 返回转成统一结构（纯字符串处理，便于 JVM 单测）。 */
    static String parseQuery(String raw, String code) {
        if (raw == null || raw.length() == 0) {
            return "{\"ok\":false,\"why\":\"快递100 没有返回内容\"}";
        }
        if (raw.indexOf("\"status\":\"200\"") < 0 && raw.indexOf("\"message\":\"ok\"") < 0) {
            if (raw.indexOf("查无结果") >= 0) {
                return "{\"ok\":false,\"why\":\"快递100 还没有这条单号的记录，可能刚下单还没揽收\"}";
            }
            return "{\"ok\":false,\"why\":\"没查到这条单号，确认单号有没有抄错\"}";
        }
        String state = pick(raw, "\"state\":\"");
        /* 手写 JSON 拼接，不用 org.json —— android.jar 里的 org.json 是空壳
         * （JVM 单测会抛 RuntimeException: Stub!），纯字符串处理才能在
         * tools/TestKdExpress.java 里离线验。 */
        StringBuilder sb = new StringBuilder(256);
        sb.append("{\"ok\":true,\"state\":\"").append(esc(state))
          .append("\",\"com\":\"").append(esc(code)).append("\",\"lines\":[");
        int p = 0, count = 0;
        while (true) {
            int ti = raw.indexOf("\"time\":\"", p);
            if (ti < 0) break;
            int ts = ti + 8;
            int te = raw.indexOf('"', ts);
            if (te < 0) break;
            int ci = raw.indexOf("\"context\":\"", te);
            if (ci < 0) break;
            int cs = ci + 11;
            int ce = cs;
            // context 里可能有转义引号，按未转义的收尾引号截断
            while (ce < raw.length()) {
                char c = raw.charAt(ce);
                if (c == '\\') { ce += 2; continue; }
                if (c == '"') break;
                ce++;
            }
            if (ce > raw.length()) break;
            if (count > 0) sb.append(',');
            sb.append("{\"time\":\"").append(esc(raw.substring(ts, te)))
              .append("\",\"context\":\"").append(esc(unesc(raw.substring(cs, ce))))
              .append("\"}");
            count++;
            p = ce + 1;
            if (count >= 60) break;
        }
        if (count == 0) {
            return "{\"ok\":false,\"why\":\"快递100 返回里没有轨迹，可能还没揽收\"}";
        }
        sb.append("]}");
        return sb.toString();
    }

    private static String pick(String raw, String key) {
        int i = raw.indexOf(key);
        if (i < 0) return "";
        int s = i + key.length();
        int e = raw.indexOf('"', s);
        return e > s ? raw.substring(s, e) : "";
    }

    private static String unesc(String s) {
        if (s == null) return "";
        return s.replace("\\\"", "\"").replace("\\/", "/").replace("\\n", " ");
    }

    /** 写回 JSON 字符串时的转义（引号/反斜杠/换行） */
    private static String esc(String s) {
        if (s == null) return "";
        return s.replace("\\", "\\\\").replace("\"", "\\\"")
                .replace("\n", " ").replace("\r", " ");
    }
}
