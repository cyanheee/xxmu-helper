package com.xxmu.helper;

final class LoginJudge {
    static String probe(String code, boolean data, boolean success, boolean network) {
        if (network) return "雨课堂网络异常或超时";
        if ("80005".equals(code)) return "雨课堂登录已失效，请重新登录";
        if ("40000".equals(code)) return "雨课堂请求参数错误";
        if ("50000".equals(code)) return "雨课堂服务器异常";
        if (("0".equals(code) && data) || (success && (code.isEmpty() || "0".equals(code)))) return "";
        return "还没有确认雨课堂登录状态，请检查所选区域";
    }

    static String status(boolean completed, boolean verified, String account) {
        if (!completed) return "cancelled";
        if (!verified) return "unverified";
        return account == null || account.isEmpty() ? "SESSION_OK" : "ACCOUNT_CONFIRMED";
    }

    static boolean successful(String status) {
        return "SESSION_OK".equals(status) || "ACCOUNT_CONFIRMED".equals(status);
    }

    // 只对已验证的受保护页面调用；忽略输入框和脚本中的历史值。
    static String account(String html) {
        String text = html.replaceAll("(?is)<(script|style)\\b[^>]*>.*?</\\1>", " ").replaceAll("<[^>]*>", " ");
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("学号[ ：:]*([0-9]{8,15})(?![0-9])").matcher(text);
        if (!m.find()) return "";
        String id = m.group(1);
        return m.find() ? "" : id;
    }
}
