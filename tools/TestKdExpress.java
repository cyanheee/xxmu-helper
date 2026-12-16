package com.xxmu.helper;

/** KdExpress 纯逻辑离线单测（不打网络，只验解析）。 */
public final class TestKdExpress {
    static int pass = 0, fail = 0;
    static void ok(boolean cond, String name) {
        if (cond) { pass++; System.out.println("  [PASS] " + name); }
        else { fail++; System.out.println("  [FAIL] " + name); }
    }
    static void eq(String got, String want, String name) {
        ok(want.equals(got), name + "  (got=" + got + " want=" + want + ")");
    }

    public static void main(String[] args) {
        System.out.println("[1] 自动识别快递公司");
        eq(KdExpress.autoComCode("{\"comCode\":\"\",\"num\":\"YT1234\",\"auto\":[{\"comCode\":\"yuantong\",\"name\":\"圆通速递\"}]}"),
                "yuantong", "从 auto 数组取圆通");
        eq(KdExpress.autoComCode("{\"auto\":[{\"comCode\":\"shunfeng\"}]}"), "shunfeng", "顺丰");
        eq(KdExpress.autoComCode("{\"comCode\":\"\",\"auto\":[]}"), "", "认不出返回空");
        eq(KdExpress.autoComCode(""), "", "空响应返回空");
        eq(KdExpress.autoComCode(null), "", "null 返回空");

        System.out.println("[2] 轨迹解析（真实返回形状）");
        String real = "{\"message\":\"ok\",\"nu\":\"YT1234567890123\",\"ischeck\":\"1\","
                + "\"com\":\"yuantong\",\"status\":\"200\",\"condition\":\"F00\",\"state\":\"3\","
                + "\"data\":[{\"time\":\"2026-11-24 22:00:37\",\"context\":\"查无结果\",\"ftime\":\"2026-11-24 22:00:37\"}]}";
        String r1 = KdExpress.parseQuery(real, "yuantong");
        ok(r1.indexOf("\"ok\":true") >= 0, "正常返回 ok=true");
        ok(r1.indexOf("查无结果") >= 0, "轨迹原文带出来");
        ok(r1.indexOf("\"state\":\"3\"") >= 0, "state 带出来");

        String multi = "{\"status\":\"200\",\"state\":\"0\",\"data\":["
                + "{\"time\":\"2026-12-11 10:00:00\",\"context\":\"快件已到达【医药大学南四公寓快递点】\"},"
                + "{\"time\":\"2026-12-10 20:00:00\",\"context\":\"快件已从【新乡转运中心】发出\"}]}";
        String r2 = KdExpress.parseQuery(multi, "yuantong");
        ok(r2.indexOf("快件已到达") >= 0, "第一条轨迹在");
        ok(r2.indexOf("新乡转运中心") >= 0, "第二条轨迹在");
        int a = r2.indexOf("10:00:00"), b = r2.indexOf("20:00:00");
        ok(a >= 0 && b > a, "最新一条在最前");

        System.out.println("[3] 异常返回给人话");
        String none = KdExpress.parseQuery("{\"message\":\"ok\",\"data\":[{\"context\":\"查无结果\"}]}", "yuantong");
        ok(none.indexOf("\"ok\":false") >= 0 && none.indexOf("还没") >= 0, "查无结果给出人话");
        String bad = KdExpress.parseQuery("{\"message\":\"参数错误\"}", "yuantong");
        ok(bad.indexOf("\"ok\":false") >= 0, "错误响应不崩");
        ok(KdExpress.parseQuery("", "x").indexOf("\"ok\":false") >= 0, "空响应不崩");

        System.out.println("[4] 转义处理");
        String esc = "{\"status\":\"200\",\"state\":\"1\",\"data\":[{\"time\":\"t\","
                + "\"context\":\"已签收\\\"本人签收\\\"\"}]}";
        String r3 = KdExpress.parseQuery(esc, "yuantong");
        ok(r3.indexOf("本人签收") >= 0, "转义引号里的内容不丢");

        System.out.println("\n结果: " + pass + " PASS / " + fail + " FAIL");
        if (fail > 0) System.exit(1);
    }
}
