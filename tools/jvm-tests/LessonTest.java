package com.xxmu.helper;
import java.util.*;
import java.nio.file.*;

final class LessonTest {
    public static void main(String[] args)throws Exception{
        for(String file:Arrays.asList("tests/shared-fixtures/lesson-ops-cases.json",args[0],"tests/shared-fixtures/lesson-ops-extended.json")){
            if(file.endsWith("extended.json")&&!Files.exists(Paths.get(file)))continue;
            Map<?,?> data=(Map<?,?>)TestJson.read(Paths.get(file)), cal=(Map<?,?>)data.get("calendar");
            for(Object row:(List<?>)data.get("cases")){
                Map<?,?> test=(Map<?,?>)row;
                List<WidgetOps.Course> base=new ArrayList<>();
                for(Object obj:(List<?>)test.get("inputCourses")){
                    Map<?,?> m=(Map<?,?>)obj;
                    WidgetOps.Course c=WidgetOps.make(WidgetOps.text(m,"name"),WidgetOps.text(m,"room"),WidgetOps.index(m.get("day"),7),WidgetOps.range(m.get("weeks"),60),WidgetOps.range(m.get("periods"),14));
                    c.ref=WidgetOps.text(m,"courseRef","courseId","id");c.teacher=WidgetOps.text(m,"teacher");base.add(c);
                }
                Object ops=test.get("ops"); if(ops instanceof String)ops=new TestJson((String)ops).value();
                List<WidgetOps.Course> result;
                boolean rejected=false;
                try{result=WidgetOps.apply(base,ops,WidgetOps.text(cal,"owner"),WidgetOps.text(cal,"termId"),WidgetOps.text(cal,"startDate"),WidgetOps.index(cal.get("totalWeeks"),60));}
                catch(IllegalArgumentException e){rejected=true;result=base;}
                assert rejected==Boolean.TRUE.equals(test.get("rejected")):test;
                List<String> summary=new ArrayList<>();
                for(WidgetOps.Course c:result) for(int w:c.weeks)summary.add(c.name+":"+w+":"+c.day+":"+c.periods[0]+"-"+c.periods[c.periods.length-1]);
                List<String> expected=new ArrayList<>();for(Object s:(List<?>)test.get("expectedInstancesSummary"))expected.add(s.toString());
                Collections.sort(summary);Collections.sort(expected);assert summary.equals(expected):test+" -> "+summary;
            }
            System.out.println(file+" : "+((List<?>)data.get("cases")).size());
        }
    }
}
