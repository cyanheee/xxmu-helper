package com.xxmu.helper;

import java.util.*;

/** 进程内队列。旧页面按序号领取与新页面批量领取共用同一把锁。 */
final class NativeEventQueue {
    private final LinkedHashMap<Long,String> events = new LinkedHashMap<>();
    private long seq, chars;
    synchronized void clear() { events.clear(); chars=0; }
    synchronized long enqueue(String quotedName, String args) {
        long id = ++seq;
        String json = "{\"seq\":"+id+",\"name\":"+quotedName+",\"args\":"+args+"}";
        events.put(id,json);
        chars += json.length();
        while (events.size()>200 || (chars>24L*1024*1024 && events.size()>1)) take(events.keySet().iterator().next());
        return id;
    }
    synchronized String take(long id) {
        String json = events.remove(id);
        if (json == null) return "";
        chars -= json.length();
        return json;
    }
    synchronized String poll() {
        String json = events.values().toString();
        clear();
        return json;
    }
    synchronized String names() {
        StringBuilder out = new StringBuilder("[");
        for (Map.Entry<Long,String> e:events.entrySet()) {
            if (out.length()>1) out.append(',');
            String json=e.getValue();
            out.append(json,0,json.indexOf(",\"args\":" )).append('}');
        }
        return out.append(']').toString();
    }
}
