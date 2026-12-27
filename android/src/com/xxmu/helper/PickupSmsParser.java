package com.xxmu.helper;

/**
 * 取件短信解析器（v2.22.2）——纯逻辑，无 Android 依赖，可 JVM 单测。
 *
 * 为什么走短信：拼多多/淘宝/京东的待取包裹是登录态私有数据，官方只在各自 App
 * 里渲染，外部 WebView 用 H5 读要么顶号要么 anti-content 签名过不了。而快递
 * 一到驿站/快递柜，运营商短信必达，正文里有取件码、驿站、快递公司，跟平台
 * 登录态无关——这是唯一能一次覆盖所有平台、又不碰登录的数据源。
 *
 * 只认「取件类」短信，严格排除验证码/银行/营销，避免把别的短信当包裹。
 */
public final class PickupSmsParser {
    private PickupSmsParser() {}

    /** 一行包裹：{平台, 物流公司, 地点, 取件码, 单号尾号, 原文} */
    public static final class Row {
        public final String plat;    // tb / pdd / jd / ""
        public final String courier; // 中通/圆通/顺丰…
        public final String place;   // 驿站/快递柜/快递点
        public final String code;    // 取件码
        public final String tail;    // 快递单号尾号，可空
        public final String waybillTail, station, platform, confidence;
        public final long timeMs;
        public Row(String plat, String courier, String place, String code, String tail, long timeMs, String confidence) {
            this.plat = plat; this.courier = courier; this.place = place;
            this.code = code; this.tail = tail;
            this.platform = plat; this.station = place; this.waybillTail = tail;
            this.timeMs = timeMs; this.confidence = confidence;
        }
    }

    /* 快递公司字典：长的放前面，避免「京东物流」被「京东」截走 */
    private static final String[][] COURIERS = {
            {"京东物流", "京东物流"}, {"京东快递", "京东物流"}, {"顺丰速运", "顺丰"}, {"顺丰", "顺丰"},
            {"中通快递", "中通"}, {"中通", "中通"}, {"圆通速递", "圆通"}, {"圆通", "圆通"},
            {"韵达快递", "韵达"}, {"韵达", "韵达"}, {"申通快递", "申通"}, {"申通", "申通"},
            {"极兔速递", "极兔"}, {"极兔", "极兔"}, {"邮政EMS", "邮政EMS"}, {"EMS", "邮政EMS"},
            {"中国邮政", "邮政"}, {"邮政", "邮政"}, {"德邦快递", "德邦"}, {"德邦", "德邦"},
            {"百世汇通", "百世"}, {"百世", "百世"}, {"天天快递", "天天"}, {"天天", "天天"},
            {"丰巢", "丰巢"}, {"菜鸟直送", "菜鸟"}, {"菜鸟驿站", "菜鸟"}, {"丹鸟", "丹鸟"},
            {"宅急送", "宅急送"}, {"跨越速运", "跨越"}
    };

    /** 取件短信特征词——命中任意一个才继续 */
    private static final String[] PICKUP_HINTS = {
            "取件码", "取货码", "提货码", "取件", "签收码", "开箱码", "取件提醒",
            "驿站", "快递柜", "丰巢", "自提点", "代收点", "快递点", "快递服务点", "收发室",
            "快递已到", "包裹已到", "包裹到达"
    };
    /** 明确排除——验证码/营销/银行这些杂项 */
    private static final String[] EXCLUDE = {
            "验证码", "校验码", "动态码", "登录码", "银行卡", "信用卡", "还款", "余额",
            "点击退订", "退订回", "营销", "优惠", "优惠券", "中奖"
    };

    /** 是不是一条取件短信 */
    public static boolean isPickup(String s) {
        if (s == null) return false;
        String t = s.trim();
        if (t.length() < 8 || t.length() > 600) return false;
        for (String b : EXCLUDE) if (t.contains(b)) return false;
        for (String h : PICKUP_HINTS) if (t.contains(h)) return true;
        return false;
    }

    /** 平台识别：先看短信签名/文案里的平台名，再按快递公司兜底 */
    public static String platformOf(String s) {
        if (s == null) return "";
        if (s.contains("拼多多") || s.contains("多多买菜")) return "pdd";
        if (s.contains("京东")) return "jd";
        if (s.contains("淘宝") || s.contains("天猫") || s.contains("菜鸟")) return "tb";
        return ""; // 纯快递公司短信，归到「通用」，前端可显示公司名
    }

    /** 物流公司 */
    public static String courierOf(String s) {
        if (s == null) return "";
        for (String[] c : COURIERS) if (s.contains(c[0])) return c[1];
        return "";
    }

