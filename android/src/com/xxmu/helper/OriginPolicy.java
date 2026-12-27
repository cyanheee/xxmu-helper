package com.xxmu.helper;

import java.net.URI;
import java.util.Locale;

final class OriginPolicy {
    enum Redirect { KEEP, DROP_HEADERS, FOLLOW_WITHOUT_BODY, BLOCK }
    private OriginPolicy() {}

    static String origin(String url) {
        try {
            URI u = new URI(url);
            String scheme = u.getScheme().toLowerCase(Locale.ROOT);
            if (!scheme.equals("https") && !scheme.equals("http")) return "";
            int port = u.getPort();
            if (u.getRawUserInfo() != null || u.getHost() == null || port == 0 || port > 65535
                    || u.getRawAuthority().endsWith(":")) return "";
            boolean standard = port < 0 || port == (scheme.equals("https") ? 443 : 80);
            return scheme + "://" + u.getHost().toLowerCase(Locale.ROOT) + (standard ? "" : ":" + port);
        } catch (Exception invalid) { return ""; }
    }

    static boolean domain(String url, String root) {
        String o = origin(url);
        if (o.isEmpty()) return false;
        String h = URI.create(o).getHost();
        return h.equals(root) || h.endsWith("." + root);
    }

    static boolean isSchoolDomain(String url) {
        return domain(url, "hamu.edu.cn") || domain(url, "xxmu.edu.cn");
    }

    static boolean isAllowedExternalSubresource(String url, String method) {
        if (!"GET".equals(method) || !origin(url).startsWith("https://")) return false;
        String path = URI.create(url).getPath().toLowerCase(Locale.ROOT);
        return path.equals("/v1/photo") || path.matches(".*\\.(png|jpe?g|gif|webp|ico|woff2?|ttf|mp3|mp4|webm)");
    }

    static String business(String url) {
        String o = origin(url);
        if (!o.startsWith("https://") || URI.create(o).getPort() != -1) return "";
        if (o.equals("https://m.pinduoduo.net")) return "pinduoduo.com";
        if (isSchoolDomain(o)) return "school";
        for (String root : new String[]{"chaoxing.com", "chaoxing.cn", "qiekj.com", "kuaidi100.com",
                "pinduoduo.com", "yangkeduo.com", "cainiao.com", "taobao.com", "jd.com", "yuketang.cn", "xiqueer.com", "zhihuishu.com"}) {
            if (domain(o, root)) return root;
        }
        return "";
    }

    static boolean isCookieAllowedForTarget(String source, String target) {
        if (source == null || business(target).isEmpty()) return false;
        if (!source.contains("://")) source = "https://" + (source.startsWith(".") ? source.substring(1) : source);
        return origin(target).equals(origin(source));
    }

    static Redirect redirectPolicy(String oldUrl, String next, String method, boolean body) {
        return redirectPolicy(oldUrl, next, method, body, 307);
    }

    static Redirect redirectPolicy(String oldUrl, String next, String method, boolean body, int code) {
        String a = origin(oldUrl), b = origin(next);
        if (a.isEmpty() || b.isEmpty() || (a.startsWith("https:") && b.startsWith("http:"))) return Redirect.BLOCK;
        if (code == 303 || ((code == 301 || code == 302) && !"GET".equalsIgnoreCase(method)
                && !"HEAD".equalsIgnoreCase(method))) return Redirect.FOLLOW_WITHOUT_BODY;
        if (a.equals(b)) return Redirect.KEEP;
        return body ? Redirect.BLOCK : Redirect.DROP_HEADERS;
    }
}
