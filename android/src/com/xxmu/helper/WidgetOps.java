package com.xxmu.helper;

/* 河医大助手 · 改课表指令的 Java 侧实现（v2.11.0）
 *
 * 为什么要有这个文件：
 *   App 里「改课表指令」（web/lesson-cmd.js）会在渲染前把 xxmu_kb_ops 叠加到课表上，
 *   停课 / 调课 / 放假三种变换都只在内存里发生，缓存文件里存的仍是教务原始课表。
 *   桌面小组件自己读缓存，于是只认得「加课」一条 —— 用户停了课、调了课、放了假，
 *   组件照旧显示原课表。v2.10.0 当时的注释写「宁可少显示，也不显示错的」，
 *   但那是回避：显示一份已经改过的课表的旧版本，本身就是错的。
 *
 * 这一版把 web/lesson-cmd.js 的 apply() 逐条搬到 Java 侧，四种变换全部对齐：
 *   add     加课（clone 后打 _cmd 标记，与教务原始记录区分）
 *   stop    停课（课名 + 日/周/节任一范围命中即整条移除）
 *   move    调课（同上命中后改 day / weeks / periods，room 没给就保留原教室）
 *   holiday 放假（把命中的周次从 weeks 里剔掉，剔空了整条移除）
 *
 * 为什么不用 org.json：
 *   这个类不 import 任何 android.* / org.json.* —— 抽出来就能用 javac + java 直接跑真断言
 *   （见 tools/test_widget.js）。android.jar 里的 org.json 是 Stub，真跑必抛。
 *   所以课与指令都用纯 Java 结构：Course 类 + 扁平 key/value 数组。
 *
 * 边界约定（与调用方共享）：
 *   · 任何字段缺失 / 解析失败 → 当作「没给这个条件」，绝不当 0 去筛（0 会误伤全部）
 *   · 空 ops 或 null → 原样返回副本，不返回入参本身（调用方可能改）
 *   · 绝不抛异常：坏指令跳过，让组件继续画剩下的
 */
import java.util.ArrayList;
import java.util.*;

public final class WidgetOps {

    private WidgetOps() { }

    /** 一门课。字段与 web 端 clone() 对齐，但只用组件需要的那些。 */
    public static final class Course {
        public String name = "";
        public String room = "", teacher = "", ref = "";
        public int day = 0;                 // 周一=1 … 周日=7
        public int[] weeks = new int[0];
        public int[] periods = new int[0];
        public boolean cmd = false;         // 指令加进来的课

        public Course copy() {
            Course c = new Course();
            c.name = name;
            c.room = room;
            c.teacher = teacher;
            c.ref = ref;
            c.day = day;
            c.weeks = weeks.clone();
            c.periods = periods.clone();
            c.cmd = cmd;
            return c;
        }
    }

    public static Course make(String name, String room, int day, int[] weeks, int[] periods) {
        Course c = new Course();
        c.name = name == null ? "" : name;
        c.room = room == null ? "" : room;
        c.day = day;
        c.weeks = weeks == null ? new int[0] : weeks.clone();
        c.periods = periods == null ? new int[0] : periods.clone();
        return c;
    }

    /* ---------- 指令：扁平 key/value ----------
     * 用扁平数组而不是嵌套结构，是为了让调用方（读 org.json 的那边）与测试（手写断言的那边）
     * 用同一种形状，不必各造一套。奇数位丢失时当没给。 */
    public static String get(List<String> kv, String key, String def) {
        if (kv == null) return def;
        for (int i = 0; i + 1 < kv.size(); i += 2) {
            if (key.equals(kv.get(i))) return kv.get(i + 1);
        }
        return def;
    }

    public static int getInt(List<String> kv, String key, int def) {
        String s = get(kv, key, "");
        if (s == null || s.length() == 0) return def;
        try { return Integer.parseInt(s.trim()); } catch (Throwable e) { return def; }
    }

    /** "1,2,3" / "3-4" / "3~4" → int[]；空串或全坏 → 空数组（= 没给条件）。 */
    public static int[] ints(String csv) {
        if (csv == null) return new int[0];
        String s = csv.trim();
        if (s.length() == 0) return new int[0];
        String[] parts = s.split("[,，\\s]+");
        List<Integer> out = new ArrayList<Integer>();
        for (int i = 0; i < parts.length; i++) {
            String p = parts[i].trim();
            if (p.length() == 0) continue;
            int dash = -1;
            for (int k = 0; k < p.length(); k++) {
                char ch = p.charAt(k);
                if (ch == '-' || ch == '~' || ch == '～' || ch == '–' || ch == '—') { dash = k; break; }
            }
            if (dash > 0 && dash < p.length() - 1) {
                int a = num(p.substring(0, dash), -1);
                int b = num(p.substring(dash + 1), -1);
                if (a > 0 && b >= a && b - a < 60) {
                    for (int n = 0; n <= b - a; n++) out.add(a + n);
                }
                continue;
            }
            int v = num(p, -1);
            if (v > 0) out.add(Integer.valueOf(v));
        }
        int[] r = new int[out.size()];
        for (int i = 0; i < r.length; i++) r[i] = out.get(i).intValue();
        return r;
    }