    /** 取件码：优先「取件码是/取件码：xxx」显式写法，其次货架码 A-B-C，再次 4~6 位纯数字 */
    public static String codeOf(String s) {
        if (s == null) return "";
        String t = s.replace("：", ":").replace(" ", "").replace("\n", " ");
        // 显式取件码：取件码[:为是]xxxx（卡片消息里也可能是「取件码\n24-2-11001」）
        String m = regex(t, "(?:取件码|取货码|提货码|签收码|开箱码)[:为是]?([A-Za-z0-9-]{3,20})");
        if (!m.isEmpty()) return trimCode(m);
        // 货架码：7-2-3312 / 3-14-02 / 24-2-11001
        m = regex(t, "(?:货号|柜号|凭|凭码)[:为是]?([A-Za-z0-9-]{3,15})");
        if (!m.isEmpty()) return m;
        return regex(t, "(?:^|[^0-9A-Za-z])([A-Za-z0-9]{1,4}-[A-Za-z0-9]{1,3}-[A-Za-z0-9]{2,6})(?:[^0-9A-Za-z]|$)");
    }

    /** 快递单号尾号（卡片式 5G 消息常见「快递单号 尾号9487」）——查轨迹时当手机尾号用，可为空 */
    public static String tailOf(String s) {
        if (s == null) return "";
        String t = s.replace("：", ":").replace(" ", "");
        return regex(t, "尾号[:为是]?(\\d{3,6})");
    }

    /** 驿站/快递柜地点 */
    public static String placeOf(String s) {
        if (s == null) return "";
        String t = s.replace("：", ":");
        // 先定位「驿站/快递柜」关键词，再往左吃到最近的标点/空格/动词边界，
        // 往右吃到分隔符——避免把「包裹已到」这种前缀吞进地点。
        int end = -1;
        String[] keys = {"驿站", "快递柜", "丰巢", "自提点", "代收点", "取件点",
                "快递服务点", "快递点", "收发室", "网点"};
        for (String k : keys) {
            int p = t.indexOf(k);
            if (p >= 0 && (end < 0 || p + k.length() > end)) end = p + k.length();
        }
        if (end < 0) return "";
        int start = end;
        while (start > 0) {
            char c = t.charAt(start - 1);
            if (c == '，' || c == ',' || c == '。' || c == '；' || c == ';' || c == ':' || c == ' ') break;
            // 动词/量词边界：到/存入/放/至/在/内/于 之前停
            if (c == '到' || c == '入' || c == '放' || c == '至' || c == '在' || c == '内' || c == '于') break;
            start--;
            if (end - start > 24) break;
        }
        // 往右补上门牌（三号公寓 / 东门）——遇到下一个字段名就停
        int tail = end;
        while (tail < t.length()) {
            char c = t.charAt(tail);
            if (c == '，' || c == ',' || c == '。' || c == '；' || c == ';' || c == ':' || c == ' ' || c == '取') break;
            // 卡片式消息里地点后面紧跟字段名，别把「快递公司」吃进地点
            if (t.startsWith("快递公司", tail) || t.startsWith("快递单号", tail)
                    || t.startsWith("取件码", tail) || t.startsWith("取件地址", tail)) break;
            tail++;
            if (tail - end > 12) break;
        }
        String place = t.substring(start, tail);
        // 去掉残留的领属前缀「您的/你的」
        place = place.replace("您的", "").replace("你的", "");
        return place;
    }

    /** 把一条短信解析成 Row；不是取件短信返回 null */
    public static Row parse(String sms) {
        return parse(sms, 0);
    }

    public static Row parse(String sms, long timeMs) {
        if (!isPickup(sms)) return null;
        String safe = sms.replaceAll("1[3-9][0-9]{9}", "***");
        String code = codeOf(safe);
        String confidence = !code.isEmpty() && safe.matches("(?s).*(取件码|取货码|提货码|签收码|开箱码).*") ? "high" : "low";
        return new Row(platformOf(safe), courierOf(safe), placeOf(safe), code, tailOf(safe), timeMs, confidence);
    }

    private static String trimCode(String c) {
        if (c == null) return "";
        // 显式正则可能把结尾的「请」「凭」之类吞进来，剥掉非码字符
        int end = 0;
        for (int i = 0; i < c.length(); i++) {
            char ch = c.charAt(i);
            if ((ch >= '0' && ch <= '9') || (ch >= 'A' && ch <= 'Z')
                    || (ch >= 'a' && ch <= 'z') || ch == '-') end++;
            else break;
        }
        return end > 0 ? c.substring(0, end) : c;
    }

    /** 极简正则取第一个捕获组，避免引 java.util.regex 之外的依赖处理省略 */
    private static String regex(String s, String pat) {
        if (s == null || pat == null) return "";
        java.util.regex.Pattern p = java.util.regex.Pattern.compile(pat);
        java.util.regex.Matcher m = p.matcher(s);
        if (m.find()) {
            return m.groupCount() >= 1 && m.group(1) != null ? m.group(1) : m.group();
        }
        return "";
    }
}
