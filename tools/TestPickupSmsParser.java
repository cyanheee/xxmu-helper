package com.xxmu.helper;

/** PickupSmsParser 离线单测：javac 编译后用 java 直接跑，无需设备。 */
public final class TestPickupSmsParser {
    static int pass = 0, fail = 0;
    static void ok(boolean cond, String name) {
        if (cond) { pass++; System.out.println("  [PASS] " + name); }
        else { fail++; System.out.println("  [FAIL] " + name); }
    }
    static void eq(String got, String want, String name) {
        ok(want.equals(got), name + "  (got=" + got + " want=" + want + ")");
    }

    public static void main(String[] args) {
        System.out.println("[1] 取件短信识别");
        ok(PickupSmsParser.isPickup("【菜鸟】您的包裹已到菜鸟驿站，取件码 7-2-3312，请及时领取"), "菜鸟取件短信命中");
        ok(PickupSmsParser.isPickup("【丰巢】您的快递已存入丰巢快递柜，取件码 8821"), "丰巢命中");
        ok(PickupSmsParser.isPickup("【京东物流】包裹已到京东派，提货码 3-14-02"), "京东命中");
        ok(!PickupSmsParser.isPickup("【银行】您的验证码是 123456，请勿泄露"), "验证码排除");
        ok(!PickupSmsParser.isPickup("【淘宝】您的优惠劵已到账，点击退订回N"), "营销排除");
        ok(!PickupSmsParser.isPickup("短"), "过短排除");

        System.out.println("[2] 平台识别");
        eq(PickupSmsParser.platformOf("【拼多多】取件码 1234"), "pdd", "拼多多");
        eq(PickupSmsParser.platformOf("【菜鸟】取件码 7-2-3312"), "tb", "菜鸟→淘宝");
        eq(PickupSmsParser.platformOf("【京东物流】提货码 3-14-02"), "jd", "京东");
        eq(PickupSmsParser.platformOf("【中通快递】取件码 556677"), "", "纯快递公司→通用");

        System.out.println("[3] 物流公司识别");
        eq(PickupSmsParser.courierOf("京东物流包裹"), "京东物流", "京东物流长名优先");
        eq(PickupSmsParser.courierOf("中通快递取件"), "中通", "中通");
        eq(PickupSmsParser.courierOf("丰巢快递柜"), "丰巢", "丰巢");
        eq(PickupSmsParser.courierOf("圆通速递"), "圆通", "圆通");

        System.out.println("[4] 取件码提取");
        eq(PickupSmsParser.codeOf("取件码：7-2-3312，请及时领取"), "7-2-3312", "显式货架码");
        eq(PickupSmsParser.codeOf("您的取件码为8821"), "8821", "显式纯数字码");
        eq(PickupSmsParser.codeOf("提货码: 3-14-02"), "3-14-02", "提货码");
        eq(PickupSmsParser.codeOf("凭取件码 CS20332488535648960A 取件"), "CS20332488535648960A", "单号式码");

        System.out.println("[5] 地点提取");
        eq(PickupSmsParser.placeOf("包裹已到菜鸟驿站三号公寓"), "菜鸟驿站三号公寓", "驿站");
        eq(PickupSmsParser.placeOf("已存入丰巢快递柜东门"), "丰巢快递柜东门", "快递柜");
        // v2.22.5：卡片式 5G 消息（联通「取件提醒」）的格式
        eq(PickupSmsParser.placeOf("取件地址 医药大学南四公寓快递点 快递公司 圆通快递"),
                "医药大学南四公寓快递点", "卡片消息·快递点不带后续字段");

        System.out.println("[5b] 卡片式取件提醒（用户真机实拍格式）");
        {
            String card = "【取件提醒】取件码 24-2-11001 快递单号 尾号9487 "
                    + "取件地址 医药大学南四公寓快递点 快递公司 圆通快递";
            PickupSmsParser.Row cr = PickupSmsParser.parse(card);
            ok(cr != null, "卡片消息识别为取件短信");
            if (cr != null) {
                eq(cr.code, "24-2-11001", "卡片取件码");
                eq(cr.courier, "圆通", "卡片快递公司");
                eq(cr.place, "医药大学南四公寓快递点", "卡片取件地址");
                eq(cr.tail, "9487", "卡片单号尾号");
            }
            eq(PickupSmsParser.codeOf("取件码 24-2-11001 快递单号 尾号9487"), "24-2-11001", "卡片码不被尾号抢走");
            eq(PickupSmsParser.tailOf("取件码 24-2-11001 快递单号 尾号9487"), "9487", "尾号单独提取");
            eq(PickupSmsParser.tailOf("取件码 24-2-11001"), "", "没有尾号时为空");
        }

        System.out.println("[6] 整条解析");
        PickupSmsParser.Row r = PickupSmsParser.parse("【菜鸟】您的包裹已到菜鸟驿站三号公寓，取件码 7-2-3312，中通快递");
        ok(r != null, "解析出 Row");
        if (r != null) {
            eq(r.plat, "tb", "平台 tb");
            eq(r.courier, "中通", "公司中通");
            eq(r.code, "7-2-3312", "取件码");
            ok(r.place.contains("驿站"), "地点含驿站");
        }
        ok(PickupSmsParser.parse("【银行】验证码 123456") == null, "非取件短信返回 null");

        System.out.println("\n结果: " + pass + " PASS / " + fail + " FAIL");
        if (fail > 0) System.exit(1);
    }
}