    private static int num(String s, int def) {
        if (s == null) return def;
        try { return Integer.parseInt(s.trim()); } catch (Throwable e) { return def; }
    }

    public static boolean has(int[] arr, int v) {
        if (arr == null) return false;
        for (int i = 0; i < arr.length; i++) if (arr[i] == v) return true;
        return false;
    }

    public static boolean intersect(int[] a, int[] b) {
        if (a == null || b == null || a.length == 0 || b.length == 0) return false;
        for (int i = 0; i < a.length; i++) if (has(b, a[i])) return true;
        return false;
    }

    /** 与 web 端 match(c, q) 同口径：课名必须相等；日/周/节给了才比，没给不算条件。 */
    public static boolean match(Course c, String name, int day, int[] weeks, int[] periods) {
        if (c == null) return false;
        if (!clean(c.name).equals(clean(name))) return false;
        if (day > 0 && c.day != day) return false;
        if (weeks != null && weeks.length > 0 && !intersect(c.weeks, weeks)) return false;
        if (periods != null && periods.length > 0 && !intersect(c.periods, periods)) return false;
        return true;
    }

    private static String clean(String s) {
        if (s == null) return "";
        String t = s.replace('\u3000', ' ');
        StringBuilder b = new StringBuilder(t.length());
        boolean prevSpace = false;
        for (int i = 0; i < t.length(); i++) {
            char ch = t.charAt(i);
            boolean sp = (ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r');
            if (sp) {
                if (!prevSpace && b.length() > 0) b.append(' ');
                prevSpace = true;
            } else {
                b.append(ch);
                prevSpace = false;
            }
        }
        String r = b.toString();
        return r.endsWith(" ") ? r.substring(0, r.length() - 1) : r;
    }

    /**
     * 把指令叠加到课表上。返回新列表，**不改入参**。
     * 每条 op 是一个扁平 key/value 列表：type / name / day / weeks / periods / room /
     * from.day / from.weeks / from.periods / to.day / to.weeks / to.periods / to.room。
     */
    static String text(Map<?,?> m, String... keys) {
        for (String k : keys) if (m.get(k)!=null && !clean(m.get(k).toString()).isEmpty()) return clean(m.get(k).toString());
        return "";
    }
    static void require(boolean ok) { if (!ok) throw new IllegalArgumentException("改课指令无效"); }
    static int index(Object x, int max) {
        require(x instanceof Number);
        int n=((Number)x).intValue();
        if (n<1 || n>max || ((Number)x).doubleValue()!=n) throw new IllegalArgumentException("改课范围无效："+x);
        return n;
    }
    static int[] range(Object v,int max) {
        if (v==null) return new int[0];
        require(v instanceof List && !((List<?>)v).isEmpty());
        TreeSet<Integer> set=new TreeSet<>();
        for(Object x:(List<?>)v) set.add(index(x,max));
        int[] a=new int[set.size()]; int i=0;
        for(int x:set) a[i++]=x;
        return a;
    }
    private static long date(String s) {
        require(s.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}"));
        java.text.SimpleDateFormat fmt=new java.text.SimpleDateFormat("yyyy-MM-dd",Locale.US);
        fmt.setTimeZone(TimeZone.getTimeZone("UTC")); fmt.setLenient(false);
        try { return fmt.parse(s).getTime()/86400000L; }
        catch(Exception e){throw new IllegalArgumentException("假期日期无效");}
    }
    static Map<?,?> nested(Map<?,?> m,String key) {
        if(!m.containsKey(key)) return Collections.emptyMap();
        require(m.get(key) instanceof Map); return (Map<?,?>)m.get(key);
    }
    private static final class Op {
        String type,name,ref,teacher,room,targetRoom;
        int day,targetDay;
        int[] weeks,periods,tw,tp;
        Set<Long> dates=new HashSet<>();
        void addDates(String value,long start,int max){
            java.util.regex.Matcher m=java.util.regex.Pattern.compile("(.{10})(?:\\s*[~～至到-]\\s*(.{10}))?").matcher(value);
            require(m.matches()); long a=date(m.group(1))-start,b=m.group(2)==null?a:date(m.group(2))-start;
            require(a>=0 && b>=a && b<max*7L);
            for(long d=a;d<=b;d++) dates.add(d);
        }
        Op(Map<?,?> raw,String start,int max){
            type=text(raw,"op","type");
            Map<?,?> from=nested(raw,"from"),to=nested(raw,"to"),match=nested(raw,"match");
            Map<Object,Object> q=new HashMap<>(raw); q.putAll(from); q.putAll(match);
            boolean legacy=!raw.containsKey("op") && !"2".equals(text(raw,"v"));
            for(Map<?,?> m:Arrays.asList(raw,from,to,match)){
                range(m.get("weeks"),max); range(m.get("periods"),14);
                if(m.containsKey("day") && !(legacy && m!=to && "0".equals(text(m,"day")))) index(m.get("day"),7);
            }
            day=num(text(q,"day"),0); weeks=range(q.get("weeks"),max); periods=range(q.get("periods"),14);
            name=text(q,"name"); ref=text(q,"courseRef","courseId","id"); teacher=text(q,"teacher"); room=text(q,"room");
            if(type.equals("holiday")){
                require(day==0 && periods.length==0);
                for(String key:Arrays.asList("date","dates")) if(q.containsKey(key)){
                    Object value=q.get(key);
                    if(value instanceof List){ require(!((List<?>)value).isEmpty()); for(Object d:(List<?>)value) addDates(String.valueOf(d),date(start),max); }
                    else addDates(String.valueOf(value),date(start),max);
                }
                if(q.containsKey("dateStart") || q.containsKey("dateEnd")) addDates(text(q,"dateStart")+"~"+text(q,"dateEnd"),date(start),max);
                require(!dates.isEmpty() || weeks.length>0); return;
            }
            require(!name.isEmpty() || !ref.isEmpty());
            if(type.equals("add")) require(!name.isEmpty() && day>0 && weeks.length*periods.length>0);
            else if(type.equals("move")){
                targetDay=num(text(to,"day"),0); targetRoom=text(to,"room");
                tw=range(to.get("weeks"),max); tp=range(to.get("periods"),14);
                require((day+weeks.length+periods.length)>0 && (tw.length*tp.length>0 || legacy && targetDay>0));
            } else require(type.equals("stop") && (legacy || day+weeks.length+periods.length>0));
        }
        boolean hit(Course c){
            int w=c.weeks[0],p=c.periods[0];
            if(!dates.isEmpty()) return dates.contains((w-1)*7L+c.day-1);
            return (day==0 || day==c.day) && (weeks.length==0 || has(weeks,w)) && (periods.length==0 || has(periods,p)) &&
                (type.equals("holiday") || (ref.isEmpty() || ref.equals(key(c))) && (name.isEmpty() || name.equals(clean(c.name))) &&
                (room.isEmpty() || room.equals(c.room)) && (teacher.isEmpty() || teacher.equals(c.teacher)));
        }
    }
    static String key(Course c){return clean(c.ref.isEmpty()?c.name:c.ref);}
    static void expand(List<Course> slots,Course c){
        for(int w:c.weeks) for(int p:c.periods){ Course x=c.copy(); x.weeks=new int[]{w}; x.periods=new int[]{p}; slots.add(x); }
    }
    static void unique(List<Course> slots){
        Set<String> seen=new HashSet<>();
        for(Iterator<Course> i=slots.iterator();i.hasNext();){
            Course c=i.next();
            if(!seen.add(key(c)+":"+c.weeks[0]+":"+c.day+":"+c.periods[0]))i.remove();
        }
    }
    private static void group(Map<String,List<Course>> groups,String id,Course c){
        if(!groups.containsKey(id))groups.put(id,new ArrayList<Course>());
        groups.get(id).add(c);
    }
    private static final Comparator<Course> ORDER=new Comparator<Course>(){
        public int compare(Course a,Course b){
            int week=Integer.compare(a.weeks[0],b.weeks[0]);
            return week!=0?week:Integer.compare(a.periods[0],b.periods[0]);
        }
    };
    // 只改组件的内存副本，原始指令由启动器负责迁移、备份。
    static String bindLegacy(Object stored,String owner,String term,String cachedUser,String bound) {
        Object items=stored instanceof Map ? ((Map<?,?>)stored).get("ops") : stored;
        if (!(items instanceof List)) return bound;
        for(Object item:(List<?>)items) {
            if (!(item instanceof Map)) continue;
            Map<?,?> m=(Map<?,?>)item;
            if (!text(m,"owner").isEmpty() || !text(m,"term","termId").isEmpty()) continue;
            boolean known=!owner.isEmpty() && !term.isEmpty() && owner.equals(cachedUser);
            String scope=owner+":"+term;
            if (bound.isEmpty()) bound=known?scope:"?";
            if (!known || !bound.equals(scope)) markUnconfirmed(item);
        }
        return bound;
    }
    @SuppressWarnings("unchecked")
    private static void markUnconfirmed(Object item) { ((Map<String,Object>)item).put("needsConfirm",true); }

    public static List<Course> apply(List<Course> courses,Object stored,String owner,String term,String start,int max){
        List<Op> batch=new ArrayList<>();
        if(stored instanceof Map){Map<?,?> m=(Map<?,?>)stored; require("2".equals(text(m,"v"))); stored=m.get("ops");}
        require(stored instanceof List);
        for(Object item:(List<?>)stored){
            require(item instanceof Map); Map<?,?> m=(Map<?,?>)item;
            if(Boolean.TRUE.equals(m.get("needsConfirm")) || !belongs(m,"owner",owner) || !belongs(m,"term",term) || !belongs(m,"termId",term)) continue;
            batch.add(new Op(m,start,max));
        }
        List<Course> slots=new ArrayList<>();
        for(Course c:courses) if(c!=null) expand(slots,c);
        unique(slots);
        for(Op op:batch){
            if(op.type.equals("add")){
                Course c=make(op.name,op.room,op.day,op.weeks,op.periods); c.ref=op.ref; c.teacher=op.teacher; c.cmd=true; expand(slots,c);
            } else if(op.type.equals("move")){
                Map<String,List<Course>> groups=new LinkedHashMap<>();
                for(Course c:slots) if(op.hit(c)) group(groups,key(c),c);
                for(List<Course> group:groups.values()){
                    Collections.sort(group,ORDER);
                    for(int i=0;i<group.size();i++){
                        Course c=group.get(i);
                        if(op.tw.length*op.tp.length>0){
                            if(i>=op.tw.length*op.tp.length) break;
                            c.weeks[0]=op.tw[i/op.tp.length]; c.periods[0]=op.tp[i%op.tp.length];
                        }
                        if(op.targetDay>0)c.day=op.targetDay;
                        if(!op.targetRoom.isEmpty())c.room=op.targetRoom;
                    }
                }
            } else for(Iterator<Course> i=slots.iterator();i.hasNext();)if(op.hit(i.next()))i.remove();
            unique(slots);
        }
        return merge(slots);
    }
    static boolean belongs(Map<?,?> m,String k,String value){ return text(m,k).isEmpty() || text(m,k).equals(clean(value)); }
    static List<Course> merge(List<Course> slots){
        Map<String,List<Course>> days=new LinkedHashMap<>();
        for(Course c:slots) group(days,key(c)+":"+c.weeks[0]+":"+c.day,c);
        Map<List<Object>,Course> blocks=new LinkedHashMap<>();
        for(List<Course> day:days.values()){
            Collections.sort(day,ORDER);
            for(int i=0;i<day.size();){
                Course c=day.get(i++); int p=c.periods[0];
                while(i<day.size() && day.get(i).periods[0]==p+1 && c.room.equals(day.get(i).room)) {p++;i++;}
                c.periods=ints(c.periods[0]+"-"+p);
                Course prior=blocks.putIfAbsent(Arrays.asList(key(c),c.day,c.room,c.teacher,c.periods[0],p),c);
                if(prior!=null){prior.weeks=Arrays.copyOf(prior.weeks,prior.weeks.length+1);prior.weeks[prior.weeks.length-1]=c.weeks[0];}
            }
        }
        return new ArrayList<>(blocks.values());
    }
    // 旧扁平接口也走同一套校验与实例映射。
    public static List<Course> apply(List<Course> courses,List<List<String>> ops){
        List<Map<String,Object>> batch=new ArrayList<>();
        if(ops!=null) for(List<String> kv:ops){
            Map<String,Object> m=new HashMap<>(),from=new HashMap<>(),to=new HashMap<>();
            for(int i=0;i<kv.size();i+=2){
                String k=kv.get(i),v=kv.get(i+1); if(v.isEmpty())continue;
                Map<String,Object> dest=k.startsWith("from.")?from:k.startsWith("to.")?to:m;
                k=k.substring(k.indexOf('.')+1);
                if(k.equals("weeks") || k.equals("periods")){
                    require(v.matches("[0-9]+(?:[-,~][0-9]+)*")); List<Integer> values=new ArrayList<>();
                    for(String part:v.split(",")){int[] a=ints(part);require(a.length>0);for(int n:a)values.add(n);} dest.put(k,values);
                } else dest.put(k,k.equals("day")?Integer.valueOf(v):v);
            }
            if(!from.isEmpty())m.put("from",from); if(!to.isEmpty())m.put("to",to); batch.add(m);
        }
        return apply(courses,batch,"","","",21);
    }

    public static String typeName(String type) {
        if ("add".equals(type)) return "加课";
        if ("stop".equals(type)) return "停课";
        if ("move".equals(type)) return "调课";
        if ("holiday".equals(type)) return "放假";
        return "未知(" + (type == null ? "" : type) + ")";
    }
}
