package com.xxmu.helper;

final class LoginJudge {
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
