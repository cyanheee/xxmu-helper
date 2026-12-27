package com.xxmu.helper;

import java.io.*;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONObject;

final class ScheduleStore {
    // 清空后保留 PC 文件，但只有后续重新推送的版本才参与自动导入。
    private static String version(File f) { return f.lastModified() + ":" + f.length(); }

    static boolean hideExisting(android.content.Context ctx, File... files) {
        android.content.SharedPreferences.Editor edit = ctx.getSharedPreferences("external_versions", 0).edit().clear();
        for (File f : files) if (f.isFile()) edit.putString(f.getName(), version(f));
        return edit.commit();
    }

    static boolean visible(android.content.Context ctx, File f) {
        return !version(f).equals(ctx.getSharedPreferences("external_versions", 0).getString(f.getName(), ""));
    }

    static String read(File file) {
        if (!file.isFile() || file.length() > 8 * 1024 * 1024) return "";
        try (DataInputStream in = new DataInputStream(new FileInputStream(file))) {
            byte[] bytes = new byte[(int) file.length()];
            in.readFully(bytes);
            String json = new String(bytes, StandardCharsets.UTF_8);
            JSONObject root = new JSONObject(json);
            JSONArray courses = root.getJSONArray("courses");
            boolean hasWeeks = false;
            for (int i = 0; i < courses.length(); i++) {
                JSONObject course = courses.getJSONObject(i);
                if (!(course.opt("name") instanceof String) || course.optString("name").trim().isEmpty() || course.optJSONArray("weeks") == null
                        || course.optJSONArray("periods") == null || !SchedulePolicy.slot(course.opt("day"),7)) return "";
                if (!validSlots(course.getJSONArray("weeks"), 53)
                        || !validSlots(course.getJSONArray("periods"), 24)
                        || course.getJSONArray("periods").length()==0) return "";
                hasWeeks |= course.getJSONArray("weeks").length()>0;
            }
            return SchedulePolicy.accept(courses.length(), hasWeeks, Boolean.TRUE.equals(root.opt("authoritativeEmpty")), false) ? json : "";
        } catch (Exception invalid) { return ""; }
    }

    private static boolean validSlots(JSONArray slots, int max) {
        for (int i=0;i<slots.length();i++) if (!SchedulePolicy.slot(slots.opt(i),max)) return false;
        return true;
    }

    static synchronized boolean save(File dst, String json) {
        File tmp = new File(dst.getParentFile(), dst.getName() + ".part");
        try {
            if (json == null || json.isEmpty()) return false;
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(json.getBytes(StandardCharsets.UTF_8));
                out.getFD().sync();
            }
            String previous = read(dst);
            if (!previous.isEmpty() && new JSONObject(previous).getJSONArray("courses").length()>0) {
                File backup = new File(dst + ".bak");
                File staging = new File(backup + ".part");
                try {
                    try (FileOutputStream out = new FileOutputStream(staging)) {
                        out.write(previous.getBytes(StandardCharsets.UTF_8));
                        out.getFD().sync();
                    }
                    if (!previous.equals(read(staging)) || !staging.renameTo(backup)) return false;
                } finally { staging.delete(); }
                JSONObject next = new JSONObject(json);
                if (!SchedulePolicy.accept(next.getJSONArray("courses").length(),true,
                        Boolean.TRUE.equals(next.opt("authoritativeEmpty")),true)) return false;
            }
            return json.equals(read(tmp)) && tmp.renameTo(dst);
        } catch (Exception e) { return false; }
        finally { tmp.delete(); }
    }
}
