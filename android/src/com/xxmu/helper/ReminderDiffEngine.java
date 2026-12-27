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

    interface Operation { void run(String id) throws Exception; }

    <T> List<String> apply(Map<String,T> active, Map<String,T> plan, Operation arm, Operation cancel) {
        List<String> failed = new ArrayList<>();
        for (String id : toAddOrUpdate) {
            try {
                arm.run(id);
                active.put(id, plan.get(id));
            } catch (Exception e) { failed.add(id); }
        }
        for (String id : toCancel) {
            try {
                cancel.run(id);
                active.remove(id);
            } catch (Exception e) { failed.add(id); }
        }
        return failed;
    }
}
