package com.xxmu.helper;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.*;

final class ReminderScheduler {
    private static final String KEY = "xxmu_remind_list";
    private static final String PENDING = KEY + "_pending";
    private static final int FLAGS = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;

    private static PendingIntent alarm(Context ctx, String id) {
        Intent it = new Intent(ctx, ReminderReceiver.class).setAction("com.xxmu.helper.REMIND")
                .setData(Uri.parse("xxmu://remind/" + Uri.encode(id))).putExtra("id", id);
        return PendingIntent.getBroadcast(ctx, id.hashCode(), it, FLAGS);
    }

    private static SharedPreferences prefs(Context ctx) { return ctx.getSharedPreferences("xxmu", 0); }

    private static Map<String,JSONObject> parse(JSONArray items, boolean legacy, long after) throws Exception {
        Map<String,JSONObject> result = new LinkedHashMap<>();
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.getJSONObject(i);
            long at = item.getLong("at");
            if (at <= after) continue;
            String id = item.optString("id", "");
            if (legacy && id.isEmpty()) {
                id = "legacy:" + (i + 1);
                item.put("slot", i + 1);
            }
            if (id.trim().isEmpty() || id.length() > 256 || result.containsKey(id)) throw new IllegalArgumentException();
            String type = ReminderDiffEngine.kind(item.optString("type", item.optString("kind")));
            item.put("type", type).put("tab", ReminderDiffEngine.tab(item.optString("tab"), type));
            item.put("id", id).remove("hash");
            item.put("hash", Integer.toHexString(item.toString().hashCode()));
            result.put(id, item);
        }
        return result;
    }

    private static Map<String,String> signatures(Map<String,JSONObject> items) {
        Map<String,String> out = new LinkedHashMap<>();
        for (Map.Entry<String,JSONObject> entry : items.entrySet()) out.put(entry.getKey(), entry.getValue().toString());
        return out;
    }

    static synchronized JSONObject lookup(Context ctx, String id) {
        try { return parse(new JSONArray(prefs(ctx).getString(KEY, "[]")), true, 0).get(id); }
        catch (Exception invalid) { return null; }
    }

    static boolean cancelAll(Context ctx) {
        try { return new JSONObject(applyPlan(ctx, "{\"items\":[]}")).getBoolean("ok"); }
        catch (Exception e) { return false; }
    }

    static int schedule(Context ctx, String array) {
        try {
            JSONObject report = apply(ctx, new JSONArray(array), true, false);
            return report.getInt("scheduled") + report.getInt("kept");
        } catch (Exception e) { return 0; }
    }

    static synchronized void recoverPending(Context ctx) {
        if (prefs(ctx).contains(PENDING)) restore(ctx);
    }

    static synchronized void restore(Context ctx) {
        try { apply(ctx, new JSONArray(prefs(ctx).getString(PENDING, prefs(ctx).getString(KEY, "[]"))), true, true); }
        catch (Exception e) { android.util.Log.w("Reminders", "无法恢复提醒"); }
    }

    static String applyPlan(Context ctx, String json) {
        try { return apply(ctx, new JSONObject(json).getJSONArray("items"), false, false).toString(); }
        catch (Exception e) {
            return "{\"ok\":false,\"scheduled\":0,\"skipped\":0,\"failed\":1,\"errors\":[\"提醒计划无效或超出上限\"]}";
        }
    }

    private static synchronized JSONObject apply(Context ctx, JSONArray items, boolean legacy, boolean restore) throws Exception {
        SharedPreferences store = prefs(ctx);
        AlarmManager manager = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        Map<String,JSONObject> active = parse(new JSONArray(store.getString(KEY, "[]")), true, 0);
        Map<String,JSONObject> plan = parse(items, legacy, System.currentTimeMillis());
        int capped = ReminderDiffEngine.cap(plan, new Comparator<JSONObject>() {
            private int rank(JSONObject x) { return Arrays.asList("class","exam").contains(x.optString("type")) ? 0 : 1; }
            public int compare(JSONObject a, JSONObject b) {
                int delta = rank(a)-rank(b);
                return delta != 0 ? delta : Long.compare(a.optLong("at"), b.optLong("at"));
            }
        });
        boolean recovering = store.contains(PENDING);
        if (recovering) {
            for (Map.Entry<String,JSONObject> e : parse(new JSONArray(store.getString(PENDING,"[]")),true,0).entrySet())
                if (!active.containsKey(e.getKey()) && !plan.containsKey(e.getKey())) active.put(e.getKey(),e.getValue());
        }
        for (JSONObject item : plan.values()) {
            item.remove("slot");
            item.remove("hash");
            item.put("hash", Integer.toHexString(item.toString().hashCode()));
        }
        ReminderDiffEngine diff = new ReminderDiffEngine(signatures(active), signatures(plan), restore || recovering);
        int[] counts = new int[2];
        List<String> errors = diff.apply(active, plan, new ReminderDiffEngine.Operation() { public void run(String id) throws Exception {
            if (!store.edit().putString(PENDING, new JSONArray(plan.values()).toString())
                    .putString(KEY, new JSONArray(active.values()).toString()).commit()) throw new java.io.IOException();
        } }, new ReminderDiffEngine.Operation() { public void run(String id) throws Exception {
            long at = plan.get(id).getLong("at");
            PendingIntent pi = alarm(ctx, id);
            if (!set(manager, at, pi)) counts[1]++;
            counts[0]++;
            cancelLegacy(ctx, manager, active.get(id));
        } }, new ReminderDiffEngine.Operation() { public void run(String id) throws Exception {
            manager.cancel(alarm(ctx, id));
            cancelLegacy(ctx, manager, active.get(id));
        } });
        SharedPreferences.Editor result = store.edit().putString(KEY, new JSONArray(active.values()).toString());
        if (errors.isEmpty()) result.remove(PENDING);
        if (!result.commit()) errors.add("提醒清单写入失败");
        return new JSONObject().put("ok", errors.isEmpty()).put("scheduled", counts[0]).put("inexact", counts[1])
                .put("kept", diff.toKeep.size()).put("capped", capped).put("skipped", items.length() - plan.size())
                .put("failed", errors.size()).put("errors", new JSONArray(errors));
    }

    private static void cancelLegacy(Context ctx, AlarmManager manager, JSONObject old) {
        if (old == null || !old.has("slot")) return;
        PendingIntent pi = PendingIntent.getBroadcast(ctx, old.optInt("slot"), new Intent(ctx, ReminderReceiver.class),
                PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE);
        if (pi != null) manager.cancel(pi);
    }

    private static boolean set(AlarmManager manager, long at, PendingIntent pi) {
        if (Build.VERSION.SDK_INT < 31 || manager.canScheduleExactAlarms()) {
            try {
                manager.setAlarmClock(new AlarmManager.AlarmClockInfo(at, null), pi);
                return true;
            } catch (RuntimeException unsupported) {
                try {
                    manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
                    return true;
                } catch (RuntimeException unavailable) { /* 继续尝试非精确提醒 */ }
            }
        }
        manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        return false;
    }
}
