package com.xxmu.helper;

final class SchedulePolicy {
    static boolean slot(Object n,int max) {
        return n instanceof Number && ((Number)n).doubleValue()==((Number)n).intValue()
                && ((Number)n).intValue()>0 && ((Number)n).intValue()<=max;
    }
    static boolean accept(int count, boolean weeks, boolean authoritative, boolean existing) {
        return authoritative || (count==0 ? !existing : weeks);
    }
}
