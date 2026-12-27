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
            JSONArray courses = new JSONObject(json).getJSONArray("courses");
            for (int i = 0; i < courses.length(); i++) {
                JSONObject course = courses.getJSONObject(i);
                if (course.optString("name").isEmpty() || course.optJSONArray("weeks") == null
                        || course.optJSONArray("periods") == null || course.optInt("day") < 1 || course.optInt("day") > 7) return "";
            }
            return json;
        } catch (Exception invalid) { return ""; }
    }

    static synchronized boolean save(File dst, String json) {
        File tmp = new File(dst.getParentFile(), dst.getName() + ".part");
        try {
            if (json == null || json.isEmpty()) return false;
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(json.getBytes(StandardCharsets.UTF_8));
                out.getFD().sync();
            }
            return json.equals(read(tmp)) && tmp.renameTo(dst);
        } catch (IOException e) { return false; }
        finally { tmp.delete(); }
    }
}
