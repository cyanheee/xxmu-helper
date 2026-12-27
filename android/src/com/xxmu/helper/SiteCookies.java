package com.xxmu.helper;

import android.webkit.CookieManager;
import java.net.URI;
import java.util.LinkedHashSet;
import java.util.Set;

final class SiteCookies {
    static boolean clear(String domain) {
        try {
            String url = domain.contains("://") ? domain : "https://" + domain.replaceFirst("^\\.", "");
            if (OriginPolicy.business(url).isEmpty()) return false;
            String origin = OriginPolicy.origin(url);
            String host = URI.create(origin).getHost();
            Set<String> paths = new LinkedHashSet<>();
            for (String path : new String[]{"/", "/cas", "/student", "/frame", "/login", "/api", "/visit", URI.create(url).getRawPath()}) {
                while (path.length() > 1 && path.matches("/[a-zA-Z0-9_./-]+")) {
                    paths.add(path);
                    paths.add(path + "/");
                    path = path.substring(0, path.lastIndexOf('/'));
                }
            }
            paths.add("/");
            CookieManager cm = CookieManager.getInstance();
            for (String path : paths) {
                String cookies = cm.getCookie(origin + path);
                if (cookies == null) continue;
                for (String pair : cookies.split(";")) {
                    String name = pair.split("=", 2)[0].trim();
                    if (name.isEmpty()) continue;
                    String erase = name + "=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; Path=" + path;
                    cm.setCookie(origin + path, erase);
                    String parent = host;
                    while (!OriginPolicy.business("https://" + parent).isEmpty()) {
                        cm.setCookie(origin + path, erase + "; Domain=." + parent);
                        parent = parent.substring(parent.indexOf('.') + 1);
                    }
                }
            }
            cm.flush();
            for (String path : paths) {
                String remaining = cm.getCookie(origin + path);
                if (remaining != null && !remaining.isEmpty()) return false;
            }
            return true;
        } catch (Exception e) { return false; }
    }
}
