package com.xxmu.helper;

import java.util.*;

final class ReminderDiffEngine {
    final Set<String> toAddOrUpdate = new LinkedHashSet<>();
    final Set<String> toKeep = new LinkedHashSet<>();
    final Set<String> toCancel = new LinkedHashSet<>();

    ReminderDiffEngine(Map<String,String> old, Map<String,String> plan, boolean restore) {
        for (String id : plan.keySet()) {
            if (!restore && plan.get(id).equals(old.get(id))) toKeep.add(id);
            else toAddOrUpdate.add(id);
        }
        toCancel.addAll(old.keySet());
        toCancel.removeAll(plan.keySet());
    }

    static String kind(String k) {
        if ("work".equals(k)) return "hw";
        return Arrays.asList("exam","hw","todo").contains(k) ? k : "class";
    }
    static String tab(String value, String type) {
        return Arrays.asList("kb","learn","campus","wiki","kd").contains(value) ? value :
                ("class".equals(kind(type)) ? "kb" : "learn");
    }
    static <T> int cap(Map<String,T> plan, Comparator<T> order) {
        List<T> sorted = new ArrayList<>(plan.values());
        Collections.sort(sorted, order);
        int extra = Math.max(0, sorted.size()-500);
        if (extra > 0) plan.values().retainAll(sorted.subList(0,500));
        return extra;
    }
    interface Operation { void run(String id) throws Exception; }

    <T> List<String> apply(Map<String,T> active, Map<String,T> plan, Operation prepare, Operation arm, Operation cancel) {
        List<String> failed = new ArrayList<>();
        try { prepare.run(""); }
        catch (Exception error) { return new ArrayList<>(Collections.singletonList("提醒计划写入失败")); }
        for (String id : toAddOrUpdate) {
            try {
                arm.run(id);
                active.put(id, plan.get(id));
            } catch (Exception e) { failed.add(id); }
        }
        if (!failed.isEmpty()) return failed;
        for (String id : toCancel) {
            try {
                cancel.run(id);
                active.remove(id);
            } catch (Exception e) { failed.add(id); }
        }
        return failed;
    }
}
